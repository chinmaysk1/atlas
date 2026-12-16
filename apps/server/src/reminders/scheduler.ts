// The reminder scheduler. Runs inside the server process (not the agent runner: reminders need no LLM and must
// not wait behind a long job). Every tick it finds the reminders of open tasks whose time has come and sends
// each exactly once.
//
// What makes "once" true:
// - Postgres holds all the state. `reminder_sends` is UNIQUE(node_id, offset_min, due_at): a reminder is sent only
//   by whoever inserted its row, so a restart, a second server container during a deploy, or two ticks racing
//   can never send it twice.
// - One tick runs at a time across containers (a transaction-level advisory lock that ends with the tick,
//   or with the connection if the process dies).
// - A reminder that is more than 6 h late (the server was down) is recorded `skipped`, not sent, so nothing
//   stale arrives in a burst. Writes that set a due time already in the past record `skipped` too
//   (packages/core/src/services/reminders.ts).
//
// Delivery: web push to every subscribed device; email only when push cannot reach any device (no live
// subscription, or every send failed after the retries at +1, +5 and +15 minutes).
import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { fireAt, nodes, pushSubscriptions, reminderSends, type Services, type Settings } from '@atlas/core';
import type { Db } from '../db';
import { reminderEmail } from './email';
import { dueText } from './format';
import type { EmailSender, PushPayload, PushSender } from './types';

export const REMINDER_LOCK_ID = 7_266_020;
/** More than this late = recorded as skipped, not sent. */
export const CATCH_UP_MS = 6 * 3600_000;
/** After this long a half-done send (a crash) is picked up again. */
export const LEASE_MS = 2 * 60_000;
/** Minutes to wait after the 1st, 2nd and 3rd failed attempt; a 4th failure gives up. */
export const RETRY_MIN = [1, 5, 15] as const;
export const MAX_ATTEMPTS = RETRY_MIN.length + 1;
const KEEP_MS = 90 * 24 * 3600_000;
const LOOKBACK_MS = 30 * 24 * 3600_000;
const LOOKAHEAD_MS = 367 * 24 * 3600_000;

export interface ReminderHealth {
  lastTickAt: string | null;
  /** Reminders that will fire in the next 24 h. */
  due24h: number;
  /** Reminders that failed (no channel worked) in the last 24 h. */
  failed24h: number;
}

export interface TickResult {
  /** Another scheduler held the lock; nothing was done. */
  locked: boolean;
  /** Reminders delivered (push or email) by this tick. */
  sent: number;
  /** Reminders recorded as skipped (too late). */
  skipped: number;
  /** Reminders put back for a later retry. */
  retrying: number;
  /** Reminders that gave up. */
  failed: number;
}

export interface SchedulerDeps {
  db: Db;
  svc: Services;
  push: PushSender;
  email: EmailSender | null;
  /** The site address for links in emails. */
  origin?: string | null;
  now?: () => Date;
  log?: (message: string, err?: unknown) => void;
  /** Default on. Tests turn it off to prove the ledger alone stops duplicates. */
  useLock?: boolean;
  intervalMs?: number;
}

type LedgerRow = typeof reminderSends.$inferSelect;
type TaskRow = typeof nodes.$inferSelect;

type Channels = {
  push?: { ok: number; failed: number; gone: number };
  email?: 'sent' | 'failed';
};

