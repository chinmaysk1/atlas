import { describe, expect, it } from 'vitest';
import type { Node } from '@atlas/core/api';
import { badgeCount, bucketOf, byDate, byPlace, doneTasks, dueKey, todoTasks } from './model';

// Wed Dec 16 2026, 10:00 on this machine's clock
const now = new Date(2026, 11, 16, 10, 0);
const at = (d: number, h = 12, m = 0) => new Date(2026, 11, d, h, m).toISOString();
let seq = 0;
const task = (o: Partial<Node> = {}): Node =>
  ({
    id: `t${++seq}`,
    kind: 'task',
    title: `Task ${seq}`,
    bodyMd: '',
    status: 'open',
    priority: 0,
    dueAt: null,
    dueAllDay: false,
    reminders: [],
    revisitAt: null,
    parentId: 'a',
    sort: 0,
    slot: null,
    createdBy: 'you',
    createdAt: at(1),
    updatedAt: at(16, 9),
    deletedAt: null,
    ...o,
  }) as Node;
const names: Record<string, string> = { a: 'CSC 4553', b: 'Lexus IS350', c: 'Groceries' };
const ctx = { name: (id: string) => names[id] ?? '', now };

describe('To do: sections', () => {
  it('puts each open task in Overdue, Today, Tomorrow, Next 7 days, Later or No date', () => {
    expect(bucketOf(task({ dueAt: at(16, 9) }), now)).toBe('late'); // an hour ago
    expect(bucketOf(task({ dueAt: at(16, 17) }), now)).toBe('today');
    expect(bucketOf(task({ dueAt: at(16), dueAllDay: true }), now)).toBe('today'); // all-day: late only once the day is over
    expect(bucketOf(task({ dueAt: at(15), dueAllDay: true }), now)).toBe('late');
    expect(bucketOf(task({ dueAt: at(17, 23, 30) }), now)).toBe('tomorrow');
    expect(bucketOf(task({ dueAt: at(23, 8) }), now)).toBe('week');
    expect(bucketOf(task({ dueAt: at(24, 8) }), now)).toBe('later');
    expect(bucketOf(task(), now)).toBe('none');
  });

  it('orders a day by due, all-day first; undated by place, then the place’s own order', () => {
    const timed = task({ title: 'timed 5 PM', dueAt: at(16, 17) });
    const allDay = task({ title: 'all-day', dueAt: at(16), dueAllDay: true });
    const early = task({ title: 'timed 11 AM', dueAt: at(16, 11) });
    const u1 = task({ title: 'groceries', parentId: 'c', sort: 9 });
    const u2 = task({ title: 'csc low', parentId: 'a', sort: 1 });
    const u3 = task({ title: 'csc high', parentId: 'a', sort: 5 });
    const late = task({ title: 'late', dueAt: at(12), dueAllDay: true, parentId: 'b' });
    const s = byDate([timed, u1, allDay, u2, early, u3, late], ctx);
    expect(s.map((x) => x.title)).toEqual(['Overdue', 'Today', 'No date']);
    expect(s[1]!.tasks.map((t) => t.title)).toEqual(['all-day', 'timed 11 AM', 'timed 5 PM']);
    expect(s[2]!.tasks.map((t) => t.title)).toEqual(['csc high', 'csc low', 'groceries']);
    expect(dueKey(allDay)).toBeLessThan(dueKey(early));
  });

  it('leaves done tasks out of the sections and lists them newest first', () => {
    const a = task({ status: 'done', updatedAt: at(16, 8) });
    const b = task({ status: 'done', updatedAt: at(16, 9) });
    const o = task();
    expect(byDate([a, o, b], ctx).flatMap((s) => s.tasks)).toEqual([o]);
    expect(doneTasks([a, o, b])).toEqual([b, a]);
  });
});

describe('To do: By place', () => {
  it('groups by place, the higher score first, late then due then undated inside', () => {
    const a1 = task({ title: 'a undated', parentId: 'a', sort: 3 });
    const a2 = task({ title: 'a friday', parentId: 'a', dueAt: at(18, 17) });
    const a3 = task({ title: 'a late', parentId: 'a', dueAt: at(14, 17) });
    const c1 = task({ title: 'c one', parentId: 'c' });
    const g = byPlace([a1, c1, a2, a3], ctx, (id) => (id === 'c' ? 9 : 2));
    expect(g.map((x) => x.placeId)).toEqual(['c', 'a']);
    expect(g[1]!.tasks.map((t) => t.title)).toEqual(['a late', 'a friday', 'a undated']);
  });
});

describe('To do: what it shows and the badge', () => {
  it('shows live tasks in a place on the map, open or done within a day', () => {
    const ok = task();
    const note = task({ kind: 'note' });
    const gone = task({ deletedAt: at(15) });
    const lost = task({ parentId: 'zzz' });
    const oldDone = task({ status: 'done', updatedAt: at(15, 9) });
    const newDone = task({ status: 'done', updatedAt: at(15, 11) });
    const archived = task({ status: 'archived' });
    expect(todoTasks([ok, note, gone, lost, oldDone, newDone, archived], (id) => id in names, now)).toEqual([ok, newDone]);
  });

  it('counts the open tasks that are late or due today', () => {
    const list = [task({ dueAt: at(16, 9) }), task({ dueAt: at(16, 20) }), task({ dueAt: at(17, 9) }), task(), task({ dueAt: at(16, 20), status: 'done' })];
    expect(badgeCount(list, now)).toBe(2);
    expect(badgeCount([], now)).toBe(0);
  });
});
