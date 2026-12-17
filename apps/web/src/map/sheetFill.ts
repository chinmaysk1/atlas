import { sheetScore, type NextDue } from '@atlas/core/due';
import { itemsOf, type getState } from './store';

/** What a sheet lists (done tasks are hidden): its loaded items, else the world's counts for the place. */
export function sheetFill(s: ReturnType<typeof getState>, id: string, now: number, tz?: string): { total: number; tasks: number; score: number } {
  let tasks = 0,
    notes = 0,
    next: NextDue | null = null;
  if (s.loaded[id]) {
    let best = Infinity;
    for (const n of itemsOf(s, id)) {
      if (n.kind !== 'task') notes++;
      else if (n.status !== 'done') {
        tasks++;
        const t = n.dueAt ? Date.parse(n.dueAt) : NaN;
        if (t < best) {
          best = t;
          next = { at: n.dueAt!, allDay: !!n.dueAllDay };
        }
      }
    }
  } else {
    const p = s.places[id];
    if (p) {
      tasks = p.counts.openTasks;
      notes = p.counts.notes;
      next = p.nextDue ?? null;
    }
  }
  return { total: tasks + notes, tasks, score: sheetScore(tasks + notes, next, now, tz) };
}
