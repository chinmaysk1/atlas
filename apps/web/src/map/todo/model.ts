// REMINDERS S5: the To do list as pure functions (no DOM, no React): which tasks it shows, its By date sections and
// By place groups, their order, and the button's badge. TodoPanel.tsx draws what these return.
import type { Node } from '@atlas/core/api';
import { rowDue } from '../due/model';

/** By date sections, in order. */
export type Bucket = 'late' | 'today' | 'tomorrow' | 'week' | 'later' | 'none';
export const SECTIONS: { key: Bucket; title: string }[] = [
  { key: 'late', title: 'Overdue' },
  { key: 'today', title: 'Today' },
  { key: 'tomorrow', title: 'Tomorrow' },
  { key: 'week', title: 'Next 7 days' },
  { key: 'later', title: 'Later' },
  { key: 'none', title: 'No date' },
];

/** Done tasks stay in the list (behind "Show N done") this long after they were checked off. */
export const DONE_FOR_MS = 86_400_000;

/** Whole days from today to the due's day, on this device's calendar. */
function daysAway(iso: string, now: Date): number {
  const d = new Date(iso);
  return Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
}

/** Which section an open task goes in. Late: its time (or, all-day, its whole day) is over. */
export function bucketOf(t: Pick<Node, 'dueAt' | 'dueAllDay'>, now: Date): Bucket {
  if (!t.dueAt) return 'none';
  if (rowDue(t, now)?.late) return 'late';
  const n = daysAway(t.dueAt, now);
  return n <= 0 ? 'today' : n === 1 ? 'tomorrow' : n <= 7 ? 'week' : 'later';
}

/** Sort key of a due: its day, all-day first within a day (as on the iPhone), then the time. Undated last. */
export function dueKey(t: Pick<Node, 'dueAt' | 'dueAllDay'>): number {
  if (!t.dueAt) return Infinity;
  const d = new Date(t.dueAt);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return day + (t.dueAllDay ? 0 : (d.getHours() * 60 + d.getMinutes() + 1) * 60_000);
}

export interface TodoCtx {
  /** A place's name ("" when unknown). */
  name: (placeId: string) => string;
  now: Date;
}

const isOpen = (t: Node) => t.status !== 'done';
/** Earlier due first; undated by place, then the place's own order (highest sort first). */
const byDue = (ctx: TodoCtx) => (a: Node, b: Node) =>
  dueKey(a) - dueKey(b) || ctx.name(a.parentId ?? '').localeCompare(ctx.name(b.parentId ?? '')) || b.sort - a.sort || (a.id < b.id ? -1 : 1);

/** The tasks the list shows: live tasks in a place on the map, open or checked off in the last day. */
export function todoTasks(nodes: Iterable<Node>, isPlace: (id: string) => boolean, now: Date): Node[] {
  const out: Node[] = [];
  for (const n of nodes) {
    if (n.kind !== 'task' || n.deletedAt || !n.parentId || !isPlace(n.parentId)) continue;
    if (n.status === 'open' || (n.status === 'done' && now.getTime() - Date.parse(n.updatedAt) < DONE_FOR_MS)) out.push(n);
  }
  return out;
}

export interface Section {
  key: Bucket;
  title: string;
  tasks: Node[];
}

/** By date: Overdue, Today, Tomorrow, Next 7 days, Later, No date (empty ones left out). */
export function byDate(tasks: Node[], ctx: TodoCtx): Section[] {
  const open = tasks.filter(isOpen).sort(byDue(ctx));
  return SECTIONS.map((s) => ({ ...s, tasks: open.filter((t) => bucketOf(t, ctx.now) === s.key) })).filter((s) => s.tasks.length);
}

export interface Group {
  placeId: string;
  tasks: Node[];
  score: number;
}

/**
 * By place: one group per place, the place whose sheet would win room on the map first (`score`: the map's sheet
 * score); inside, the late ones and then by due, undated last in the place's own order.
 */
export function byPlace(tasks: Node[], ctx: TodoCtx, score: (placeId: string, open: Node[]) => number): Group[] {
  const groups = new Map<string, Node[]>();
  for (const t of tasks.filter(isOpen)) {
    const list = groups.get(t.parentId!) ?? [];
    list.push(t);
    groups.set(t.parentId!, list);
  }
  return [...groups]
    .map(([placeId, list]) => ({ placeId, tasks: list.sort(byDue(ctx)), score: score(placeId, list) }))
    .sort((a, b) => b.score - a.score || ctx.name(a.placeId).localeCompare(ctx.name(b.placeId)));
}

/** The done ones ("Show N done"), the latest checked off first. */
export const doneTasks = (tasks: Node[]) => tasks.filter((t) => !isOpen(t)).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

/** The badge on the To do button: open tasks that are late or due today (like the iPhone's Today). */
export const badgeCount = (tasks: Node[], now: Date) => tasks.filter((t) => isOpen(t) && ['late', 'today'].includes(bucketOf(t, now))).length;
