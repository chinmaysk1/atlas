import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MIN } from '../src/due';
import { fresh, id, sql, type Harness } from './helpers';

let h: Harness;
beforeEach(async () => {
  h = await fresh();
  await sql`UPDATE settings SET time_zone = 'America/Los_Angeles', all_day_reminder_time = '09:00', default_reminders = '{0,1440}', email_backup = true`;
});
afterAll(async () => {
  await sql.end();
});

const spotter = id('spotter');
const inHours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();
const task = (extra: Record<string, unknown> = {}) => h.svc.nodes.create({ kind: 'task', title: 'Hand in lab', parentId: spotter, ...extra });
const ledger = async (nodeId: string) => {
  const rows = await sql`SELECT offset_min, state, due_at FROM reminder_sends WHERE node_id = ${nodeId} ORDER BY offset_min, created_at`;
  return rows.map((r) => `${r.offset_min}:${r.state}`);
};

describe('due date, All-day and reminders on a task', () => {
  it('a new due date gets the default reminders (at the time + 1 day before)', async () => {
    const r = await task({ dueAt: inHours(72) });
    expect(r.node.reminders).toEqual([0, DAY_MIN]);
    expect(r.node.dueAllDay).toBe(false);
    expect((await h.svc.nodes.get(r.node.id)).node.reminders).toEqual([0, DAY_MIN]);
  });

  it('a task without a due date has no reminders and no All-day flag', async () => {
    const r = await task();
    expect(r.node).toMatchObject({ dueAt: null, dueAllDay: false, reminders: [] });
  });

  it('setting a due date later (update) applies the defaults, once', async () => {
    const t = (await task()).node;
    const set = await h.svc.nodes.update(t.id, { dueAt: inHours(100) });
    expect(set.node.reminders).toEqual([0, DAY_MIN]);
    // the user picks None: it stays none when the date moves
    await h.svc.nodes.update(t.id, { reminders: [] });
    const moved = await h.svc.nodes.update(t.id, { dueAt: inHours(120) });
    expect(moved.node.reminders).toEqual([]);
  });

  it('follows the default reminders in settings', async () => {
    await h.svc.settings.put({ defaultReminders: [60] });
    expect((await task({ dueAt: inHours(72) })).node.reminders).toEqual([60]);
    await h.svc.settings.put({ defaultReminders: [] });
    expect((await task({ dueAt: inHours(72) })).node.reminders).toEqual([]);
  });

  it('keeps the reminders you give, ascending and without duplicates; [] means none', async () => {
    expect((await task({ dueAt: inHours(72), reminders: [1440, 60, 60] })).node.reminders).toEqual([60, 1440]);
    expect((await task({ dueAt: inHours(72), reminders: [] })).node.reminders).toEqual([]);
  });

  it('refuses a third reminder, a time further than 365 days and reminders without a due date', async () => {
    await expect(task({ dueAt: inHours(72), reminders: [0, 60, 120] })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/At most 2/) });
    await expect(task({ dueAt: inHours(72), reminders: [525_601] })).rejects.toMatchObject({ status: 400 });
    await expect(task({ reminders: [60] })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/need a due date/) });
    await expect(h.svc.nodes.update((await task()).node.id, { reminders: [60] })).rejects.toMatchObject({ status: 400 });
  });

  it('an all-day due takes whole days only and rounds the stored ones down when All-day is turned on', async () => {
    await expect(task({ dueAt: inHours(72), dueAllDay: true, reminders: [60] })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/whole days/) });
    const ok = await task({ dueAt: inHours(72), dueAllDay: true, reminders: [0, 7 * DAY_MIN] });
    expect(ok.node).toMatchObject({ dueAllDay: true, reminders: [0, 7 * DAY_MIN] });
    const t = (await task({ dueAt: inHours(72), reminders: [60, 1500] })).node;
    const flipped = await h.svc.nodes.update(t.id, { dueAllDay: true });
    expect(flipped.node.reminders).toEqual([0, DAY_MIN]);
    const back = await h.svc.nodes.update(t.id, { dueAllDay: false });
    expect(back.node).toMatchObject({ dueAllDay: false, reminders: [0, DAY_MIN] });
  });

  it('removing the due date removes the reminders and the All-day flag; undo brings them back', async () => {
    const t = (await task({ dueAt: inHours(72), dueAllDay: true })).node;
    const cleared = await h.svc.nodes.update(t.id, { dueAt: null });
    expect(cleared.node).toMatchObject({ dueAt: null, dueAllDay: false, reminders: [] });
    await h.svc.activity.undo(cleared.activityId!);
    expect((await h.svc.nodes.get(t.id)).node).toMatchObject({ dueAllDay: true, reminders: [0, DAY_MIN] });
  });

  it('only tasks have reminders', async () => {
    const note = await h.svc.nodes.create({ kind: 'note', title: 'Idea', parentId: spotter, dueAt: inHours(72) });
    expect(note.node.reminders).toEqual([]);
    await expect(h.svc.nodes.update(note.node.id, { reminders: [0] })).rejects.toMatchObject({ code: 'not_a_task' });
  });

  it('a revision restores the due date, All-day flag and reminders', async () => {
    const t = (await task({ dueAt: inHours(72), reminders: [60] })).node;
    await h.svc.nodes.update(t.id, { reminders: [0, 120], dueAllDay: false });
    const v1 = (await h.svc.nodes.revisions(t.id)).find((r) => r.snapshot.reminders?.join() === '60')!;
    const r = await h.svc.nodes.revert(t.id, v1.id);
    expect(r.node.reminders).toEqual([60]);
  });

  it('shows up in node events and MCP-facing context', async () => {
    const t = (await task({ dueAt: inHours(72) })).node;
    const ev = h.events.find((e) => e.type === 'node' && e.node.id === t.id);
    expect(ev && 'node' in ev && ev.node.reminders).toEqual([0, DAY_MIN]);
    const tasks = await h.svc.context.tasks({ status: 'open', limit: 50 });
    expect(tasks.find((x) => x.id === t.id)).toMatchObject({ reminders: [0, DAY_MIN], dueAllDay: false });
  });

  it('the To do list keeps tasks marked done for a day, then drops them', async () => {
    const open = (await task({ dueAt: inHours(30) })).node;
    const done = (await task({ title: 'Done today' })).node;
    await h.svc.nodes.update(done.id, { status: 'done' });
    const now = new Date();
    const ids = async (at: Date) => (await h.svc.context.todo(at)).tasks.map((t) => t.id);
    expect(await ids(now)).toEqual(expect.arrayContaining([open.id, done.id]));
    expect((await ids(now)).indexOf(open.id)).toBeLessThan((await ids(now)).indexOf(done.id)); // open ones first
    const tomorrow = new Date(now.getTime() + 25 * 3600_000);
    expect(await ids(tomorrow)).toContain(open.id);
    expect(await ids(tomorrow)).not.toContain(done.id);
  });

  it('an approved Canvas-style suggestion arms the defaults too', async () => {
    const s = await h.svc.suggestions.propose({ op: { op: 'create_node', node: { kind: 'task', title: 'Quiz 5', parentId: spotter, dueAt: inHours(200) } }, reason: 'On Canvas', sourceRef: 'canvas:assignment:1' }, 'runner');
    const approved = await h.svc.suggestions.approve(s.id);
    const created = (await h.svc.nodes.list({ kinds: ['task'], limit: 200 })).nodes.find((n) => n.title === 'Quiz 5')!;
    expect(approved.suggestion.state).toBe('approved');
    expect(created.reminders).toEqual([0, DAY_MIN]);
  });
});

