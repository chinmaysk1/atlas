// DEV ONLY, temporary: an in-memory stand-in for the server, used while the real routes (branch p2-api)
// don't exist yet. It is a `fetch` that answers the contract's routes, so the app runs through the real
// typed client. Deleted once p2-api is merged.
import type { Activity, Link, Node, NodeKind, Place, Revision, Settings, Suggestion, SyncOp, WorldData, WorldPlace } from '@atlas/core/api';
import { places as fixturePlaces, world as fixtureWorld } from '../fixtures';
import layout from '../fixtures/layout.json';
import { uuid } from './ids';

type Json = Record<string, unknown>;
const L = layout as Record<string, { x: number; z: number }>;
const iso = () => new Date().toISOString();
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const err = (status: number, error: string, message?: string) => json({ error, message }, status);

export function createFakeFetch() {
  const nodes = new Map<string, Node>();
  const placeRows = new Map<string, Place>();
  const links = new Map<string, Link>();
  const revs = new Map<string, Revision[]>();
  const acts: (Activity & { undo?: () => void })[] = [];
  const done = new Map<string, unknown>();
  let seq = 1;
  let settings: Settings = { palette: 'day', primary: '#0a84ff', secondary: '#34c759', placeView: 'cards', updatedAt: iso() };
  const sinks = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const enc = new TextEncoder();
  const idOf = new Map<string, string>(); // fixture id -> uuid

  const mk = (kind: NodeKind, title: string, parentId: string | null, extra: Partial<Node> = {}): Node => {
    const t = iso();
    return {
      id: uuid(), kind, title, bodyMd: '', status: kind === 'task' ? 'open' : null, priority: 0, dueAt: null, revisitAt: null,
      parentId, sort: nodes.size, slot: null, createdBy: 'you', createdAt: t, updatedAt: t, deletedAt: null, ...extra,
    };
  };

  /* seed from the old fixtures */
  const GROW = 3400;
  for (const e of fixtureWorld.entities) {
    const n = mk(e.kind, e.name, e.parent ? idOf.get(e.parent)! : null, { bodyMd: fixturePlaces[e.id]?.subtitle ?? '' });
    idOf.set(e.id, n.id);
    nodes.set(n.id, n);
    const p = L[e.id]!;
    placeRows.set(n.id, {
      nodeId: n.id, x: p.x, z: p.z, lat: null, lon: null, footprintM: null, address: e.id, revealRadiusM: null,
      growRadiusM: e.kind === 'area' ? (e.growRadius ?? GROW) : null, scene: e.scene ?? null, kit: null, scale: e.scale ?? null,
      labelX: e.labelAt ? (L[e.id === 'projects' ? 'tech' : e.id === 'academics' ? 'calpoly' : 'downtown']?.x ?? null) : null,
      labelZ: e.labelAt ? (L[e.id === 'projects' ? 'tech' : e.id === 'academics' ? 'calpoly' : 'downtown']?.z ?? null) : null,
      labelY: e.labelY ?? null, assetId: null, placedBy: 'you',
    });
  }
  const fixIds = new Map<string, string>();
  for (const [pid, info] of Object.entries(fixturePlaces)) {
    const parent = idOf.get(pid)!;
    for (const x of info.notes) {
      const n = mk('note', x.title, parent, { bodyMd: x.body });
      fixIds.set(x.id, n.id);
      nodes.set(n.id, n);
    }
    for (const x of info.tasks) {
      const n = mk('task', x.title, parent, { status: x.done ? 'done' : 'open' });
      fixIds.set(x.id, n.id);
      nodes.set(n.id, n);
    }
  }
  for (const pin of fixtureWorld.pins) {
    const n = [...nodes.values()].find((x) => x.parentId === idOf.get(pin.placeId) && x.title === pin.title);
    if (n && pin.slot) n.slot = pin.slot;
  }
  for (const l of fixtureWorld.links) addLinkRow(idOf.get(l.from)!, idOf.get(l.to)!);
  function addLinkRow(src: string, dst: string, id = uuid()): Link {
    const t = iso();
    const l: Link = { id, src, dst, kind: 'related', reason: null, state: 'approved', createdBy: 'you', createdAt: t, updatedAt: t, deletedAt: null };
    links.set(id, l);
    return l;
  }
  const sug: Suggestion[] = [];
  const spotter = idOf.get('spotter')!;
  const uiux = idOf.get('uiux')!;
  const ref = (id: string) => refOf(id);
  sug.push({
    id: uuid(), op: { op: 'link', link: { src: spotter, dst: uiux, kind: 'related' } }, title: 'Link Spotter and UI/UX course',
    reason: 'The settings redesign is your case study.', sourceRef: null, createdBy: 'Claude', state: 'pending', createdAt: iso(), resolvedAt: null,
    refs: [ref(spotter), ref(uiux)],
  });

  /* helpers */
  function crumbs(id: string) {
    const out: { id: string; title: string; kind: NodeKind }[] = [];
    for (let p = nodes.get(id)?.parentId; p; p = nodes.get(p)?.parentId) {
      const n = nodes.get(p)!;
      out.unshift({ id: n.id, title: n.title, kind: n.kind });
    }
    return out;
  }
  function placeOf(id: string): string | null {
    for (let n = nodes.get(id); n; n = n.parentId ? nodes.get(n.parentId) : undefined) if (placeRows.has(n.id)) return n.id;
    return null;
  }
  function refOf(id: string) {
    const n = nodes.get(id)!;
    return { id, kind: n.kind, title: n.title, status: n.status, parentId: n.parentId, deletedAt: n.deletedAt, placeId: placeOf(id), breadcrumb: crumbs(id) };
  }
  const first = (s: string) => (s.split('\n').find((l) => l.trim()) ?? '').replace(/[*_`-]/g, '').trim();
  const live = (n: Node) => !n.deletedAt;
  const isUnder = (x: Node, id: string) => {
    for (let q: string | null | undefined = x.parentId; q; q = nodes.get(q)?.parentId) if (q === id) return true;
    return false;
  };
  const emit = (e: Json) => {
    seq++;
    const data = JSON.stringify({ ...e, seq, at: iso(), actor: 'you' });
    for (const c of sinks) c.enqueue(enc.encode(`id: ${seq}\ndata: ${data}\n\n`));
  };
  function log(action: string, n: Node | null, summary: string, undo?: () => void) {
    const a: Activity & { undo?: () => void } = {
      id: uuid(), seq, actor: 'you', action, targetId: n?.id ?? null, targetKind: n?.kind ?? null, targetTitle: n?.title ?? null, summary,
      where: n ? crumbs(n.id).map((c) => c.title).join(' › ') : null, undoable: !!undo, undoneAt: null, at: iso(), undo,
    };
    acts.unshift(a);
    emit({ type: 'activity', activity: pub(a) });
    return a.id;
  }
  const pub = (a: Activity & { undo?: () => void }): Activity => {
    const { undo, ...rest } = a;
    return { ...rest, undoable: !!undo && !a.undoneAt && acts.indexOf(a) < 20 };
  };
  function snap(n: Node, reason: string) {
    const r: Revision = { id: uuid(), nodeId: n.id, snapshot: { ...n }, reason, actor: 'you', at: iso() };
    revs.set(n.id, [r, ...(revs.get(n.id) ?? [])]);
  }
  const write = (n: Node, op: 'created' | 'updated' | 'deleted' | 'restored' | 'reverted', reason: string) => {
    nodes.set(n.id, n);
    snap(n, reason);
    emit({ type: 'node', op, node: n, place: placeRows.get(n.id) ?? null, affected: [n.id] });
  };
  const result = (n: Node, activityId: string | null) => ({ node: n, place: placeRows.get(n.id) ?? null, affected: [n.id], activityId });

  function create(b: Json) {
    const input = b as unknown as { id?: string; kind: NodeKind; title: string; bodyMd?: string; parentId?: string | null; status?: Node['status'] };
    const n = mk(input.kind, input.title, input.parentId ?? null, { bodyMd: input.bodyMd ?? '', status: input.status ?? (input.kind === 'task' ? 'open' : null) });
    if (input.id) n.id = input.id;
    write(n, 'created', 'create');
    const id = log('create', n, `added ${n.kind === 'task' ? 'a task' : 'a note'} “${n.title}”`, () => remove(n.id, true));
    return result(n, id);
  }
  function patch(id: string, b: Json) {
    const cur = nodes.get(id);
    if (!cur) return null;
    const before = { ...cur };
    const n: Node = { ...cur, ...(b as Partial<Node>), updatedAt: iso() };
    write(n, 'updated', 'update');
    return result(n, log('update', n, `edited “${n.title}”`, () => write({ ...before, updatedAt: iso() }, 'reverted', 'undo')));
  }
  function remove(id: string, quiet = false) {
    const cur = nodes.get(id);
    if (!cur) return null;
    const n: Node = { ...cur, deletedAt: iso() };
    write(n, 'deleted', 'delete');
    return result(n, quiet ? null : log('delete', n, `deleted “${n.title}”`, () => restore(id, true)));
  }
  function restore(id: string, quiet = false) {
    const cur = nodes.get(id);
    if (!cur) return null;
    const n: Node = { ...cur, deletedAt: null, updatedAt: iso() };
    write(n, 'restored', 'restore');
    return result(n, quiet ? null : log('restore', n, `restored “${n.title}”`));
  }
  function link(b: Json) {
    const i = b as unknown as { id?: string; src: string; dst: string };
    const ex = [...links.values()].find((l) => l.src === i.src && l.dst === i.dst && !l.deletedAt);
    if (ex) return { link: ex, created: false, activityId: null };
    const l = addLinkRow(i.src, i.dst, i.id);
    emit({ type: 'link', op: 'created', link: l });
    const id = log('link', nodes.get(i.src) ?? null, `linked “${nodes.get(i.src)?.title}” and “${nodes.get(i.dst)?.title}”`);
    return { link: l, created: true, activityId: id };
  }

  function world(): WorldData {
    const pl: WorldPlace[] = [...placeRows.values()].map((p) => {
      const n = nodes.get(p.nodeId)!;
      const under = [...nodes.values()].filter((x) => live(x) && !placeRows.has(x.id) && placeOf(x.id) && isUnder(x, n.id));
      const direct = under.filter((x) => x.parentId === n.id);
      const cnt = (xs: Node[]) => ({ notes: xs.filter((x) => x.kind !== 'task').length, openTasks: xs.filter((x) => x.kind === 'task' && x.status === 'open').length });
      return {
        id: n.id, kind: n.kind as 'area' | 'district' | 'place', name: n.title, subtitle: first(n.bodyMd), parentId: n.parentId, x: p.x, z: p.z, lat: null, lon: null,
        address: p.address, scene: p.scene, kit: p.kit, scale: p.scale, growRadiusM: p.growRadiusM, footprintM: null, labelX: p.labelX, labelZ: p.labelZ, labelY: p.labelY,
        counts: { ...cnt(direct), doneTasks: direct.filter((x) => x.kind === 'task' && x.status === 'done').length }, subtree: cnt(under),
        recent: under.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 3).map((x) => ({ id: x.id, title: x.title, snippet: first(x.bodyMd), type: x.kind === 'task' ? 'task' as const : 'note' as const, placeId: placeOf(x.id)!, updatedAt: x.updatedAt })),
      };
    });
    const pins = [...nodes.values()].filter((x) => live(x) && x.parentId && placeRows.get(x.parentId) && nodes.get(x.parentId)!.kind === 'place' && x.kind !== 'place').map((x) => ({
      id: x.id, placeId: x.parentId!, slot: x.slot, title: x.title, snippet: first(x.bodyMd), type: x.kind === 'task' ? 'task' as const : 'note' as const, done: x.status === 'done', updatedAt: x.updatedAt,
    }));
    const wl = new Map<string, { from: string; to: string; count: number; linkId: string }>();
    for (const l of links.values()) {
      if (l.deletedAt) continue;
      const a = placeOf(l.src), b = placeOf(l.dst);
      if (!a || !b || a === b) continue;
      const k = [a, b].sort().join('|');
      const ex = wl.get(k);
      if (ex) ex.count++;
      else wl.set(k, { from: a, to: b, count: 1, linkId: l.id });
    }
    const ent = fixtureWorld.landmarks.map((l, i) => {
      const at = { 'ring-campus': 'tech', 'calpoly-campus': 'calpoly', 'stadium-bowl': 'stadium', 'p-letter': 'p-letter', 'market-hall': 'downtown' }[l.asset]!;
      return { id: `lm-${i}`, asset: l.asset, ownerId: idOf.get(l.owner)!, x: L[at]!.x, z: L[at]!.z, lat: null, lon: null, scale: l.scale ?? null, heading: l.heading ?? null };
    });
    return {
      places: pl, landmarks: ent as WorldData['landmarks'], pins, links: [...wl.values()], grown: [...placeRows.values()].filter((p) => nodes.get(p.nodeId)!.kind === 'area').map((p) => p.nodeId),
      counts: { places: pl.length, notes: 0, openTasks: 0, suggestions: sug.filter((s) => s.state === 'pending').length }, seq, generatedAt: iso(),
    };
  }

  function search(q: string) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const out = [];
    for (const n of nodes.values()) {
      if (!live(n)) continue;
      const t = n.title.toLowerCase(), b = n.bodyMd.toLowerCase();
      const s = words.reduce((k, w) => k + (t.startsWith(w) ? 4 : t.includes(w) ? 3 : b.includes(w) ? 1 : 0), 0);
      if (!s) continue;
      out.push({ id: n.id, kind: n.kind, title: n.title, snippet: first(n.bodyMd), status: n.status, score: s, via: 'text' as const, viaTitle: null, breadcrumb: crumbs(n.id), placeId: placeOf(n.id), updatedAt: n.updatedAt });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 8);
  }

  function suggestHome(text: string) {
    const words = text.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
    const score = (s: string) => words.filter((w) => s.toLowerCase().includes(w)).length;
    const homes = [...placeRows.values()]
      .map((p) => nodes.get(p.nodeId)!)
      .filter((n) => n.kind !== 'area')
      .map((n) => {
        const kids = [...nodes.values()].filter((x) => x.parentId === n.id && live(x));
        const s = score(n.title) * 2 + kids.reduce((k, x) => k + score(x.title + ' ' + x.bodyMd), 0);
        return { n, s };
      })
      .sort((a, b) => b.s - a.s);
    const home = (h: { n: Node; s: number }) => ({ nodeId: h.n.id, title: h.n.title, kind: h.n.kind, breadcrumb: crumbs(h.n.id), reason: h.s ? `Mentions words from ${h.n.title}` : 'No strong match yet', score: Math.min(1, h.s / 4) });
    const ls = [...nodes.values()].filter((x) => live(x) && !placeRows.has(x.id)).map((x) => ({ x, s: score(x.title + ' ' + x.bodyMd) })).filter((x) => x.s).sort((a, b) => b.s - a.s).slice(0, 3);
    return {
      home: homes[0] ? home(homes[0]) : null, alternates: homes.slice(1, 3).map(home),
      links: ls.map(({ x, s }) => ({ nodeId: x.id, title: x.title, kind: x.kind, breadcrumb: crumbs(x.id), linkKind: 'related' as const, reason: `Shares ${s} word${s > 1 ? 's' : ''}`, score: Math.min(1, s / 3) })),
    };
  }

  function sync(ops: SyncOp[]) {
    return {
      results: ops.map((op) => {
        if (done.has(op.opId)) return { opId: op.opId, status: 'duplicate', result: done.get(op.opId), error: null };
        let r: unknown = null;
        if (op.op === 'create_node') r = create(op.node as Json);
        else if (op.op === 'update_node') r = patch(op.id, op.patch as Json);
        else if (op.op === 'delete_node') r = remove(op.id);
        else if (op.op === 'restore_node') r = restore(op.id);
        else if (op.op === 'create_link') r = link(op.link as Json);
        else if (op.op === 'delete_link') {
          const l = links.get(op.id);
          if (l) {
            l.deletedAt = iso();
            emit({ type: 'link', op: 'deleted', link: l });
            r = { link: l, created: false, activityId: null };
          }
        }
        if (!r) return { opId: op.opId, status: 'error', result: null, error: { code: 'not_found', message: 'Not found' } };
        done.set(op.opId, r);
        return { opId: op.opId, status: 'ok', result: r, error: null };
      }),
      serverTime: iso(),
    };
  }

  return async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input, 'http://x');
    const path = url.pathname.replace(/^\/api/, '');
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? (JSON.parse(String(init.body)) as Json) : {};
    const m = (re: RegExp) => re.exec(path);
    let r: RegExpExecArray | null;
    if (path === '/me') return json({ setupRequired: false, user: { id: uuid(), username: 'dev' }, csrfToken: 'dev' });
    if (path === '/events') {
      let c!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(ctl) {
          c = ctl;
          sinks.add(ctl);
          ctl.enqueue(enc.encode(`id: ${seq}\ndata: ${JSON.stringify({ type: 'hello', seq, at: iso(), actor: 'you' })}\n\n`));
        },
        cancel() {
          sinks.delete(c);
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    }
    if (path === '/world') return json(world());
    if (path === '/settings') {
      if (method === 'PUT') {
        settings = { ...settings, ...body, updatedAt: iso() } as Settings;
        emit({ type: 'settings', settings });
      }
      return json(settings);
    }
    if (path === '/sync') return json(sync(body.ops as SyncOp[]));
    if (path === '/search') return json({ results: search(url.searchParams.get('q') ?? '') });
    if (path === '/suggest-home') return json(suggestHome(String(body.text ?? '')));
    if (path === '/suggestions') return json({ suggestions: sug.filter((s) => s.state === 'pending'), pendingCount: sug.filter((s) => s.state === 'pending').length });
    if ((r = m(/^\/suggestions\/([^/]+)\/(approve|dismiss)$/))) {
      const s = sug.find((x) => x.id === r![1]);
      if (!s) return err(404, 'not_found');
      s.state = r[2] === 'approve' ? 'approved' : 'dismissed';
      if (s.state === 'approved' && s.op.op === 'link') link(s.op.link as Json);
      emit({ type: 'suggestion', op: s.state, suggestion: s });
      return json({ suggestion: s, activityId: null });
    }
    if (path === '/activity') return json({ activity: acts.map(pub).slice(0, 60) });
    if ((r = m(/^\/activity\/([^/]+)\/undo$/))) {
      const a = acts.find((x) => x.id === r![1]);
      if (!a?.undo) return err(409, 'not_undoable');
      a.undo();
      a.undoneAt = iso();
      const rec = log('undo', null, `undid: ${a.summary}`);
      return json({ undone: pub(a), activity: pub(acts.find((x) => x.id === rec)!), affected: [] });
    }
    if (path === '/sessions') return json({ sessions: [{ id: 'cur', userAgent: navigator.userAgent, createdAt: iso(), lastSeenAt: iso(), current: true }] });
    if (path === '/account/password') return json({ ok: true });
    if ((r = m(/^\/nodes\/([^/]+)$/))) {
      const id = r[1]!;
      if (method === 'GET') {
        const n = nodes.get(id);
        if (!n) return err(404, 'not_found');
        const children = [...nodes.values()].filter((x) => x.parentId === id && live(x));
        const ids = new Set([id, ...children.map((c) => c.id)]);
        const ls = [...links.values()].filter((l) => !l.deletedAt && (ids.has(l.src) || ids.has(l.dst)));
        const refs: Json = {};
        for (const l of ls) for (const e of [l.src, l.dst]) refs[e] = refOf(e);
        return json({ node: n, place: placeRows.get(id) ?? null, breadcrumb: crumbs(id), children, places: [], links: ls, refs, sources: [] });
      }
      const res = method === 'PATCH' ? patch(id, body) : method === 'DELETE' ? remove(id) : null;
      return res ? json(res) : err(404, 'not_found');
    }
    if (path === '/nodes' && method === 'POST') return json(create(body));
    if ((r = m(/^\/nodes\/([^/]+)\/restore$/))) return json(restore(r[1]!));
    if ((r = m(/^\/nodes\/([^/]+)\/revisions$/))) return json({ revisions: revs.get(r[1]!) ?? [] });
    if ((r = m(/^\/nodes\/([^/]+)\/revisions\/([^/]+)\/restore$/))) {
      const rv = (revs.get(r[1]!) ?? []).find((x) => x.id === r![2]);
      if (!rv) return err(404, 'not_found');
      const n: Node = { ...rv.snapshot, updatedAt: iso() };
      write(n, 'reverted', 'revert');
      return json(result(n, log('revert', n, `restored an earlier version of “${n.title}”`)));
    }
    if (path === '/links' && method === 'POST') return json(link(body));
    return err(404, 'not_found', `fake server: ${method} ${path}`);
  };
}
