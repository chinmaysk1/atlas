import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createServices, migrate, seedDatabase, seedId, type Services } from '@atlas/core';
import { addDays, localDay, zonedTimeToUtc } from '@atlas/core/due';
import { createDb } from '../src/db';
import { CATCH_UP_MS, LEASE_MS, MAX_ATTEMPTS, createReminderScheduler, type ReminderScheduler } from '../src/reminders/scheduler';
import { dueText } from '../src/reminders/format';
import type { EmailMessage, EmailSender, PushOutcome, PushPayload, PushSender, PushSub } from '../src/reminders/types';

const url = process.env.TEST_DATABASE_URL!;
const { sql, db } = createDb(url);
const spotter = seedId('spotter');
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

afterAll(async () => {
  await sql.end();
});

/** A push service we control: what each endpoint answers, and every send it saw. */
class FakePush implements PushSender {
  publicKey = 'fake-public-key';
  sent: { sub: PushSub; payload: PushPayload; topic?: string }[] = [];
  /** endpoint -> answers in order (the last one repeats); default ok */
  script = new Map<string, PushOutcome[]>();
  async send(sub: PushSub, payload: PushPayload, opts?: { topic?: string }): Promise<PushOutcome> {
    this.sent.push({ sub, payload, topic: opts?.topic });
    const list = this.script.get(sub.endpoint);
    if (!list?.length) return { kind: 'ok' };
    return list.length > 1 ? list.shift()! : list[0]!;
  }
  get payloads() {
    return this.sent.map((s) => s.payload);
  }
}

class FakeEmail implements EmailSender {
  to = 'me@example.test';
  sent: EmailMessage[] = [];
  failWith: string | null = null;
  async send(m: EmailMessage) {
    if (this.failWith) throw new Error(this.failWith);
    this.sent.push(m);
  }
}

let svc: Services;
let clock: Date;
let push: FakePush;
let email: FakeEmail;
let sched: ReminderScheduler;

const makeScheduler = (over: Partial<Parameters<typeof createReminderScheduler>[0]> = {}) =>
  createReminderScheduler({ db, svc, push, email, origin: 'https://atlas.example.test', now: () => clock, ...over });

async function subscribe(endpoint = 'https://push.example.test/a') {
  const [r] = await sql`INSERT INTO push_subscriptions (endpoint, p256dh, auth, label) VALUES (${endpoint}, 'p', 'a', 'iPhone') RETURNING id`;
  return r!.id as string;
}
const subCount = async () => Number((await sql`SELECT count(*)::int AS n FROM push_subscriptions`)[0]!.n);
const ledger = async (nodeId?: string) =>
  (await (nodeId ? sql`SELECT * FROM reminder_sends WHERE node_id = ${nodeId} ORDER BY offset_min` : sql`SELECT * FROM reminder_sends ORDER BY offset_min`)).map((r) => ({ offset: r.offset_min as number, state: r.state as string, attempts: r.attempts as number, error: r.error as string | null, channels: r.channels as Record<string, unknown> }));
const states = async (nodeId?: string) => (await ledger(nodeId)).map((r) => `${r.offset}:${r.state}`);

/** A task due `due` (a Date far enough ahead of now that nothing is "passed" when it is made). */
const taskDue = async (due: Date, extra: Record<string, unknown> = {}) => (await svc.nodes.create({ kind: 'task', title: 'Hand in lab', parentId: spotter, dueAt: due.toISOString(), ...extra })).node;
const DUE = new Date(Date.now() + 10 * DAY);

