// The app's data: a cache fed by the typed API client and the live event stream (SSE). Writes are
// optimistic: they change the cache at once, go into the outbox (IndexedDB, then POST /sync), and the
// server's answer replaces the guess. Offline, the cache keeps working and the outbox waits.
import { useSyncExternalStore } from 'react';
import {
  ApiError,
  PLACE_KINDS,
  attachmentLimitFor,
  type Activity,
  type Attachment,
  type Link,
  type Location,
  type Node,
  type NodeKind,
  type NodeRef,
  type RulesState,
  type Settings,
  type SettingsPatch,
  type SseEvent,
  type Suggestion,
  type SyncOp,
  type SyncOpResult,
  type WorldData,
  type WorldLandmark,
  type WorldLink,
  type WorldPin,
  type WorldPlace,
} from '@atlas/core/api';
import { atlas } from '../data/api';
import { haptic } from '../haptics';
import { cacheGet, cacheSet } from '../data/cache';
import { opId, uuid } from '../data/ids';
import { createOutbox, type Outbox } from '../data/outbox';
import { createHistory, type Entry } from './history';

export interface Toast {
  id: number;
  text: string;
  tone?: 'error';
  action?: { label: string; run: () => void };
}

interface State {
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** The snapshot the engine was started from (landmarks and growth never change in P2). */
  boot: { landmarks: WorldLandmark[]; grown: string[] } | null;
  /** APPROVE-SIZE: the landmark rows now (a new known district, e.g. Cal Poly, brings its campus live). */
  landmarks: WorldLandmark[];
  places: Record<string, WorldPlace>;
  nodes: Record<string, Node>;
  /** Places whose items are fully fetched. */
  loaded: Record<string, true>;
  pins: Record<string, WorldPin>;
  links: Record<string, Link>;
  worldLinks: WorldLink[];
  refs: Record<string, NodeRef>;
  settings: Settings | null;
  suggestions: Suggestion[];
  pendingCount: number;
  activity: Activity[];
  online: boolean;
  queued: number;
  targets: ReadonlySet<string>;
  toasts: Toast[];
  signedOut: boolean;
  /** UI6: live attachments per node (fetched when a note sheet opens), newest first. */
  attachments: Record<string, Attachment[]>;
  /** UI6: how many attachments each item has (a paperclip on sheet rows). */
  attachCounts: Record<string, number>;
  /** UI6: uploads in flight (and failed ones until dismissed). */
  uploads: Upload[];
  /** REMINDERS S5: the To do list's tasks are in `nodes` (fetched once at start, again on task events). */
  todoReady: boolean;
  /** SUGGESTION TUNING: the active rules and their history (fetched when a rules proposal or Settings → Suggestion rules shows). */
  rules: RulesState | null;
}

const empty: State = {
  status: 'idle',
  boot: null,
  landmarks: [],
  places: {},
  nodes: {},
  loaded: {},
  pins: {},
  links: {},
  worldLinks: [],
  refs: {},
  settings: null,
  suggestions: [],
  pendingCount: 0,
  activity: [],
  online: true,
  queued: 0,
  targets: new Set(),
  toasts: [],
  signedOut: false,
  attachments: {},
  attachCounts: {},
  uploads: [],
  todoReady: false,
  rules: null,
};

let state: State = empty;
const subs = new Set<() => void>();
const set = (fn: (s: State) => State) => {
  state = fn(state);
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};
export const useStore = () => useSyncExternalStore(subscribe, () => state);
export const getState = () => state;

/* ------------------------------------------------------------------ small helpers */

