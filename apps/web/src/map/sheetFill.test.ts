import { beforeAll, describe, expect, it } from 'vitest';
import type { getState } from './store';

// the store registers an 'online' listener when it loads; the tests run without a window
let sheetFill: typeof import('./sheetFill').sheetFill;
beforeAll(async () => {
  (globalThis as { addEventListener?: unknown }).addEventListener ??= () => undefined;
  ({ sheetFill } = await import('./sheetFill'));
});

type S = ReturnType<typeof getState>;
const NOW = Date.parse('2026-12-16T20:00:00Z');
const at = (h: number) => new Date(NOW + h * 3600_000).toISOString();
const task = (id: string, parentId: string, over: Record<string, unknown> = {}) => ({ id, parentId, kind: 'task', status: 'open', dueAt: null, dueAllDay: false, ...over });
const note = (id: string, parentId: string) => ({ id, parentId, kind: 'note', status: 'open' });
// the shape sheetFill reads: loaded places list their nodes, the others come from the world's counts and nextDue
const state = (places: Record<string, unknown>, nodes: unknown[] = [], loaded: string[] = []): S =>
  ({ places, nodes: Object.fromEntries(nodes.map((n) => [(n as { id: string }).id, n])), loaded: Object.fromEntries(loaded.map((id) => [id, true])) }) as unknown as S;
const place = (counts: { notes: number; openTasks: number }, nextDue: { at: string; allDay: boolean } | null = null) => ({ counts: { ...counts, doneTasks: 0 }, nextDue });

describe('sheetFill', () => {
  it('with no due dates anywhere, the score orders sheets by item count, as the old sort did', () => {
    const s = state({ a: place({ notes: 1, openTasks: 2 }), b: place({ notes: 0, openTasks: 20 }), c: place({ notes: 6, openTasks: 1 }), d: place({ notes: 0, openTasks: 1 }) });
    const order = (ids: string[]) => [...ids].sort((x, y) => sheetFill(s, y, NOW).score - sheetFill(s, x, NOW).score || sheetFill(s, y, NOW).tasks - sheetFill(s, x, NOW).tasks);
    const old = (ids: string[]) => [...ids].sort((x, y) => sheetFill(s, y, NOW).total - sheetFill(s, x, NOW).total || sheetFill(s, y, NOW).tasks - sheetFill(s, x, NOW).tasks);
    expect(order(['a', 'b', 'c', 'd'])).toEqual(old(['a', 'b', 'c', 'd']));
    expect(order(['d', 'c', 'b', 'a'])).toEqual(['b', 'c', 'a', 'd']);
  });

  it('an unloaded place due tomorrow outranks a fuller place with no due date', () => {
    const s = state({ full: place({ notes: 10, openTasks: 10 }), soon: place({ notes: 0, openTasks: 1 }, { at: at(24), allDay: false }) });
    expect(sheetFill(s, 'soon', NOW).score).toBeGreaterThan(sheetFill(s, 'full', NOW).score);
  });

  it('a loaded place reads its own open tasks: done tasks and notes do not count as due', () => {
    const s = state(
      { p: place({ notes: 1, openTasks: 1 }) },
      [note('n', 'p'), task('done', 'p', { status: 'done', dueAt: at(-5) }), task('later', 'p', { dueAt: at(300) }), task('soon', 'p', { dueAt: at(6) })],
      ['p'],
    );
    const f = sheetFill(s, 'p', NOW);
    expect([f.total, f.tasks]).toEqual([3, 2]);
    // nearest due is the task due in 6 h (urgency .92), not the finished one (overdue) or the one 300 h out
    expect(f.score).toBeCloseTo(6 * 0.92 + Math.log(4), 5);
  });

  it('a loaded place with no due dates scores on its items alone', () => {
    const s = state({ p: place({ notes: 0, openTasks: 0 }) }, [note('n', 'p'), task('t', 'p')], ['p']);
    expect(sheetFill(s, 'p', NOW).score).toBeCloseTo(Math.log(3), 10);
  });
});
