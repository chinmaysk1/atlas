// In-memory notes/tasks/links for the P1 look slice (fixture state; the real API replaces it in P2).
// Both place views (side sheet and in-map cards) read and write this, so edits show in either.
import { useSyncExternalStore } from 'react';
import { places as seed, world, entityName, type Note, type PlaceInfo, type Task } from '../fixtures';

/** A link between two items inside one place (note ↔ task), drawn between their pins. */
export interface PinLink {
  a: string;
  b: string;
}

interface State {
  places: Record<string, PlaceInfo>;
  pinLinks: PinLink[];
  /** Scene pin id -> the note/task it stands for. */
  pinItem: Record<string, string>;
}

const pinItem: Record<string, string> = {};
for (const pin of world.pins) {
  const p = seed[pin.placeId];
  const it = p && [...p.notes, ...p.tasks].find((x) => x.title === pin.title);
  if (it) pinItem[pin.id] = it.id;
}
let state: State = { places: structuredClone(seed), pinLinks: [], pinItem };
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

let seq = 0;
const uid = (p: string) => `${p}-new-${++seq}`;
const patchPlace = (id: string, fn: (p: PlaceInfo) => PlaceInfo) => set((s) => (s.places[id] ? { ...s, places: { ...s.places, [id]: fn(s.places[id]) } } : s));

export function addItem(placeId: string, kind: 'note' | 'task', title: string): string {
  const id = uid(kind === 'note' ? 'n' : 't');
  patchPlace(placeId, (p) =>
    kind === 'note'
      ? { ...p, notes: [{ id, title, body: '', updated: 'Just now' }, ...p.notes] }
      : { ...p, tasks: [{ id, title, done: false }, ...p.tasks] },
  );
  return id;
}
export function bindPin(pinId: string, itemId: string) {
  set((s) => ({ ...s, pinItem: { ...s.pinItem, [pinId]: itemId } }));
}
export const pinOf = (itemId: string) => Object.keys(state.pinItem).find((k) => state.pinItem[k] === itemId) ?? null;
export function findItem(placeId: string, id: string): { kind: 'note'; it: Note } | { kind: 'task'; it: Task } | null {
  const p = state.places[placeId];
  const n = p?.notes.find((x) => x.id === id);
  if (n) return { kind: 'note', it: n };
  const t = p?.tasks.find((x) => x.id === id);
  return t ? { kind: 'task', it: t } : null;
}
export function editNote(placeId: string, id: string, patch: Partial<Pick<Note, 'title' | 'body'>>) {
  patchPlace(placeId, (p) => ({ ...p, notes: p.notes.map((n) => (n.id === id ? { ...n, ...patch, updated: 'Just now' } : n)) }));
}
export function editTask(placeId: string, id: string, patch: Partial<Pick<Task, 'title' | 'done'>>) {
  patchPlace(placeId, (p) => ({ ...p, tasks: p.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
}
/** Links two places both ways. Returns false if they were already linked. */
export function linkPlaces(a: string, b: string): boolean {
  if (a === b || state.places[a]?.connected.some((c) => c.to === b)) return false;
  const add = (from: string, to: string) => patchPlace(from, (p) => ({ ...p, connected: [...p.connected, { to, label: entityName(to), why: 'Linked by you.' }] }));
  add(a, b);
  add(b, a);
  return true;
}
export function linkItems(a: string, b: string): boolean {
  if (a === b || state.pinLinks.some((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a))) return false;
  set((s) => ({ ...s, pinLinks: [...s.pinLinks, { a, b }] }));
  return true;
}

/** Rough recency for the fixture "updated" strings (lower = newer). */
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function age(updated: string): number {
  if (updated === 'Just now') return -1;
  if (updated === 'Today') return 0;
  if (updated === 'Yesterday') return 1;
  const d = DAYS.indexOf(updated);
  if (d >= 0) return 2 + ((new Date().getDay() - d + 7) % 7);
  if (/week/i.test(updated)) return 9;
  return 30;
}

/** Places under an entity (an area, district or the place itself). */
export function placesUnder(id: string): string[] {
  const kids = (pid: string): string[] => world.entities.filter((e) => e.parent === pid).flatMap((e) => [e.id, ...kids(e.id)]);
  return [id, ...kids(id)].filter((x) => state.places[x]);
}

/** First line of a note body, plain (markdown marks stripped). */
export const snippet = (s: string) =>
  (s.split('\n').find((l) => l.trim()) ?? '')
    .replace(/^\s*[-*]\s+/, '')
    .replace(/[*_`]/g, '')
    .trim();