export const isPlaceKind = (k: NodeKind) => (PLACE_KINDS as readonly string[]).includes(k);
const isItem = (n: Node) => !isPlaceKind(n.kind) && n.kind !== 'project';
const now = () => new Date().toISOString();
const firstLine = (s: string) =>
  (s.split('\n').find((l) => l.trim()) ?? '')
    .replace(/^\s*[-*]\s+/, '')
    .replace(/[*_`]/g, '')
    .trim();
/** First line of a note body, plain (markdown marks stripped). */
export const snippet = firstLine;

export const placeName = (id: string) => state.places[id]?.name ?? state.refs[id]?.title ?? state.nodes[id]?.title ?? '';

/** Breadcrumb of a place: "Projects › Tech district". */
export function breadcrumb(id: string): string {
  const names: string[] = [];
  for (let p = state.places[id]?.parentId; p; p = state.places[p]?.parentId) names.unshift(state.places[p]?.name ?? '');
  return names.filter(Boolean).join(' › ');
}

const pinOfNode = (n: Node, places: Record<string, WorldPlace>): WorldPin | null => {
  const p = n.parentId ? places[n.parentId] : null;
  // like the server: open tasks and notes get pins (done tasks leave the scene)
  if (!p || p.kind !== 'place' || n.deletedAt || !isItem(n) || (n.kind === 'task' && n.status === 'done')) return null;
  return {
    id: n.id,
    placeId: p.id,
    slot: n.slot,
    title: n.title,
    snippet: firstLine(n.bodyMd),
    type: n.kind === 'task' ? 'task' : 'note',
    done: n.status === 'done',
    updatedAt: n.updatedAt,
  };
};

/** Puts a node in the cache. It only gets a NEW pin when `addPin` is set (a new or restored item); otherwise just an existing pin follows it. */
function putNode(s: State, n: Node, addPin = false): State {
  const tracked = !!s.nodes[n.id] || (n.parentId && s.loaded[n.parentId]) || isPlaceKind(n.kind);
  const pins = { ...s.pins };
  const pin = pinOfNode(n, s.places);
  if (pin && (addPin || s.pins[n.id])) pins[n.id] = pin;
  else delete pins[n.id];
  return { ...s, nodes: tracked ? { ...s.nodes, [n.id]: n } : s.nodes, pins };
}

/* ------------------------------------------------------------------ toasts */

let toastSeq = 0;
export function toast(text: string, opts: { tone?: 'error'; action?: Toast['action']; ms?: number } = {}) {
  const id = ++toastSeq;
  if (opts.tone === 'error') haptic('invalid');
  set((s) => ({ ...s, toasts: [...s.toasts.slice(-2), { id, text, tone: opts.tone, action: opts.action }] }));
  setTimeout(() => dismissToast(id), opts.ms ?? (opts.action ? 12_000 : 6500));
  return id;
}
export const dismissToast = (id: number) => set((s) => ({ ...s, toasts: s.toasts.filter((t) => t.id !== id) }));

/* ------------------------------------------------------------------ outbox */

let outbox: Outbox | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let worldSeq = 0;

function applied(op: SyncOp, r: SyncOpResult) {
  const res = r.result;
  if (res && 'node' in res) {
    const n = res.node;
    if (!outbox?.pending(n.id)) set((s) => putNode(s, n, op.op === 'create_node' || op.op === 'restore_node'));
  } else if (res && 'link' in res) {
    set((s) => ({ ...s, links: { ...s.links, [res.link.id]: res.link } }));
  }
  scheduleRefresh();
}

function failed(op: SyncOp, error: { code: string; message: string }) {
  toast(`Couldn’t save that change${error.message ? `: ${error.message}` : ''}`, { tone: 'error' });
  // put the screen back to what the server has
  const id = op.op === 'create_node' ? op.node.id : op.op === 'create_link' || op.op === 'delete_link' ? null : op.id;
  if (id) {
    set((s) => {
      const nodes = { ...s.nodes };
      const pins = { ...s.pins };
      if (op.op === 'create_node') {
        delete nodes[id];
        delete pins[id];
      }
      return { ...s, nodes, pins };
    });
    if (op.op !== 'create_node') void atlas.getNode(id, 0).then((d) => set((s) => putNode(s, d.node)), () => undefined);
  }
  scheduleRefresh(0);
}

function send(op: SyncOp) {
  outbox?.add(op, op.op === 'update_node' ? 250 : 80);
}

/* ------------------------------------------------------------------ world snapshot */

function applyWorld(w: WorldData) {
  const places: Record<string, WorldPlace> = {};
  for (const p of w.places) places[p.id] = p;
  const pins: Record<string, WorldPin> = {};
  for (const p of w.pins) pins[p.id] = p;
  worldSeq = Math.max(worldSeq, w.seq);
  set((s) => {
    // keep optimistic pins of items still waiting in the outbox
    const keep: Record<string, WorldPin> = {};
    for (const id of s.targets) if (s.pins[id] && !pins[id]) keep[id] = s.pins[id]!;
    return {
      ...s,
      boot: s.boot ?? { landmarks: w.landmarks, grown: w.grown },
      landmarks: w.landmarks,
      places,
      pins: { ...pins, ...keep },
      worldLinks: w.links,
    };
  });
}

async function refreshWorld() {
  if (outbox && outbox.size) return; // our own changes are still in flight; they trigger another refresh
  try {
    const w = await atlas.world();
    applyWorld(w);
    void cacheSet('world', w);
  } catch {
    /* offline: the next event or reconnect refreshes */
  }
}

function scheduleRefresh(ms = 700) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void refreshWorld(), ms);
}

/** Fetches every item of a place (once), plus its links. Safe to call often. */
const loading = new Set<string>();
export async function ensureLoaded(placeId: string, force = false) {
  if ((state.loaded[placeId] && !force) || loading.has(placeId)) return;
  loading.add(placeId);
  try {
    const d = await atlas.getNode(placeId, 1);
    set((s) => {
      const nodes = { ...s.nodes };
      for (const [id, n] of Object.entries(nodes)) if (n.parentId === placeId && !s.targets.has(id)) delete nodes[id];
      let next: State = { ...s, nodes, loaded: { ...s.loaded, [placeId]: true } };
      for (const c of d.children) if (!s.targets.has(c.id)) next = putNode(next, c);
      const links = { ...next.links };
      for (const l of d.links) links[l.id] = l;
      const attachCounts = { ...next.attachCounts };
      for (const c of d.children) delete attachCounts[c.id];
      Object.assign(attachCounts, d.attachmentCounts ?? {});
      return { ...next, links, refs: { ...next.refs, ...d.refs }, attachCounts };
    });
  } catch {
    /* offline: the card shows what the pins know */
  } finally {
    loading.delete(placeId);
  }
}

/* ------------------------------------------------------------------ live events */

function onEvent(e: SseEvent) {
  if (e.type === 'hello') return;
  if (e.type === 'resync') {
    void refreshWorld();
    for (const id of Object.keys(state.loaded)) void ensureLoaded(id, true);
    void loadTodo();
    if (state.rules) void loadRules();
    return;
  }
  if (e.type === 'node') {
    // REMINDERS S5: every task is kept (the To do list shows them all, loaded place or not)
    const keep = e.node.kind === 'task' && state.todoReady && !state.nodes[e.node.id];
    if (!outbox?.pending(e.node.id)) set((s) => putNode(keep ? { ...s, nodes: { ...s.nodes, [e.node.id]: e.node } } : s, e.node, e.op === 'created' || e.op === 'restored'));
    for (const id of e.affected) {
      if (id !== e.node.id && state.nodes[id]) void atlas.getNode(id, 0).then((d) => !outbox?.pending(id) && set((s) => putNode(s, d.node)), () => undefined);
    }
    scheduleRefresh();
  } else if (e.type === 'place') {
    scheduleRefresh();
  } else if (e.type === 'link') {
    set((s) => {
      const links = { ...s.links };
      if (e.op === 'deleted') delete links[e.link.id];
      else links[e.link.id] = e.link;
      return { ...s, links };
    });
    scheduleRefresh();
  } else if (e.type === 'suggestion') {
    set((s) => {
      const rest = s.suggestions.filter((x) => x.id !== e.suggestion.id);
      // LOCATIONS: an edited suggestion keeps its spot in the list
      const suggestions =
        e.op === 'updated' ? s.suggestions.map((x) => (x.id === e.suggestion.id ? e.suggestion : x)) : e.op === 'created' ? [e.suggestion, ...rest] : rest;
      return { ...s, suggestions, pendingCount: suggestions.length };
    });
    if (e.op === 'approved') scheduleRefresh();
    // a rules proposal decided or withdrawn: the history shows it (a dismissed one stays as evidence)
    if (e.suggestion.op.op === 'set_rules' && e.op !== 'updated' && e.op !== 'created' && state.rules) void loadRules();
  } else if (e.type === 'rules') {
    if (state.rules) void loadRules();
  } else if (e.type === 'activity') {
    set((s) => ({ ...s, activity: [e.activity, ...s.activity.filter((a) => a.id !== e.activity.id)].slice(0, 60) }));
  } else if (e.type === 'settings') {
    set((s) => ({ ...s, settings: e.settings }));
  } else if (e.type === 'attachment') {
    putAttachment(e.attachment);
  }
}

/* ------------------------------------------------------------------ boot */

let stopStream: (() => void) | null = null;

/** Loads everything the map needs and starts the live stream. Resolves when the map can show. */
let booting: Promise<void> | null = null;
export function boot(): Promise<void> {
  booting ??= doBoot();
  return booting;
}

async function doBoot(): Promise<void> {
  set((s) => ({ ...s, status: 'loading' }));
  outbox = createOutbox(atlas, {
    applied,
    failed,
    state: (o) => set((s) => (s.online === o.online && s.queued === o.queued && s.targets === o.targets ? s : { ...s, ...o })),
    signedOut: () => set((s) => ({ ...s, signedOut: true })),
  });
  void outbox.start();
  let world: WorldData | null = null;
  let settings: Settings | null = null;
  let live = true;
  try {
    [world, settings] = await Promise.all([atlas.world(), atlas.getSettings()]);
    void cacheSet('world', world);
    void cacheSet('settings', settings);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      set((s) => ({ ...s, signedOut: true, status: 'error' }));
      return;
    }
    live = false;
    world = await cacheGet<WorldData>('world'); // offline start: last known map
    settings = await cacheGet<Settings>('settings');
    if (!world) {
      set((s) => ({ ...s, status: 'error' }));
      return;
    }
  }
  applyWorld(world);
  set((s) => ({ ...s, settings, status: 'ready', pendingCount: world!.counts.suggestions }));
  if (live) syncTimeZone();
  void loadSuggestions();
  void loadTodo();
  stopStream = atlas.subscribe(onEvent, {
    lastEventId: world.seq,
    onOpen: ({ reconnected }) => {
      set((s) => ({ ...s, online: true }));
      void outbox?.flush();
      if (reconnected) {
        void refreshWorld();
        for (const id of Object.keys(state.loaded)) void ensureLoaded(id, true);
        void loadSuggestions();
        void loadTodo();
        if (state.rules) void loadRules();
      }
    },
  });
}

export function shutdown() {
  booting = null;
  atlas.setCsrfToken(null);
  stopStream?.();
  stopStream = null;
  outbox?.stop();
  outbox = null;
  clearTimeout(refreshTimer);
  state = empty;
  subs.forEach((f) => f());
}

export async function loadSuggestions() {
  try {
    const r = await atlas.listSuggestions('pending');
    set((s) => ({ ...s, suggestions: r.suggestions, pendingCount: r.pendingCount }));
  } catch {
    /* offline */
  }
}

/* ------------------------------------------------------------------ REMINDERS S5: the To do list */

let todoSeq = 0;

/**
 * Fetches every open task (and those done in the last day) into `nodes` (at start and after a reconnect; later
 * changes arrive as node events, which keep every task), so the To do list can check them off,
 * set their due dates and undo, also in places whose items aren't loaded. A task of such a place that is gone from
 * the answer (deleted or moved while this device wasn't listening) leaves the cache.
 */
export async function loadTodo() {
  const seq = ++todoSeq;
  try {
    const r = await atlas.listTodo();
    if (seq !== todoSeq) return; // a newer fetch is on its way
    const got = new Set(r.tasks.map((t) => t.id));
    set((s) => {
      const nodes = { ...s.nodes };
      for (const [id, n] of Object.entries(nodes))
        if (n.kind === 'task' && !got.has(id) && !(n.parentId && s.loaded[n.parentId]) && !s.targets.has(id)) delete nodes[id];
      let next: State = { ...s, nodes, todoReady: true };
      for (const t of r.tasks) if (!s.targets.has(t.id)) next = putNode({ ...next, nodes: { ...next.nodes, [t.id]: t } }, t);
      return next;
    });
  } catch {
    /* offline: the list shows what the cache has */
    if (seq === todoSeq) set((s) => (s.todoReady ? s : { ...s, todoReady: true }));
  }
}

export async function loadActivity() {
  try {
    const a = await atlas.activity({ limit: 60 });
    set((s) => ({ ...s, activity: a }));
  } catch {
    /* offline */
  }
}

/* ------------------------------------------------------------------ reading */

export interface Note {
  id: string;
  title: string;
  body: string;
  updated: string;
  kind: NodeKind;
}
export interface Task {
  id: string;
  title: string;
  done: boolean;
  due?: string;
}
export interface Connection {
  to: string;
  label: string;
  why: string;
}

/**
 * A place's items in the user's order (PHONE: long-press a row and drag it): highest `sort` first. New
 * items get the top sort, so with no reordering this is newest first.
 */
export function orderedItems(s: State, placeId: string): Node[] {
  return itemsOf(s, placeId).sort((a, b) => b.sort - a.sort || Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || (a.id < b.id ? -1 : 1));
}

/** The live items directly in a place, newest first. */
export function itemsOf(s: State, placeId: string): Node[] {
  return Object.values(s.nodes)
    .filter((n) => n.parentId === placeId && !n.deletedAt && isItem(n))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || (a.id < b.id ? -1 : 1));
}

export const connectedOf = (s: State, placeId: string): Connection[] =>
  s.worldLinks
    .filter((l) => l.from === placeId || l.to === placeId)
    .map((l) => {
      const to = l.from === placeId ? l.to : l.from;
      const why = Object.values(s.links).find((k) => !k.deletedAt && ((k.src === placeId && k.dst === to) || (k.src === to && k.dst === placeId)))?.reason;
      return { to, label: s.places[to]?.name ?? '', why: why ?? 'Linked.' };
    })
    .filter((c) => c.label);

/** Places under an entity (an area, district, or the place itself). */
export function placesUnder(id: string): string[] {
  const out: string[] = [];
  const walk = (pid: string) => {
    out.push(pid);
    for (const p of Object.values(state.places)) if (p.parentId === pid) walk(p.id);
  };
  if (state.places[id]) walk(id);
  return out;
}

/** The other ends of an item's own links (a note <-> task inside a place). */
export function itemLinks(s: State, id: string): { linkId: string; other: string; title: string }[] {
  return Object.values(s.links)
    .filter((l) => !l.deletedAt && (l.src === id || l.dst === id))
    .map((l) => {
      const other = l.src === id ? l.dst : l.src;
      return { linkId: l.id, other, title: s.nodes[other]?.title ?? s.refs[other]?.title ?? s.places[other]?.name ?? '' };
    })
    .filter((x) => x.title && !s.places[x.other]);
}

/** Item-to-item links where both ends have a pin, for drawing between pins. */
export function pinLinks(s: State): { id: string; a: string; b: string }[] {
  return Object.values(s.links)
    .filter((l) => !l.deletedAt && s.pins[l.src] && s.pins[l.dst])
    .map((l) => ({ id: l.id, a: l.src, b: l.dst }));
}

export const saving = (s: State, id: string) => s.targets.has(id);

/* ------------------------------------------------------------------ undo / redo (UI5 #1) */

/**
 * The session's undo stack. Every user edit below records one entry; Ctrl+Z / Ctrl+Y (MapScreen) and
 * the toasts' Undo buttons run them. Each step goes through the same optimistic path + real API as
 * the action itself, so it sticks after a reload and shows on other clients.
 */
/** Toasts that offer Undo for an entry; they go away once that entry is undone (by key or by button). */
const entryToasts = new WeakMap<Entry, number>();
function undoToast(text: string, e: Entry) {
  entryToasts.set(e, toast(text, { action: { label: 'Undo', run: () => void history.undoEntry(e) } }));
}

export const history = createHistory({
  limit: 100,
  onDone: (kind, e, err) => {
    const t = entryToasts.get(e);
    if (t !== undefined) {
      dismissToast(t);
      entryToasts.delete(e);
    }
    if (err) {
      const msg = err instanceof ApiError && err.message ? `: ${err.message}` : err instanceof Error && err.message ? `: ${err.message}` : '';
      toast(`Couldn’t ${kind} “${e.label}”${msg}`, { tone: 'error' });
    } else toast(`${kind === 'undo' ? 'Undid' : 'Redid'}: ${e.label}`, { ms: 3500 });
  },
});
export const undo = () => history.undo();
export const redo = () => history.redo();
const record = (e: Entry) => history.push(e);
const q = (s: string) => `“${s}”`;
const kindWord = (k: NodeKind) => (k === 'task' ? 'task' : k === 'place' ? 'place' : k === 'area' ? 'area' : k === 'district' ? 'district' : 'note');

/* ------------------------------------------------------------------ raw writes (optimistic, not recorded) */

type ItemPatch = { title?: string; bodyMd?: string; status?: 'open' | 'done' | 'archived' | null; sort?: number };
/** The due date never travels alone: its All-day flag and alerts always go with it (setDue). */
type DuePatch = { dueAt: string | null; dueAllDay: boolean; reminders: number[] };

function rawPatch(id: string, patch: ItemPatch | DuePatch) {
  const cur = state.nodes[id];
  if (!cur) {
    send({ opId: opId(), op: 'update_node', id, patch });
    return;
  }
  const n: Node = { ...cur, ...patch, updatedAt: now() };
  set((s) => putNode(s, n));
  const title = 'title' in patch ? patch.title : undefined;
  if (title !== undefined && state.places[id]) set((s) => ({ ...s, places: { ...s.places, [id]: { ...s.places[id]!, name: title } } }));
  send({ opId: opId(), op: 'update_node', id, patch });
}

function rawRename(id: string, title: string) {
  if (!state.places[id]) return rawPatch(id, { title });
  set((s) => {
    const n = s.nodes[id];
    return { ...s, places: { ...s.places, [id]: { ...s.places[id]!, name: title } }, nodes: n ? { ...s.nodes, [id]: { ...n, title, updatedAt: now() } } : s.nodes };
  });
  send({ opId: opId(), op: 'update_node', id, patch: { title } });
  scheduleRefresh(500);
}

function rawDeleteItem(id: string) {
  const cur = state.nodes[id];
  if (cur) set((s) => putNode(s, { ...cur, deletedAt: now() }));
  send({ opId: opId(), op: 'delete_node', id });
}

function rawRestoreItem(id: string) {
  const cur = state.nodes[id];
  if (cur) set((s) => putNode(s, { ...cur, deletedAt: null, updatedAt: now() }, true));
  send({ opId: opId(), op: 'restore_node', id });
  if (!cur) scheduleRefresh(300);
}

/**
 * Deletes a place, district or area with everything under it (the server cascades); the map drops
 * them at once. Returns the step that brings back exactly that batch.
 */
function rawDeletePlace(id: string): () => void {
  const ids = new Set(placesUnder(id));
  const gone = [...ids].map((x) => state.places[x]!).filter(Boolean);
  const links = state.worldLinks.filter((l) => ids.has(l.from) || ids.has(l.to));
  set((s) => {
    const places = { ...s.places };
    for (const x of ids) delete places[x];
    const nodes = s.nodes[id] ? { ...s.nodes, [id]: { ...s.nodes[id]!, deletedAt: now() } } : s.nodes;
    return { ...s, places, nodes, worldLinks: s.worldLinks.filter((l) => !ids.has(l.from) && !ids.has(l.to)) };
  });
  send({ opId: opId(), op: 'delete_node', id });
  return () => {
    set((s) => {
      const places = { ...s.places };
      for (const g of gone) places[g.id] = g;
      const nodes = s.nodes[id] ? { ...s.nodes, [id]: { ...s.nodes[id]!, deletedAt: null } } : s.nodes;
      const have = new Set(s.worldLinks.map((l) => l.linkId));
      return { ...s, places, nodes, worldLinks: [...s.worldLinks, ...links.filter((l) => !have.has(l.linkId))] };
    });
    send({ opId: opId(), op: 'restore_node', id });
    scheduleRefresh(400);
  };
}

interface LinkSpec {
  src: string;
  dst: string;
  kind: Link['kind'];
  reason: string | null;
}

/** Makes a link (a place pair also shows as a map arc at once). Returns its id. */
function rawLink(l: LinkSpec): string {
  const id = uuid();
  const t = now();
  const link: Link = { id, src: l.src, dst: l.dst, kind: l.kind, reason: l.reason, state: 'approved', createdBy: 'you', createdAt: t, updatedAt: t, deletedAt: null };
  const places = !!state.places[l.src] && !!state.places[l.dst];
  set((s) => ({ ...s, links: { ...s.links, [id]: link }, worldLinks: places ? [...s.worldLinks, { from: l.src, to: l.dst, count: 1, linkId: id }] : s.worldLinks }));
  send({ opId: opId(), op: 'create_link', link: { id, src: l.src, dst: l.dst, kind: l.kind, reason: l.reason } });
  if (places) scheduleRefresh(500);
  return id;
}

function rawUnlink(id: string) {
  set((s) => {
    const links = { ...s.links };
    delete links[id];
    return { ...s, links, worldLinks: s.worldLinks.filter((w) => w.linkId !== id) };
  });
  send({ opId: opId(), op: 'delete_link', id });
}

/** Records a new link: undo removes it, redo makes it again (a new id; the old one stays deleted). */
function recordLink(id: string, l: LinkSpec) {
  const ref = { id };
  record({
    label: `link ${q(nodeTitle(l.src))} and ${q(nodeTitle(l.dst))}`,
    undo: () => rawUnlink(ref.id),
    redo: () => {
      ref.id = rawLink(l);
    },
  });
}

const nodeTitle = (id: string) => state.places[id]?.name ?? state.nodes[id]?.title ?? state.refs[id]?.title ?? 'an item';

async function rawMove(id: string, x: number, z: number): Promise<{ x: number; z: number } | null> {
  const p = state.places[id];
  if (!p) throw new Error('it is gone');
  const r = await atlas.moveNode(id, { parentId: p.parentId, x, z, fit: true });
  const at = r.place;
  if (at) set((s) => (s.places[id] ? { ...s, places: { ...s.places, [id]: { ...s.places[id]!, x: at.x, z: at.z } } } : s));
  scheduleRefresh(400);
  return at ? { x: at.x, z: at.z } : null;
}

/* ------------------------------------------------------------------ writing (optimistic, recorded for undo) */

export function createItem(input: { placeId: string; kind: NodeKind; title: string; bodyMd?: string; id?: string }): string {
  const id = input.id ?? uuid();
  const t = now();
  // on top of its place's list: with the place's items here, the server gets the same sort (so a later
  // reorder agrees with it); otherwise the server puts it on top itself
  const known = !!state.loaded[input.placeId];
  const sort = known ? Math.floor(Math.max(0, ...itemsOf(state, input.placeId).map((n) => n.sort))) + 1 : Date.now();
  const node: Node = {
    id,
    kind: input.kind,
    title: input.title,
    bodyMd: input.bodyMd ?? '',
    status: input.kind === 'task' ? 'open' : null,
    priority: 0,
    dueAt: null,
    revisitAt: null,
    parentId: input.placeId,
    sort,
    slot: null,
    createdBy: 'you',
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  set((s) => putNode({ ...s, nodes: { ...s.nodes, [id]: node } }, node, true));
  send({ opId: opId(), op: 'create_node', node: { id, kind: input.kind, title: input.title, bodyMd: input.bodyMd, parentId: input.placeId, status: node.status, ...(known ? { sort } : {}) } });
  record({ label: `add ${kindWord(input.kind)} ${q(input.title)}`, undo: () => rawDeleteItem(id), redo: () => rawRestoreItem(id) });
  haptic('success');
  return id;
}

/** Adds an item and links it to others, as one undo step. */
export function createItemWithLinks(input: { placeId: string; kind: NodeKind; title: string }, linkTo: string[]): string {
  return history.group(`add ${kindWord(input.kind)} ${q(input.title)}`, () => {
    const id = createItem(input);
    for (const o of linkTo) connectItems(id, o);
    return id;
  });
}

export function patchItem(id: string, patch: ItemPatch): Entry | undefined {
  const cur = state.nodes[id];
  if (!cur) return;
  const before: typeof patch = {};
  if (patch.title !== undefined) before.title = cur.title;
  if (patch.bodyMd !== undefined) before.bodyMd = cur.bodyMd;
  if (patch.status !== undefined) before.status = cur.status as typeof patch.status;
  rawPatch(id, patch);
  if (patch.status !== undefined && patch.status !== before.status) haptic(patch.status === 'done' ? 'success' : 'select');
  const label =
    patch.status !== undefined && patch.title === undefined && patch.bodyMd === undefined
      ? `mark ${q(cur.title)} ${patch.status === 'done' ? 'done' : 'open'}`
      : patch.bodyMd === undefined
        ? `rename ${cur.title}`
        : `edit ${q(patch.title ?? cur.title)}`;
  // typing in a note autosaves every pause; a run of those is one "edit"
  const key = patch.status === undefined ? `edit:${id}` : undefined;
  return record({ label, key, undo: () => rawPatch(id, before), redo: () => rawPatch(id, patch) });
}

/** REMINDERS S5: a To do row's checkbox. Marking done says so, with Undo (the row leaves the list). */
export function checkTask(id: string, done: boolean) {
  const cur = state.nodes[id];
  if (!cur) return;
  const e = patchItem(id, { status: done ? 'done' : 'open' });
  if (done && e) undoToast(`Marked ${q(cur.title)} done`, e);
}

/**
 * REMINDERS: a task's due date, All-day flag and alerts, together (map/due/model.ts makes the next one). `key`: changes
 * with the same key a moment apart are one undo step (a date picker sends every value it passes through).
 */
export function setDue(id: string, next: DuePatch, label: string, key?: string) {
  const cur = state.nodes[id];
  if (!cur) return;
  const before: DuePatch = { dueAt: cur.dueAt, dueAllDay: !!cur.dueAllDay, reminders: cur.reminders ?? [] };
  if (before.dueAt === next.dueAt && before.dueAllDay === next.dueAllDay && before.reminders.join() === next.reminders.join()) return;
  rawPatch(id, next);
  haptic('select');
  record({ label, key: key && `due:${key}:${id}`, undo: () => rawPatch(id, before), redo: () => rawPatch(id, next) });
}

/** PHONE: a row dragged to a new spot in its place's list (one undo step). */
export function reorderItem(id: string, sort: number) {
  const cur = state.nodes[id];
  if (!cur || cur.sort === sort) return;
  const before = cur.sort;
  rawPatch(id, { sort });
  haptic('drop');
  record({ label: `move ${q(cur.title)} in the list`, undo: () => rawPatch(id, { sort: before }), redo: () => rawPatch(id, { sort }) });
}

/* ------------------------------------------------------------------ LOCATIONS */

/** A node's folders/files/links: from its node when loaded, else from the map place. */
export function locationsOf(s: State, id: string): Location[] {
  return s.nodes[id]?.locations ?? s.places[id]?.locations ?? [];
}

function rawLocations(id: string, list: Location[]) {
  set((s) => {
    let next = s;
    const n = s.nodes[id];
    if (n) next = putNode(next, { ...n, locations: list, updatedAt: now() });
    const p = next.places[id];
    if (p) next = { ...next, places: { ...next.places, [id]: { ...p, locations: list } } };
    return next;
  });
  send({ opId: opId(), op: 'update_node', id, patch: { locations: list.map((l) => ({ id: l.id, kind: l.kind, value: l.value, label: l.label })) } });
}

/** Replace a node's locations (add / edit / remove all come through here); one undo step. */
export function setLocations(id: string, next: Location[], label: string) {
  const before = locationsOf(state, id);
  rawLocations(id, next);
  record({ label, undo: () => rawLocations(id, before), redo: () => rawLocations(id, next) });
}

export function addLocation(id: string, loc: Omit<Location, 'id'>) {
  setLocations(id, [...locationsOf(state, id), { ...loc, id: uuid() }], `add a location to ${q(nodeTitle(id))}`);
}
export function editLocation(id: string, loc: Location) {
  setLocations(id, locationsOf(state, id).map((l) => (l.id === loc.id ? loc : l)), `edit a location of ${q(nodeTitle(id))}`);
}
export function removeLocation(id: string, locId: string) {
  const title = nodeTitle(id);
  const next = locationsOf(state, id).filter((l) => l.id !== locId);
  const before = locationsOf(state, id);
  rawLocations(id, next);
  const e = record({ label: `remove a location from ${q(title)}`, undo: () => rawLocations(id, before), redo: () => rawLocations(id, next) });
  undoToast(`Removed a location from ${q(title)}`, e);
}

/** LOCATIONS: change the locations a pending suggestion would set (e.g. the folder of a proposed project). */
export async function setSuggestionLocations(id: string, list: { kind: Location['kind']; value: string; label: string | null }[]) {
  try {
    const s = await atlas.setSuggestionLocations(id, list);
    set((st) => ({ ...st, suggestions: st.suggestions.map((x) => (x.id === id ? s : x)) }));
    return true;
  } catch (e) {
    toast(e instanceof ApiError ? e.message : 'Could not save that location', { tone: 'error' });
    return false;
  }
}

export function removeItem(id: string) {
  const cur = state.nodes[id];
  if (!cur) return;
  rawDeleteItem(id);
  const e = record({ label: `delete ${q(cur.title)}`, undo: () => rawRestoreItem(id), redo: () => rawDeleteItem(id) });
  undoToast(`Deleted ${q(cur.title)}`, e);
}

export function restoreItem(id: string) {
  const title = state.nodes[id]?.title ?? state.refs[id]?.title ?? 'item';
  rawRestoreItem(id);
  record({ label: `restore ${q(title)}`, undo: () => rawDeleteItem(id), redo: () => rawRestoreItem(id) });
}

/** Links two places (both ways in the map). Returns false if they were already linked. */
export function connectPlaces(a: string, b: string): boolean {
  if (a === b || state.worldLinks.some((l) => (l.from === a && l.to === b) || (l.from === b && l.to === a))) return false;
  const spec: LinkSpec = { src: a, dst: b, kind: 'related', reason: null };
  recordLink(rawLink(spec), spec);
  return true;
}

/** Links any two nodes (an item to an item or to a place). Returns false if they were already linked. */
export function connectNodes(a: string, b: string): boolean {
  if (a === b) return false;
  if (state.places[a] && state.places[b]) return connectPlaces(a, b);
  if (Object.values(state.links).some((l) => !l.deletedAt && ((l.src === a && l.dst === b) || (l.src === b && l.dst === a)))) return false;
  const spec: LinkSpec = { src: a, dst: b, kind: 'related', reason: null };
  recordLink(rawLink(spec), spec);
  return true;
}

/**
 * Makes a new area or place where the user clicked (online: anywhere on the map, the land adapts; the
 * server only nudges it clear of other things). The map shows it at once from the reply.
 */
export async function createPlace(input: { kind: 'area' | 'place'; title: string; parentId: string | null; x: number; z: number }): Promise<WorldPlace | string> {
  try {
    const r = await atlas.createNode({ kind: input.kind, title: input.title, parentId: input.parentId, place: { x: input.x, z: input.z, fit: true } });
    const p = r.place!;
    const wp: WorldPlace = {
      id: r.node.id,
      kind: input.kind,
      name: r.node.title,
      subtitle: '',
      parentId: r.node.parentId,
      x: p.x,
      z: p.z,
      lat: null,
      lon: null,
      address: p.address,
      scene: p.scene,
      kit: p.kit,
      scale: p.scale,
      growRadiusM: p.growRadiusM,
      footprintM: p.footprintM,
      labelX: null,
      labelZ: null,
      labelY: null,
      counts: { notes: 0, openTasks: 0, doneTasks: 0 },
      subtree: { notes: 0, openTasks: 0 },
      recent: [],
      nextDue: null,
      placeholder: !p.kit && !p.scene,
      assetUrl: null,
    };
    set((s) => ({ ...s, places: { ...s.places, [wp.id]: wp }, nodes: { ...s.nodes, [wp.id]: r.node }, loaded: { ...s.loaded, [wp.id]: true } }));
    scheduleRefresh(400);
    let back: (() => void) | null = null;
    record({
      label: `add ${input.kind} ${q(wp.name)}`,
      undo: () => {
        back = rawDeletePlace(wp.id);
      },
      redo: () => back?.(),
    });
    haptic('success');
    return wp;
  } catch (err) {
    if (err instanceof ApiError && err.isNetwork) return 'You’re offline. New places need a connection.';
    return err instanceof ApiError && err.message ? err.message : 'Couldn’t make that here.';
  }
}

/**
 * Adds a thought together with a new home for it (suggest-home's `create`), in one server transaction,
 * then links it to `linkTo`; all of it is one undo step. Online only. Resolves once the new place is
 * in the map data, so the map can show it rising.
 */
export async function addWithHome(
  input: { kind: NodeKind; title: string; home: { kind: 'place' | 'area'; title: string; parentId: string | null; kit: string | null; high: boolean } },
  linkTo: string[] = [],
): Promise<{ nodeId: string; placeId: string } | string> {
  try {
    const r = await atlas.createNode({ kind: input.kind, title: input.title, home: input.home });
    const placeId = r.node.parentId!;
    set((s) => putNode({ ...s, loaded: { ...s.loaded, [placeId]: true } }, r.node, true));
    clearTimeout(refreshTimer);
    const w = await atlas.world();
    applyWorld(w);
    void cacheSet('world', w);
    history.group(`add ${kindWord(input.kind)} ${q(input.title)} in ${input.home.title}`, () => {
      let back: (() => void) | null = null;
      record({
        label: '',
        undo: () => {
          back = rawDeletePlace(placeId);
        },
        redo: () => back?.(),
      });
      for (const o of linkTo) connectItems(r.node.id, o);
    });
    return { nodeId: r.node.id, placeId };
  } catch (err) {
    if (err instanceof ApiError && err.isNetwork) return 'You’re offline. Pick an existing home.';
    return err instanceof ApiError && err.message ? err.message : 'Couldn’t make that place.';
  }
}

/** Moves a place on the map (online; the server checks the spot). Returns an error message or null. */
export async function movePlace(id: string, x: number, z: number): Promise<string | null> {
  const p = state.places[id];
  if (!p) return 'Not found';
  const from = { x: p.x, z: p.z };
  try {
    const to = (await rawMove(id, x, z)) ?? { x, z };
    const e = record({
      label: `move ${p.name}`,
      undo: async () => void (await rawMove(id, from.x, from.z)),
      redo: async () => void (await rawMove(id, to.x, to.z)),
    });
    // UI6: a whole landmark moving is a big change: say so, with Undo right there
    if (p.kind !== 'place') undoToast(`Moved ${q(p.name)} with everything in it`, e);
    return null;
  } catch (err) {
    if (err instanceof ApiError && err.isNetwork) return 'You’re offline. Moving needs a connection.';
    return err instanceof ApiError && err.message ? err.message : 'Couldn’t move it there.';
  }
}

/** Links two items (note <-> task). Returns false if they were already linked. */
export function connectItems(a: string, b: string): boolean {
  if (a === b || itemLinks(state, a).some((l) => l.other === b)) return false;
  const spec: LinkSpec = { src: a, dst: b, kind: 'related', reason: null };
  recordLink(rawLink(spec), spec);
  return true;
}

export function removeLink(id: string) {
  const l = state.links[id];
  const w = state.worldLinks.find((x) => x.linkId === id);
  const spec: LinkSpec | null = l ? { src: l.src, dst: l.dst, kind: l.kind, reason: l.reason } : w ? { src: w.from, dst: w.to, kind: 'related', reason: null } : null;
  rawUnlink(id);
  if (!spec) return;
  const ref = { id };
  record({
    label: `unlink ${q(nodeTitle(spec.src))} and ${q(nodeTitle(spec.dst))}`,
    undo: () => {
      ref.id = rawLink(spec);
    },
    redo: () => rawUnlink(ref.id),
  });
}

/* ------------------------------------------------------------------ online-only actions */

async function guarded<T>(what: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    const offline = err instanceof ApiError && err.isNetwork;
    toast(offline ? `You’re offline. ${what} needs a connection.` : `Couldn’t ${what.toLowerCase()}.`, { tone: 'error' });
    return null;
  }
}

/** Undo one of the last actions (from the Activity list). */
export async function undoActivity(id: string) {
  const r = await guarded('Undo', () => atlas.undo(id));
  if (!r) return;
  set((s) => ({ ...s, activity: s.activity.map((a) => (a.id === r.undone.id ? r.undone : a)) }));
  await Promise.all([refreshWorld(), ...Object.keys(state.loaded).map((p) => ensureLoaded(p, true))]);
}

/** Restores a deleted node (Activity > Restore). */
export async function restoreFromActivity(a: Activity) {
  if (!a.targetId) return;
  restoreItem(a.targetId);
  window.setTimeout(() => void loadActivity(), 900);
}

export async function restoreRevision(id: string, rev: string) {
  const cur = state.nodes[id];
  const r = await guarded('Restore', () => atlas.restoreRevision(id, rev));
  if (!r) return r;
  set((s) => putNode(s, r.node));
  if (cur) {
    const before = { title: cur.title, bodyMd: cur.bodyMd };
    const after = { title: r.node.title, bodyMd: r.node.bodyMd };
    record({ label: `restore an older ${q(after.title)}`, undo: () => rawPatch(id, before), redo: () => rawPatch(id, after) });
  }
  return r;
}

export async function approveSuggestion(id: string) {
  const r = await guarded('Approve', () => atlas.approveSuggestion(id));
  if (!r) return null;
  haptic('success');
  set((s) => {
    const suggestions = s.suggestions.filter((x) => x.id !== id);
    return { ...s, suggestions, pendingCount: suggestions.length };
  });
  scheduleRefresh(200);
  for (const p of Object.keys(state.loaded)) void ensureLoaded(p, true);
  // UI5: undo = the server's own undo of that approve (reverts what it created/changed); it can't be redone
  const title = r.suggestion.title;
  const act = r.activityId;
  if (act)
    record({
      label: `approve ${q(title)}`,
      undo: async () => {
        await atlas.undo(act);
        await Promise.all([refreshWorld(), ...Object.keys(state.loaded).map((p) => ensureLoaded(p, true))]);
      },
      redo: null,
    });
  return r.focus ?? null; // UI4 #11: where to fly
}

export async function dismissSuggestion(id: string) {
  const r = await guarded('Dismiss', () => atlas.dismissSuggestion(id));
  if (!r) return;
  haptic('select');
  set((s) => {
    const suggestions = s.suggestions.filter((x) => x.id !== id);
    return { ...s, suggestions, pendingCount: suggestions.length };
  });
}

/* ------------------------------------------------------------------ SUGGESTION TUNING: the rules (docs/TUNING-NOTES.md) */

let rulesSeq = 0;
/** The active rules, their history and the proposal waiting (Settings → Suggestion rules; the diff on a proposal). */
export async function loadRules() {
  const seq = ++rulesSeq;
  try {
    const r = await atlas.getRules();
    if (seq === rulesSeq) set((s) => ({ ...s, rules: r }));
  } catch {
    /* offline: what the cache has */
  }
}

/** Runs a rules write; a refusal shows the server's own plain reason ("The agent is revising this proposal…"). */
async function rulesCall<T>(what: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    const e = err instanceof ApiError ? err : null;
    const why = e?.isNetwork ? `You’re offline. ${what} needs a connection.` : e && e.status < 500 && e.message && e.message !== e.code ? e.message : `Couldn’t ${what.toLowerCase()}.`;
    toast(why, { tone: 'error' });
    return null;
  }
}

const putSuggestion = (n: Suggestion) => set((s) => ({ ...s, suggestions: s.suggestions.map((x) => (x.id === n.id ? n : x)) }));
const dropSuggestion = (id: string) =>
  set((s) => {
    const suggestions = s.suggestions.filter((x) => x.id !== id);
    return { ...s, suggestions, pendingCount: suggestions.length };
  });

/** A rules change made here (approve, hand edit, revert): Undo in the toast, the Undo button and Ctrl+Z undo it on the server (no redo). */
function rulesUndo(text: string, label: string, activityId: string | null) {
  if (!activityId) return void toast(text);
  undoToast(text, record({ label, undo: () => atlas.undo(activityId).then(() => loadRules()), redo: null }));
}

/** Approve a rules proposal: it becomes the active version. */
export async function approveRules(id: string, version: number | undefined) {
  const r = await rulesCall('Approve', () => atlas.approveSuggestion(id));
  if (!r) return false;
  haptic('success');
  dropSuggestion(id);
  void loadRules();
  const v = version ? `v${version}` : 'the new rules';
  rulesUndo(`Suggestion rules ${v} are on`, `approve suggestion rules ${v}`, r.activityId);
  return true;
}

/** Dismiss a rules proposal: kept as a dismissed version (the weekly review won't propose the same change without new decisions). */
export async function dismissRules(id: string) {
  const r = await rulesCall('Dismiss', () => atlas.dismissSuggestion(id));
  if (!r) return false;
  haptic('select');
  dropSuggestion(id);
  void loadRules();
  toast('Dismissed. Kept as evidence for next week');
  return true;
}

/** Propose: tell the agent what to change in the proposal. It shows "revising…" until the agent answers (live). */
export async function proposeToRules(id: string, body: string) {
  const r = await rulesCall('Send', () => atlas.sendSuggestionMessage(id, body));
  if (!r) return false;
  haptic('select');
  putSuggestion(r);
  return true;
}

/** "Couldn't revise · Try again": the same message goes back to the agent. */
export async function retryRulesRevision(id: string) {
  const r = await rulesCall('Try again', () => atlas.retrySuggestionRevision(id));
  if (r) putSuggestion(r);
}

/** A hand edit of one rule's text: the whole list as the next version (the rule is then yours: the weekly review leaves it alone). */
export async function editRuleText(ruleId: string, text: string) {
  const cur = state.rules;
  if (!cur) return false;
  const rules = cur.rules.map((r) => ({ id: r.id, text: r.id === ruleId ? text : r.text, applies: r.applies }));
  const r = await rulesCall('Save', () => atlas.putRules({ baseVersion: cur.version, rules }));
  if (!r) return false;
  haptic('success');
  await loadRules();
  rulesUndo(`Saved as v${r.version}`, `edit suggestion rules (v${r.version})`, r.activityId);
  return true;
}

/** Revert: an older version's rules become the next version (the history stays in order). */
export async function revertRules(version: number) {
  const r = await rulesCall('Revert', () => atlas.revertRules(version));
  if (!r) return false;
  haptic('success');
  await loadRules();
  rulesUndo(`Back to v${version}’s rules (now v${r.version})`, `revert suggestion rules to v${version}`, r.activityId);
  return true;
}

/* ------------------------------------------------------------------ settings (saved on the server) */

let settingsPatch: SettingsPatch | null = null;
let settingsTimer: ReturnType<typeof setTimeout> | undefined;

async function pushSettings() {
  const patch = settingsPatch;
  if (!patch) return;
  settingsPatch = null;
  try {
    const s = await atlas.putSettings(patch);
    set((st) => ({ ...st, settings: st.settings ? { ...st.settings, updatedAt: s.updatedAt } : s }));
    void cacheSet('settings', s);
  } catch (err) {
    settingsPatch = { ...patch, ...(settingsPatch ?? {}) };
    if (!(err instanceof ApiError && err.isNetwork)) toast('Couldn’t save your settings.', { tone: 'error' });
    settingsTimer = setTimeout(() => void pushSettings(), 5000);
  }
}
addEventListener('online', () => settingsPatch && void pushSettings());

/** REMINDERS: alert times are read in the time zone of the device in use (the server sends them). */
function syncTimeZone() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (tz && state.settings && state.settings.timeZone !== tz) updateSettings({ timeZone: tz });
}
addEventListener('visibilitychange', () => document.visibilityState === 'visible' && syncTimeZone());

export function updateSettings(patch: SettingsPatch) {
  set((s) => (s.settings ? { ...s, settings: { ...s.settings, ...patch } } : s));
  settingsPatch = { ...settingsPatch, ...patch };
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(() => void pushSettings(), 350);
}

/* ------------------------------------------------------------------ UI4-panels: rename and delete anything (kept in one block for merges) */

/** What goes with a node when it's deleted: the places under it and the notes/tasks in all of them. */
export function underOf(id: string): { places: number; items: number } {
  if (!state.places[id]) return { places: 0, items: 0 };
  const ids = placesUnder(id);
  let items = 0;
  for (const pid of ids) {
    const p = state.places[pid];
    if (p) items += p.counts.notes + p.counts.openTasks + p.counts.doneTasks;
  }
  return { places: ids.length - 1, items };
}

/** Renames a place, district, area or item (optimistic, through the outbox). Undo puts the old name back. */
export function renameNode(id: string, title: string) {
  const t = title.trim();
  const old = state.places[id]?.name ?? state.nodes[id]?.title ?? '';
  if (!t || t === old) return;
  rawRename(id, t);
  const e = record({ label: `rename ${old}`, undo: () => rawRename(id, old), redo: () => rawRename(id, t) });
  undoToast(`Renamed to ${q(t)}`, e);
}

/**
 * Deletes a node (soft, undoable). A place, district or area takes everything under it along (the
 * server cascades); the map drops them at once and Undo brings back exactly that batch.
 */
export function removeNode(id: string) {
  const p = state.places[id];
  if (!p) return removeItem(id);
  const extra = placesUnder(id).length - 1;
  let back = rawDeletePlace(id);
  const e = record({
    label: `delete ${p.name}`,
    undo: () => back(),
    redo: () => {
      back = rawDeletePlace(id);
    },
  });
  undoToast(`Deleted ${q(p.name)}${extra ? ` and ${extra} ${extra === 1 ? 'place' : 'places'} in it` : ''}`, e);
}

/* ------------------------------------------------------------------ UI6-web: note sheet + landmark moves (kept in one block for merges) */

function rawMoveItem(id: string, parentId: string) {
  const cur = state.nodes[id];
  if (cur) {
    // the item leaves its old place's list at once; its pin follows only if the new place is a place
    set((s) => putNode({ ...s, pins: Object.fromEntries(Object.entries(s.pins).filter(([k]) => k !== id)) }, { ...cur, parentId, updatedAt: now() }, true));
  }
  send({ opId: opId(), op: 'move_node', id, move: { parentId } });
  scheduleRefresh(500);
}

/** Moves a note or task to another place (the note sheet's ⋯ > Move). Undo puts it back. */
export function moveItem(id: string, parentId: string) {
  const cur = state.nodes[id];
  if (!cur || !cur.parentId || cur.parentId === parentId) return;
  const from = cur.parentId;
  void ensureLoaded(parentId);
  rawMoveItem(id, parentId);
  const e = record({ label: `move ${q(cur.title)} to ${placeName(parentId)}`, undo: () => rawMoveItem(id, from), redo: () => rawMoveItem(id, parentId) });
  undoToast(`Moved ${q(cur.title)} to ${placeName(parentId)}`, e);
}

/** "Note", "Task", "Decision"... for a kind. */
export const kindLabel = (n: Pick<Node, 'kind'>) => n.kind.charAt(0).toUpperCase() + n.kind.slice(1);

/* ------------------------------------------------------------------ UI6-web: attachments */

export interface Upload {
  key: string;
  nodeId: string;
  name: string;
  size: number;
  /** 0..1 */
  progress: number;
  error: string | null;
}

/**
 * Puts an attachment (new, changed, trashed or back) into the lists and counts.
 * `fromReply`: `a` is an HTTP reply that may be older than what SSE already delivered (a small PDF is
 * read before the upload reply lands), so a finished text/describe pass is never put back to pending.
 */
function putAttachment(a: Attachment, fromReply = false) {
  set((s) => {
    const cur = fromReply ? (s.attachments[a.nodeId] ?? []).find((x) => x.id === a.id) : undefined;
    if (cur) {
      if (a.textStatus === 'pending' && cur.textStatus !== 'pending') a = { ...a, textStatus: cur.textStatus, pageCount: cur.pageCount };
      if (a.describeStatus === 'pending' && cur.describeStatus !== 'pending') a = { ...a, describeStatus: cur.describeStatus, description: cur.description };
    }
    const list = (s.attachments[a.nodeId] ?? []).filter((x) => x.id !== a.id);
    const live = !a.deletedAt;
    const next = live ? [a, ...list].sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt)) : list;
    const had = (s.attachments[a.nodeId] ?? []).some((x) => x.id === a.id && !x.deletedAt);
    const known = s.attachments[a.nodeId] !== undefined;
    const count = known ? next.length : Math.max(0, (s.attachCounts[a.nodeId] ?? 0) + (live && !had ? 1 : !live && had ? -1 : 0));
    return { ...s, attachments: known || live ? { ...s.attachments, [a.nodeId]: next } : s.attachments, attachCounts: { ...s.attachCounts, [a.nodeId]: count } };
  });
}

/** Fetches a node's attachments (the note sheet calls it when it opens). */
export async function loadAttachments(nodeId: string) {
  try {
    const list = await atlas.listAttachments(nodeId);
    set((s) => ({ ...s, attachments: { ...s.attachments, [nodeId]: list }, attachCounts: { ...s.attachCounts, [nodeId]: list.length } }));
  } catch {
    /* offline: the sheet says so */
  }
}

const sizeText = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(b >= 10485760 ? 0 : 1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
export const fileSize = sizeText;

let upSeq = 0;
/** Uploads files to a node (one request each, with progress). Each new file is one undo step (undo = trash it). */
export async function uploadFiles(nodeId: string, files: File[]) {
  await Promise.all(
    files.map(async (file) => {
      const key = `u${++upSeq}`;
      const up: Upload = { key, nodeId, name: file.name || 'file', size: file.size, progress: 0, error: null };
      const patchUp = (p: Partial<Upload>) => set((s) => ({ ...s, uploads: s.uploads.map((u) => (u.key === key ? { ...u, ...p } : u)) }));
      // the limit, checked before anything is sent (the server checks again)
      const limit = attachmentLimitFor(file.type || 'application/octet-stream');
      if (file.size > limit) {
        const mb = Math.round(limit / 1048576);
        set((s) => ({ ...s, uploads: [...s.uploads, { ...up, error: `${up.name} is ${sizeText(file.size)}. Files can be up to ${mb} MB${mb === 25 ? ' (videos up to 200 MB)' : ''}.` }] }));
        return;
      }
      set((s) => ({ ...s, uploads: [...s.uploads, up] }));
      try {
        const r = await atlas.uploadAttachment(nodeId, file, { onProgress: (p) => patchUp({ progress: p }) });
        set((s) => ({ ...s, uploads: s.uploads.filter((u) => u.key !== key) }));
        putAttachment(r.attachment, true);
        if (!r.created) return void toast(`${up.name} is already attached here.`);
        const id = r.attachment.id;
        record({ label: `attach ${q(up.name)}`, undo: () => rawTrashAttachment(id), redo: () => rawRestoreAttachment(id) });
      } catch (err) {
        const msg =
          err instanceof ApiError && err.code === 'too_large'
            ? err.message || `${up.name} is too big. Files can be up to 25 MB (videos up to 200 MB).`
            : err instanceof ApiError && err.isNetwork
              ? `You’re offline. ${up.name} wasn’t attached.`
              : err instanceof ApiError && err.status === 404
                ? 'That note is gone.'
                : `Couldn’t attach ${up.name}${err instanceof Error && err.message ? `: ${err.message}` : ''}.`;
        patchUp({ error: msg, progress: 0 });
      }
    }),
  );
}
export const dismissUpload = (key: string) => set((s) => ({ ...s, uploads: s.uploads.filter((u) => u.key !== key) }));

function findAttachment(id: string): Attachment | undefined {
  for (const list of Object.values(state.attachments)) {
    const a = list.find((x) => x.id === id);
    if (a) return a;
  }
  return undefined;
}

async function rawTrashAttachment(id: string) {
  const a = findAttachment(id);
  if (a) putAttachment({ ...a, deletedAt: now() });
  const r = await atlas.deleteAttachment(id);
  putAttachment(r.attachment);
}
async function rawRestoreAttachment(id: string) {
  const r = await atlas.restoreAttachment(id);
  putAttachment(r.attachment);
}

/** Moves an attachment to the trash (Undo brings it back). */
export async function removeAttachment(id: string) {
  const a = findAttachment(id);
  const name = a?.filename ?? 'file';
  try {
    await rawTrashAttachment(id);
  } catch (err) {
    if (a) putAttachment(a);
    toast(err instanceof ApiError && err.isNetwork ? 'You’re offline. Removing files needs a connection.' : `Couldn’t remove ${name}.`, { tone: 'error' });
    return;
  }
  const e = record({ label: `remove ${q(name)}`, undo: () => rawRestoreAttachment(id), redo: () => rawTrashAttachment(id) });
  undoToast(`Removed ${q(name)}`, e);
}