export function createReminderScheduler(deps: SchedulerDeps) {
  const { db, svc } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => undefined);
  const intervalMs = deps.intervalMs ?? 20_000;
  const health: ReminderHealth = { lastTickAt: null, due24h: 0, failed24h: 0 };
  let lastPrune = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let again = false;
  let stopped = true;

  async function placeTitle(parentId: string | null): Promise<string | null> {
    let id = parentId;
    let first: string | null = null;
    for (let i = 0; id && i < 8; i++) {
      const [p] = await db.select({ title: nodes.title, kind: nodes.kind, parentId: nodes.parentId }).from(nodes).where(eq(nodes.id, id));
      if (!p) break;
      first ??= p.title;
      if (p.kind === 'place') return p.title;
      id = p.parentId;
    }
    return first;
  }

  async function finish(row: LedgerRow, state: 'sent' | 'failed' | 'skipped', channels: Channels, error: string | null) {
    await db
      .update(reminderSends)
      .set({ state, channels, error, nextAttemptAt: null, sentAt: state === 'sent' ? now() : null })
      .where(eq(reminderSends.id, row.id));
  }

  async function retryLater(row: LedgerRow, channels: Channels, error: string) {
    const wait = RETRY_MIN[Math.min(row.attempts, RETRY_MIN.length) - 1]!;
    await db
      .update(reminderSends)
      .set({ channels, error, nextAttemptAt: new Date(now().getTime() + wait * 60_000) })
      .where(eq(reminderSends.id, row.id));
  }

  /** One send attempt for a row this process owns (it inserted it, or claimed it for a retry). */
  async function deliver(row: LedgerRow, task: TaskRow, s: Settings): Promise<'sent' | 'retrying' | 'failed'> {
    const at = now();
    const place = await placeTitle(task.parentId);
    const body = [dueText(task.dueAt!, task.dueAllDay, s.timeZone, at), place].filter(Boolean).join(' · ');
    const payload: PushPayload = { title: task.title, body, tag: task.id, url: `/?item=${task.id}`, nodeId: task.id };
    const subs = await db.select().from(pushSubscriptions);
    const channels: Channels = { push: { ok: 0, failed: 0, gone: 0 } };
    let retryable = 0;
    let lastError: string | null = null;
    for (const sub of subs) {
      const r = await deps.push.send(sub, payload, { ttlSeconds: 6 * 3600, topic: task.id.replace(/-/g, '') });
      if (r.kind === 'ok') {
        channels.push!.ok++;
        await db.update(pushSubscriptions).set({ lastOkAt: at, lastError: null, failCount: 0 }).where(eq(pushSubscriptions.id, sub.id));
      } else if (r.kind === 'gone') {
        channels.push!.gone++;
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
      } else {
        channels.push!.failed++;
        lastError = r.error;
        if (r.kind === 'retry') retryable++;
        await db
          .update(pushSubscriptions)
          .set({ lastError: r.error, failCount: sql`${pushSubscriptions.failCount} + 1` })
          .where(eq(pushSubscriptions.id, sub.id));
      }
    }
    if (channels.push!.ok > 0) {
      await finish(row, 'sent', channels, null);
      return 'sent';
    }
    if (retryable > 0 && row.attempts < MAX_ATTEMPTS) {
      await retryLater(row, channels, lastError ?? 'push failed');
      return 'retrying';
    }
    // push cannot reach any device: email, if it is on and set up
    if (s.emailBackup && deps.email) {
      try {
        const link = deps.origin ? `${deps.origin.replace(/\/$/, '')}/?item=${task.id}` : null;
        await deps.email.send(reminderEmail({ title: task.title, when: dueText(task.dueAt!, task.dueAllDay, s.timeZone, at), place, link }));
        channels.email = 'sent';
        await finish(row, 'sent', channels, null);
        return 'sent';
      } catch (err) {
        channels.email = 'failed';
        const error = `email failed: ${(err as Error).message ?? 'unknown'}`;
        if (row.attempts < MAX_ATTEMPTS) {
          await retryLater(row, channels, error);
          return 'retrying';
        }
        await finish(row, 'failed', channels, error);
        return 'failed';
      }
    }
    await finish(row, 'failed', channels, subs.length ? (lastError ?? 'push failed') : 'no device is subscribed and email backup is not available');
    return 'failed';
  }

  /** The work of one tick, holding the lock. */
  async function run(): Promise<TickResult> {
    const t = now();
    const out: TickResult = { locked: false, sent: 0, skipped: 0, retrying: 0, failed: 0 };
    const count = (r: 'sent' | 'retrying' | 'failed') => {
      if (r === 'sent') out.sent++;
      else if (r === 'retrying') out.retrying++;
      else out.failed++;
    };
    const s = await svc.settings.get();

    // 1. reminders whose time has come
    const tasks = await db
      .select()
      .from(nodes)
      .where(
        and(
          eq(nodes.kind, 'task'),
          isNull(nodes.deletedAt),
          or(isNull(nodes.status), eq(nodes.status, 'open')),
          isNotNull(nodes.dueAt),
          sql`cardinality(${nodes.reminders}) > 0`,
          gt(nodes.dueAt, new Date(t.getTime() - LOOKBACK_MS)),
          lt(nodes.dueAt, new Date(t.getTime() + LOOKAHEAD_MS)),
        ),
      );
    const ledger = tasks.length ? await db.select().from(reminderSends).where(inArray(reminderSends.nodeId, tasks.map((x) => x.id))) : [];
    const seen = new Set(ledger.map((l) => `${l.nodeId}|${l.offsetMin}|${l.dueAt.getTime()}`));
    let due24h = 0;
    for (const task of tasks) {
      for (const offset of task.reminders) {
        if (seen.has(`${task.id}|${offset}|${task.dueAt!.getTime()}`)) continue;
        const fire = fireAt(task.dueAt!, task.dueAllDay, offset, s.timeZone, s.allDayReminderTime);
        if (fire.getTime() > t.getTime()) {
          if (fire.getTime() - t.getTime() <= 24 * 3600_000) due24h++;
          continue;
        }
        const late = t.getTime() - fire.getTime() > CATCH_UP_MS;
        const [row] = await db
          .insert(reminderSends)
          .values(
            late
              ? { nodeId: task.id, offsetMin: offset, dueAt: task.dueAt!, fireAt: fire, state: 'skipped', error: 'more than 6 hours late (the server was down)', createdAt: t }
              : { nodeId: task.id, offsetMin: offset, dueAt: task.dueAt!, fireAt: fire, state: 'sending', attempts: 1, nextAttemptAt: new Date(t.getTime() + LEASE_MS), createdAt: t },
          )
          .onConflictDoNothing({ target: [reminderSends.nodeId, reminderSends.offsetMin, reminderSends.dueAt] })
          .returning();
        if (!row) continue; // someone else has it
        if (late) out.skipped++;
        else count(await deliver(row, task, s));
      }
    }
    health.due24h = due24h;

    // 2. sends to retry (a failed attempt waiting for its time, or one left half-done by a crash)
    const waiting = await db
      .select({ id: reminderSends.id })
      .from(reminderSends)
      .where(and(eq(reminderSends.state, 'sending'), lte(reminderSends.nextAttemptAt, t)))
      .orderBy(reminderSends.nextAttemptAt)
      .limit(50);
    for (const w of waiting) {
      const [row] = await db
        .update(reminderSends)
        .set({ attempts: sql`${reminderSends.attempts} + 1`, nextAttemptAt: new Date(t.getTime() + LEASE_MS) })
        .where(and(eq(reminderSends.id, w.id), eq(reminderSends.state, 'sending'), lte(reminderSends.nextAttemptAt, t)))
        .returning();
      if (!row) continue;
      const [task] = await db.select().from(nodes).where(eq(nodes.id, row.nodeId));
      const open = task && task.kind === 'task' && !task.deletedAt && (task.status === null || task.status === 'open') && task.dueAt && task.dueAt.getTime() === row.dueAt.getTime() && task.reminders.includes(row.offsetMin);
      if (!open) {
        await finish(row, 'skipped', (row.channels ?? {}) as Channels, 'the task changed before the retry');
        out.skipped++;
      } else if (t.getTime() - row.fireAt.getTime() > CATCH_UP_MS) {
        await finish(row, 'skipped', (row.channels ?? {}) as Channels, 'more than 6 hours late');
        out.skipped++;
      } else if (row.attempts > MAX_ATTEMPTS) {
        await finish(row, 'failed', (row.channels ?? {}) as Channels, 'gave up (the server stopped during earlier attempts)');
        out.failed++;
      } else count(await deliver(row, task, s));
    }

    // 3. housekeeping
    const [failed] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(reminderSends)
      .where(and(eq(reminderSends.state, 'failed'), gt(reminderSends.createdAt, new Date(t.getTime() - 24 * 3600_000))));
    health.failed24h = failed?.n ?? 0;
    if (t.getTime() - lastPrune > 3600_000) {
      lastPrune = t.getTime();
      await db.delete(reminderSends).where(lt(reminderSends.createdAt, new Date(t.getTime() - KEEP_MS)));
    }
    health.lastTickAt = t.toISOString();
    return out;
  }

  /** One pass. Safe to call from several schedulers at once: the lock lets one of them work. */
  async function tick(): Promise<TickResult> {
    if (deps.useLock === false) return run();
    return db.transaction(async (tx) => {
      const r = (await tx.execute(sql`SELECT pg_try_advisory_xact_lock(${REMINDER_LOCK_ID}) AS ok`)) as unknown as { ok: boolean }[];
      if (!r[0]?.ok) return { locked: true, sent: 0, skipped: 0, retrying: 0, failed: 0 };
      return run();
    });
  }

  async function loop() {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        try {
          await tick();
        } catch (err) {
          log('reminder tick failed', err);
        }
      } while (again && !stopped);
    } finally {
      running = false;
    }
  }

  function schedule(ms: number) {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      timer = null;
      await loop();
      schedule(intervalMs);
    }, ms);
    timer.unref?.();
  }

  return {
    tick,
    status: (): ReminderHealth => ({ ...health }),
    /** Starts ticking every `intervalMs` (the first tick right away). */
    start() {
      if (!stopped) return;
      stopped = false;
      schedule(0);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    /** A due date, reminder or status changed: look soon instead of waiting for the next tick. */
    wake() {
      if (stopped) return;
      schedule(300);
    },
  };
}

export type ReminderScheduler = ReturnType<typeof createReminderScheduler>;