describe('a due date with no time of day is all-day, however it is written', () => {
  const NOON = '2027-03-19T19:00:00.000Z'; // noon in Los Angeles (PDT)

  it('create: just a day becomes an all-day due at noon of that day, with the default reminders', async () => {
    expect((await task({ dueAt: '2027-03-19' })).node).toMatchObject({ dueAt: NOON, dueAllDay: true, reminders: [0, DAY_MIN] });
    // in the settings' time zone; and a day can't be given as timed
    await h.svc.settings.put({ timeZone: 'America/New_York' });
    expect((await task({ dueAt: '2027-03-19', dueAllDay: false })).node).toMatchObject({ dueAt: '2027-03-19T16:00:00.000Z', dueAllDay: true });
  });

  it('update: a timed due moved to just a day drops its time, and its reminders become whole days', async () => {
    const t = (await task({ dueAt: '2027-03-18T01:00:00.000Z', reminders: [60, 2880] })).node;
    expect(t.dueAllDay).toBe(false);
    expect((await h.svc.nodes.update(t.id, { dueAt: '2027-03-19' })).node).toMatchObject({ dueAt: NOON, dueAllDay: true, reminders: [0, 2880] });
  });

  it('an approved suggestion and a bulk operation too; a day that does not exist is refused', async () => {
    const s = await h.svc.suggestions.propose({ op: { op: 'create_node', node: { kind: 'task', title: 'Renew parking permit', parentId: spotter, dueAt: '2027-03-19' } }, reason: 'From a chat', sourceRef: 'chat:1' }, 'runner');
    await h.svc.suggestions.approve(s.id);
    const made = (await h.svc.nodes.list({ kinds: ['task'], limit: 200 })).nodes.find((n) => n.title === 'Renew parking permit')!;
    expect(made).toMatchObject({ dueAt: NOON, dueAllDay: true });
    await expect(task({ dueAt: '2027-02-30' })).rejects.toMatchObject({ status: 400 });
  });

  it('a time given with the date stays timed, even at noon', async () => {
    expect((await task({ dueAt: NOON })).node).toMatchObject({ dueAt: NOON, dueAllDay: false });
  });

  it('restoring a version or undoing a step from before the All-day flag brings an old noon date back as all-day', async () => {
    const t = (await task({ dueAt: NOON })).node;
    await h.svc.nodes.update(t.id, { dueAt: '2027-03-18T01:00:00.000Z' });
    const cleared = await h.svc.nodes.update(t.id, { dueAt: null });
    // what an older Atlas stored: no such fields
    await sql`UPDATE revisions SET snapshot_json = snapshot_json - 'dueAllDay' - 'reminders' WHERE node_id = ${t.id}`;
    await sql`UPDATE activity SET undo_json = jsonb_set(undo_json, '{steps,0,row}', (undo_json #> '{steps,0,row}') - 'dueAllDay' - 'reminders') WHERE id = ${cleared.activityId!}`;
    await h.svc.activity.undo(cleared.activityId!);
    expect((await h.svc.nodes.get(t.id)).node).toMatchObject({ dueAt: '2027-03-18T01:00:00.000Z', dueAllDay: false });
    const first = (await h.svc.nodes.revisions(t.id)).at(-1)!;
    expect((await h.svc.nodes.revert(t.id, first.id)).node).toMatchObject({ dueAt: NOON, dueAllDay: true });
  });

  it('undoing such a step keeps whole days only: an alert 1 hour before becomes one on the day', async () => {
    const t = (await task({ dueAt: NOON })).node;
    const moved = await h.svc.nodes.update(t.id, { dueAt: '2027-03-18T01:00:00.000Z', reminders: [60, 2880] });
    await sql`UPDATE activity SET undo_json = jsonb_set(undo_json, '{steps,0,row}', (undo_json #> '{steps,0,row}') - 'dueAllDay' - 'reminders') WHERE id = ${moved.activityId!}`;
    await h.svc.activity.undo(moved.activityId!);
    expect((await h.svc.nodes.get(t.id)).node).toMatchObject({ dueAt: NOON, dueAllDay: true, reminders: [0, 2880] });
  });
});