beforeEach(async () => {
  await migrate(sql);
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs, import_excerpts, push_subscriptions RESTART IDENTITY CASCADE`;
  await seedDatabase(db, { fixtures: true, again: true });
  await sql`UPDATE settings SET time_zone = 'America/Los_Angeles', all_day_reminder_time = '09:00', default_reminders = '{0,1440}', email_backup = true`;
  svc = createServices(db);
  clock = new Date(DUE.getTime() - 5 * DAY);
  push = new FakePush();
  email = new FakeEmail();
  sched = makeScheduler();
});

describe('reminder scheduler: sends once', () => {
  it('sends nothing before the time, then each reminder at its time, and never again', async () => {
    const t = await taskDue(DUE, { reminders: [0, 1440] });
    await subscribe();
    expect(await sched.tick()).toMatchObject({ sent: 0 });
    clock = new Date(DUE.getTime() - DAY - MIN);
    expect((await sched.tick()).sent).toBe(0);
    clock = new Date(DUE.getTime() - DAY);
    expect((await sched.tick()).sent).toBe(1); // 1 day before
    expect((await sched.tick()).sent).toBe(0);
    clock = new Date(DUE.getTime() - MIN);
    expect((await sched.tick()).sent).toBe(0);
    clock = DUE;
    expect((await sched.tick()).sent).toBe(1); // at the time
    clock = new Date(DUE.getTime() + 30 * MIN);
    expect((await sched.tick()).sent).toBe(0);
    expect(push.sent).toHaveLength(2);
    expect(await states(t.id)).toEqual(['0:sent', '1440:sent']);
    expect(email.sent).toHaveLength(0);
  });

  it('sends once across a restart (a new scheduler on the same database)', async () => {
    await taskDue(DUE, { reminders: [0] });
    await subscribe();
    clock = DUE;
    expect((await sched.tick()).sent).toBe(1);
    const restarted = makeScheduler();
    expect((await restarted.tick()).sent).toBe(0);
    clock = new Date(DUE.getTime() + 2 * MIN);
    expect((await restarted.tick()).sent).toBe(0);
    expect(push.sent).toHaveLength(1);
  });

  it('sends once with two schedulers racing (the advisory lock)', async () => {
    await taskDue(DUE, { reminders: [0] });
    await subscribe();
    clock = DUE;
    const results = await Promise.all([sched.tick(), makeScheduler().tick(), makeScheduler().tick()]);
    expect(push.sent).toHaveLength(1);
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(results.filter((r) => r.locked).length).toBeGreaterThan(0);
  });

  it('sends once with two schedulers racing even without the lock (the ledger alone)', async () => {
    await taskDue(DUE, { reminders: [0, 60] });
    await subscribe();
    clock = DUE;
    const open = [makeScheduler({ useLock: false }), makeScheduler({ useLock: false }), makeScheduler({ useLock: false })];
    await Promise.all(open.map((s) => s.tick()));
    expect(push.sent).toHaveLength(2); // the 1-hour and the at-time reminder, once each
    expect((await states()).sort()).toEqual(['0:sent', '60:sent']);
  });

  it('writes the notification the app expects: title, due text with the place, tag, deep link', async () => {
    const t = await taskDue(DUE, { reminders: [0] });
    await subscribe();
    clock = DUE;
    await sched.tick();
    const p = push.payloads[0]!;
    expect(p).toMatchObject({ title: 'Hand in lab', tag: t.id, url: `/?item=${t.id}`, nodeId: t.id });
    expect(p.body).toMatch(/^Due .+ · Spotter$/);
    expect(push.sent[0]!.topic).toBe(t.id.replace(/-/g, ''));
    expect(push.sent[0]!.topic!.length).toBeLessThanOrEqual(32);
  });

  it('an all-day due fires at the all-day time on the day, and N days before', async () => {
    // ten days from now (a fixed date would one day be in the past), saved as local noon; reminders: 1 day before and
    // on the day, at 9:00 AM
    const LA = 'America/Los_Angeles', day = localDay(Date.now() + 10 * DAY, LA);
    const at = (days: number, h: number, m = 0) => {
      const d = addDays(day, days);
      return zonedTimeToUtc(d.y, d.m, d.d, h, m, LA);
    };
    const t = await taskDue(at(0, 12), { dueAllDay: true, reminders: [0, 1440] });
    await subscribe();
    clock = at(-1, 8, 59);
    expect((await sched.tick()).sent).toBe(0);
    clock = at(-1, 9);
    expect((await sched.tick()).sent).toBe(1);
    expect(push.payloads[0]!.body).toMatch(/^Due tomorrow/);
    clock = at(0, 8, 59);
    expect((await sched.tick()).sent).toBe(0);
    clock = at(0, 9);
    expect((await sched.tick()).sent).toBe(1);
    expect(push.payloads[1]!.body).toMatch(/^Due today/);
    expect(await states(t.id)).toEqual(['0:sent', '1440:sent']);
  });

  it('wording of the due text', () => {
    const now = new Date('2026-12-16T20:00:00Z');
    expect(dueText(new Date('2026-12-17T01:00:00Z'), false, 'America/Los_Angeles', now)).toBe('Due today 5:00 PM');
    expect(dueText(new Date('2026-12-17T20:00:00Z'), false, 'America/Los_Angeles', now)).toBe('Due tomorrow 12:00 PM');
    expect(dueText(new Date('2026-12-19T01:00:00Z'), false, 'America/Los_Angeles', now)).toBe('Due Fri, Dec 18 at 5:00 PM');
    expect(dueText(new Date('2026-12-16T20:00:00Z'), true, 'America/Los_Angeles', now)).toBe('Due today');
    expect(dueText(new Date('2026-12-20T20:00:00Z'), true, 'America/Los_Angeles', now)).toBe('Due Sun, Dec 20');
  });
});

describe('reminder scheduler: when not to send', () => {
  it('records a reminder more than 6 hours late as skipped, and sends one just inside 6 hours', async () => {
    const t = await taskDue(DUE, { reminders: [0, 1440] });
    await subscribe();
    // the server was down and comes back 6 h 1 min after the "1 day before" reminder was due
    clock = new Date(DUE.getTime() - DAY + CATCH_UP_MS + MIN);
    const r = await sched.tick();
    expect(r.skipped).toBe(1);
    expect(r.sent).toBe(0);
    expect(push.sent).toHaveLength(0);
    clock = new Date(DUE.getTime() + 5 * HOUR + 59 * MIN); // 5 h 59 min after the due time
    expect(await sched.tick()).toMatchObject({ sent: 1, skipped: 0 });
    expect(await states(t.id)).toEqual(['0:sent', '1440:skipped']);
  });

  it('never sends for a task that is done, archived or deleted', async () => {
    const done = await taskDue(DUE, { reminders: [0], title: 'done one' });
    const archived = await taskDue(DUE, { reminders: [0], title: 'archived one' });
    const deleted = await taskDue(DUE, { reminders: [0], title: 'deleted one' });
    await subscribe();
    await svc.nodes.update(done.id, { status: 'done' });
    await svc.nodes.update(archived.id, { status: 'archived' });
    await svc.nodes.delete(deleted.id);
    clock = DUE;
    expect((await sched.tick()).sent).toBe(0);
    expect(push.sent).toHaveLength(0);
    expect(await ledger()).toEqual([]);
  });

  it('a task completed before its reminder never sends it, even long after', async () => {
    const t = await taskDue(DUE, { reminders: [0] });
    await subscribe();
    await svc.nodes.update(t.id, { status: 'done' });
    clock = new Date(DUE.getTime() + HOUR);
    expect((await sched.tick()).sent).toBe(0);
    expect(await ledger(t.id)).toEqual([]);
  });

  it('a task with no reminders, or reminders on a task with no due date, sends nothing', async () => {
    await taskDue(DUE, { reminders: [] });
    await svc.nodes.create({ kind: 'task', title: 'No date', parentId: spotter });
    await subscribe();
    clock = new Date(DUE.getTime() + HOUR);
    expect((await sched.tick()).sent).toBe(0);
  });

  it('a reminder whose time had passed when it was set is skipped and never sent', async () => {
    const soon = new Date(Date.now() + 30 * MIN);
    const t = await taskDue(soon); // defaults: at the time + 1 day before (already passed)
    await subscribe();
    expect(await states(t.id)).toEqual(['1440:skipped']);
    clock = new Date(Date.now() + HOUR / 2 - 1000);
    expect((await sched.tick()).sent).toBe(0);
    clock = new Date(soon.getTime() + MIN);
    expect((await sched.tick()).sent).toBe(1); // the at-time one
    expect(push.sent).toHaveLength(1);
  });

  it('changing the due date re-arms its reminders; changing it back does not send again', async () => {
    const t = await taskDue(DUE, { reminders: [0] });
    await subscribe();
    clock = DUE;
    expect((await sched.tick()).sent).toBe(1);
    const later = new Date(DUE.getTime() + 2 * DAY);
    await svc.nodes.update(t.id, { dueAt: later.toISOString() });
    clock = later;
    expect((await sched.tick()).sent).toBe(1); // new due, new key
    expect(push.sent).toHaveLength(2);
    await svc.nodes.update(t.id, { dueAt: DUE.toISOString() }); // back to the first due
    clock = new Date(later.getTime() + HOUR);
    expect((await sched.tick()).sent).toBe(0); // that one was already sent
    expect(push.sent).toHaveLength(2);
    expect((await states(t.id)).sort()).toEqual(['0:sent', '0:sent']);
  });

  it('removing the due date or the reminders stops them', async () => {
    const a = await taskDue(DUE, { reminders: [0], title: 'a' });
    const b = await taskDue(DUE, { reminders: [0], title: 'b' });
    await subscribe();
    await svc.nodes.update(a.id, { dueAt: null });
    await svc.nodes.update(b.id, { reminders: [] });
    clock = DUE;
    expect((await sched.tick()).sent).toBe(0);
  });
});

describe('reminder scheduler: delivery', () => {
  it('a 404 or 410 from the push service deletes that subscription; the other device still gets it', async () => {
    await subscribe('https://push.example.test/gone');
    await subscribe('https://push.example.test/live');
    push.script.set('https://push.example.test/gone', [{ kind: 'gone' }]);
    const t = await taskDue(DUE, { reminders: [0] });
    clock = DUE;
    expect((await sched.tick()).sent).toBe(1);
    expect(await subCount()).toBe(1);
    expect((await sql`SELECT endpoint FROM push_subscriptions`)[0]!.endpoint).toBe('https://push.example.test/live');
    expect((await ledger(t.id))[0]!.channels).toMatchObject({ push: { ok: 1, gone: 1 } });
    expect(email.sent).toHaveLength(0);
  });

  it('email backup fires only when no device gets the push', async () => {
    // a live subscription: no email
    await subscribe();
    await taskDue(DUE, { reminders: [0], title: 'with push' });
    clock = DUE;
    await sched.tick();
    expect(push.sent).toHaveLength(1);
    expect(email.sent).toHaveLength(0);
  });

  it('with no subscription at all the reminder goes by email, once, with a link', async () => {
    const t = await taskDue(DUE, { reminders: [0] });
    clock = DUE;
    expect((await sched.tick()).sent).toBe(1);
    expect((await sched.tick()).sent).toBe(0);
    expect(push.sent).toHaveLength(0);
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]!.subject).toBe('Reminder: Hand in lab');
    expect(email.sent[0]!.text).toContain('Spotter');
    expect(email.sent[0]!.html).toContain(`https://atlas.example.test/?item=${t.id}`);
    expect((await ledger(t.id))[0]).toMatchObject({ state: 'sent', channels: { email: 'sent' } });
  });

  it('when every subscription is dead (410) the email goes out right away', async () => {
    await subscribe('https://push.example.test/gone');
    push.script.set('https://push.example.test/gone', [{ kind: 'gone' }]);
    await taskDue(DUE, { reminders: [0] });
    clock = DUE;
    await sched.tick();
    expect(email.sent).toHaveLength(1);
    expect(await subCount()).toBe(0);
  });

  it('a push that keeps failing retries at +1, +5 and +15 minutes, then falls back to email', async () => {
    await subscribe();
    push.script.set('https://push.example.test/a', [{ kind: 'retry', error: 'push service answered 503' }]);
    const t = await taskDue(DUE, { reminders: [0] });
    clock = DUE;
    expect(await sched.tick()).toMatchObject({ retrying: 1 });
    expect(push.sent).toHaveLength(1);
    clock = new Date(DUE.getTime() + 59_000);
    await sched.tick();
    expect(push.sent).toHaveLength(1); // not yet: +1 min
    clock = new Date(DUE.getTime() + 1 * MIN);
    expect(await sched.tick()).toMatchObject({ retrying: 1 });
    expect(push.sent).toHaveLength(2);
    clock = new Date(DUE.getTime() + 1 * MIN + 5 * MIN - 1000);
    await sched.tick();
    expect(push.sent).toHaveLength(2); // +5 min after the 2nd
    clock = new Date(DUE.getTime() + 6 * MIN);
    expect(await sched.tick()).toMatchObject({ retrying: 1 });
    expect(push.sent).toHaveLength(3);
    expect(email.sent).toHaveLength(0);
    clock = new Date(DUE.getTime() + 21 * MIN); // +15 min after the 3rd
    expect(await sched.tick()).toMatchObject({ sent: 1 });
    expect(push.sent).toHaveLength(4);
    expect(email.sent).toHaveLength(1); // only after the retries were used up
    expect((await ledger(t.id))[0]).toMatchObject({ state: 'sent', attempts: MAX_ATTEMPTS, channels: { email: 'sent', push: { failed: 1 } } });
    clock = new Date(DUE.getTime() + 2 * HOUR);
    await sched.tick();
    expect(push.sent).toHaveLength(4);
    expect(email.sent).toHaveLength(1);
  });

  it('a push that works on the retry sends no email', async () => {
    await subscribe();
    push.script.set('https://push.example.test/a', [{ kind: 'retry', error: 'network error: timeout' }, { kind: 'ok' }]);
    const t = await taskDue(DUE, { reminders: [0] });
    clock = DUE;
    await sched.tick();
    clock = new Date(DUE.getTime() + MIN);
    expect((await sched.tick()).sent).toBe(1);
    expect(email.sent).toHaveLength(0);
    expect((await ledger(t.id))[0]).toMatchObject({ state: 'sent', attempts: 2 });
  });

  it('a push the service refuses for good is not retried: email right away', async () => {
    await subscribe();
    push.script.set('https://push.example.test/a', [{ kind: 'fail', error: 'push service answered 403' }]);
    await taskDue(DUE, { reminders: [0] });
    clock = DUE;
    expect(await sched.tick()).toMatchObject({ sent: 1, retrying: 0 });
    expect(email.sent).toHaveLength(1);
  });

  it('with email backup off (or not set up) and no push the reminder is recorded as failed', async () => {
    const t = await taskDue(DUE, { reminders: [0] });
    await sql`UPDATE settings SET email_backup = false`;
    clock = DUE;
    expect(await sched.tick()).toMatchObject({ failed: 1, sent: 0 });
    expect((await ledger(t.id))[0]).toMatchObject({ state: 'failed', error: expect.stringMatching(/no device/) });
    expect(email.sent).toHaveLength(0);
    expect(sched.status().failed24h).toBe(1);
    // email not configured at all
    await sql`UPDATE settings SET email_backup = true`;
    const u = await taskDue(DUE, { reminders: [0], title: 'no smtp' });
    const noMail = makeScheduler({ email: null });
    expect(await noMail.tick()).toMatchObject({ failed: 1 });
    expect((await ledger(u.id))[0]!.state).toBe('failed');
  });

  it('a failing mail server is retried on the same schedule, then gives up', async () => {
    email.failWith = 'connect ETIMEDOUT';
    const t = await taskDue(DUE, { reminders: [0] });
    clock = DUE;
    expect(await sched.tick()).toMatchObject({ retrying: 1 });
    for (const wait of [1, 5, 15]) {
      clock = new Date(clock.getTime() + wait * MIN);
      await sched.tick();
    }
    expect((await ledger(t.id))[0]).toMatchObject({ state: 'failed', attempts: MAX_ATTEMPTS, error: expect.stringMatching(/ETIMEDOUT/) });
  });

  it('picks up a send a crashed process left half-done, once, after its lease', async () => {
    await subscribe();
    const t = await taskDue(DUE, { reminders: [0] });
    await sql`INSERT INTO reminder_sends (node_id, offset_min, due_at, fire_at, state, attempts, next_attempt_at) VALUES (${t.id}, 0, ${DUE.toISOString()}, ${DUE.toISOString()}, 'sending', 1, ${new Date(DUE.getTime() + LEASE_MS).toISOString()})`;
    clock = new Date(DUE.getTime() + LEASE_MS - 1000);
    await sched.tick();
    expect(push.sent).toHaveLength(0); // the other process may still be sending
    clock = new Date(DUE.getTime() + LEASE_MS);
    expect((await sched.tick()).sent).toBe(1);
    expect((await sched.tick()).sent).toBe(0);
    expect(push.sent).toHaveLength(1);
  });

  it('a retry of a task that changed in the meantime is dropped', async () => {
    await subscribe();
    push.script.set('https://push.example.test/a', [{ kind: 'retry', error: 'push service answered 503' }]);
    const t = await taskDue(DUE, { reminders: [0] });
    clock = DUE;
    await sched.tick();
    await svc.nodes.update(t.id, { status: 'done' });
    clock = new Date(DUE.getTime() + MIN);
    expect(await sched.tick()).toMatchObject({ skipped: 1 });
    expect(push.sent).toHaveLength(1);
  });

  it('keeps the ledger for 90 days', async () => {
    const t = await taskDue(DUE, { reminders: [0] });
    await subscribe();
    clock = DUE;
    await sched.tick();
    expect(await ledger(t.id)).toHaveLength(1);
    clock = new Date(DUE.getTime() + 89 * DAY);
    await makeScheduler().tick();
    expect(await ledger(t.id)).toHaveLength(1);
    clock = new Date(DUE.getTime() + 91 * DAY);
    await makeScheduler().tick();
    expect(await ledger(t.id)).toHaveLength(0);
  });

  it('reports when it last ticked and what is coming', async () => {
    await taskDue(DUE, { reminders: [0] });
    clock = new Date(DUE.getTime() - 2 * HOUR);
    expect(sched.status().lastTickAt).toBeNull();
    await sched.tick();
    expect(sched.status()).toEqual({ lastTickAt: clock.toISOString(), due24h: 1, failed24h: 0 });
  });
});