describe('reminders whose time has passed are skipped when set', () => {
  it('a due date 30 minutes away skips "1 day before" and keeps "at the time"', async () => {
    const t = (await task({ dueAt: new Date(Date.now() + 30 * 60_000).toISOString() })).node;
    expect(await ledger(t.id)).toEqual(['1440:skipped']);
  });

  it('a due date in the past skips everything', async () => {
    const t = (await task({ dueAt: inHours(-3) })).node;
    expect(await ledger(t.id)).toEqual(['0:skipped', '1440:skipped']);
  });

  it('a due date far away skips nothing', async () => {
    expect(await ledger((await task({ dueAt: inHours(24 * 10) })).node.id)).toEqual([]);
  });

  it('adding a reminder whose time has passed skips it', async () => {
    const t = (await task({ dueAt: inHours(2), reminders: [] })).node;
    await h.svc.nodes.update(t.id, { reminders: [60, 180] });
    expect(await ledger(t.id)).toEqual(['180:skipped']);
  });

  it('changing the due date makes new keys: its reminders arm again, and changing back keeps the old rows', async () => {
    const dueA = inHours(1);
    const t = (await task({ dueAt: dueA, reminders: [180] })).node; // 3 h before is already past
    expect(await ledger(t.id)).toEqual(['180:skipped']);
    await h.svc.nodes.update(t.id, { dueAt: inHours(10) }); // 3 h before is in the future
    expect(await ledger(t.id)).toEqual(['180:skipped']);
    await h.svc.nodes.update(t.id, { dueAt: dueA });
    expect(await ledger(t.id)).toEqual(['180:skipped']); // the old key already exists: nothing new
    await sql`UPDATE reminder_sends SET state = 'sent' WHERE node_id = ${t.id}`;
    await h.svc.nodes.update(t.id, { dueAt: inHours(10) });
    await h.svc.nodes.update(t.id, { dueAt: dueA });
    expect(await ledger(t.id)).toEqual(['180:sent']); // what already went out is not marked or sent again
  });

  it('reopening a done task does not fire what passed meanwhile', async () => {
    const t = (await task({ dueAt: inHours(24 * 5), reminders: [0] })).node;
    await h.svc.nodes.update(t.id, { status: 'done' });
    await sql`UPDATE nodes SET due_at = now() - interval '2 hours' WHERE id = ${t.id}`; // time passes while it is done
    await h.svc.nodes.update(t.id, { status: 'open' });
    expect(await ledger(t.id)).toEqual(['0:skipped']);
  });

  it('restoring a deleted task does not fire what passed meanwhile', async () => {
    const t = (await task({ dueAt: inHours(24 * 5), reminders: [0] })).node;
    await h.svc.nodes.delete(t.id);
    await sql`UPDATE nodes SET due_at = now() - interval '1 hour' WHERE id = ${t.id}`;
    await h.svc.nodes.restore(t.id);
    expect(await ledger(t.id)).toEqual(['0:skipped']);
  });

  it('a done task or a note leaves no skipped rows', async () => {
    const t = (await task({ dueAt: inHours(-5), status: 'done' })).node;
    expect(await ledger(t.id)).toEqual([]);
  });
});

describe('reminder settings', () => {
  it('stores the time zone, all-day time, defaults and email switch', async () => {
    const s = await h.svc.settings.put({ timeZone: 'Asia/Tokyo', allDayReminderTime: '08:30', defaultReminders: [1440, 0], emailBackup: false });
    expect(s).toMatchObject({ timeZone: 'Asia/Tokyo', allDayReminderTime: '08:30', defaultReminders: [0, 1440], emailBackup: false });
    expect(await h.svc.settings.get()).toMatchObject({ timeZone: 'Asia/Tokyo', emailBackup: false });
  });

  it('refuses an unknown time zone, a bad time and three defaults', async () => {
    await expect(h.svc.settings.put({ timeZone: 'Mars/Olympus' })).rejects.toMatchObject({ status: 400 });
    await expect(h.svc.settings.put({ allDayReminderTime: '25:00' })).rejects.toMatchObject({ status: 400 });
    await expect(h.svc.settings.put({ defaultReminders: [0, 60, 1440] })).rejects.toMatchObject({ status: 400 });
  });
});

describe('migration 0008 backfill', () => {
  it('marks dates saved as local noon (the old date-only field) all-day, and leaves Canvas times alone', async () => {
    const t = async (title: string, due: string) => (await task({ title, dueAt: due })).node.id;
    const winterNoon = await t('winter noon', '2026-12-18T20:00:00.000Z'); // 12:00 PST
    const summerNoon = await t('summer noon', '2026-07-18T19:00:00.000Z'); // 12:00 PDT
    const canvas = await t('canvas 13:50', '2026-12-18T21:50:00.000Z');
    const late = await t('canvas 23:59', '2026-12-19T07:59:00.000Z');
    await sql`UPDATE nodes SET due_all_day = false WHERE id IN ${sql([winterNoon, summerNoon, canvas, late])}`;
    const migration = readFileSync(new URL('../src/db/migrations/0008_reminders.sql', import.meta.url), 'utf8');
    const backfill = /UPDATE nodes SET due_all_day = true[^;]*;/.exec(migration)![0];
    await sql.unsafe(backfill);
    const rows = await sql`SELECT id, due_all_day FROM nodes WHERE id IN ${sql([winterNoon, summerNoon, canvas, late])}`;
    const flag = (id: string) => rows.find((r) => r.id === id)!.due_all_day;
    expect([flag(winterNoon), flag(summerNoon), flag(canvas), flag(late)]).toEqual([true, true, false, false]);
  });
});
