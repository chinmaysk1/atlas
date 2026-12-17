// REMINDERS (S3): what a task's due date, All-day flag and reminders become when it is written, and the
// "skipped" ledger rows that stop a reminder whose time has already passed from firing the moment it is set.
// The scheduler that sends them lives in apps/server/src/reminders.
import { reminderSends } from '../db/schema';
import { badRequest, type NodeRow, type TxCtx } from './core';
import { dayInstant, fireAt, isDayOnly, normalizeReminders, reminderProblem } from '../due';
import { getSettings } from './settings';

export interface DueFields {
  dueAt: Date | null;
  dueAllDay: boolean;
  reminders: number[];
}

export interface DuePatch {
  /** An ISO time, or a day with no time ("2026-12-18"), which is always all-day. */
  dueAt?: string | null;
  dueAllDay?: boolean;
  reminders?: number[];
}

/**
 * The due date, All-day flag and reminders a write leads to.
 * - No due date: no All-day flag and no reminders.
 * - A day with no time ("2026-12-18"): an all-day due, kept as noon of that day in the settings' time zone.
 * - A task's due date going from none to set, with no reminders given: the settings' default reminders
 *   (so the web app, MCP and approved Canvas suggestions all behave the same).
 * - Reminders given: checked (0..365 days, at most 2, whole days for an all-day due) and stored ascending.
 * - Otherwise the stored reminders stay (rounded to whole days when the due became all-day).
 */
export async function resolveDue(t: TxCtx, kind: string, before: DueFields | null, patch: DuePatch): Promise<DueFields> {
  const day = typeof patch.dueAt === 'string' && isDayOnly(patch.dueAt) ? patch.dueAt : null;
  const given = day ? dayInstant(day, (await getSettings(t.tx)).timeZone) : patch.dueAt ? new Date(patch.dueAt) : patch.dueAt;
  const dueAt = given !== undefined ? (given as Date | null) : (before?.dueAt ?? null);
  if (!dueAt) {
    if (patch.reminders?.length && patch.dueAt !== null) throw badRequest('invalid', 'Reminders need a due date');
    return { dueAt: null, dueAllDay: false, reminders: [] };
  }
  const dueAllDay = day ? true : (patch.dueAllDay ?? before?.dueAllDay ?? false);
  if (patch.reminders !== undefined) {
    const list = [...new Set(patch.reminders)].sort((a, b) => a - b);
    const problem = reminderProblem(list, dueAllDay);
    if (problem) throw badRequest('invalid', problem);
    if (list.length && kind !== 'task') throw badRequest('not_a_task', 'Only tasks have reminders');
    return { dueAt, dueAllDay, reminders: list };
  }
  if (kind !== 'task') return { dueAt, dueAllDay, reminders: [] };
  if (!before?.dueAt) return { dueAt, dueAllDay, reminders: normalizeReminders((await getSettings(t.tx)).defaultReminders, dueAllDay) };
  return { dueAt, dueAllDay, reminders: normalizeReminders(before.reminders, dueAllDay) };
}

/**
 * Writes `skipped` ledger rows for the reminders of this open task whose fire time has already passed, so
 * setting a due date, changing reminders, reopening or restoring a task never fires an old time at once.
 * A due date that changes makes new keys (its reminders re-arm); changing it back to an old due leaves that
 * due's rows alone (what was already sent is not sent again).
 */
export async function skipPassedTx(t: TxCtx, row: Pick<NodeRow, 'id' | 'kind' | 'status' | 'deletedAt' | 'dueAt' | 'dueAllDay' | 'reminders'>): Promise<number> {
  if (row.kind !== 'task' || row.deletedAt || (row.status !== 'open' && row.status !== null) || !row.dueAt || !row.reminders.length) return 0;
  const s = await getSettings(t.tx);
  const rows = row.reminders
    .map((offsetMin) => ({ nodeId: row.id, offsetMin, dueAt: row.dueAt!, fireAt: fireAt(row.dueAt!, row.dueAllDay, offsetMin, s.timeZone, s.allDayReminderTime) }))
    .filter((r) => r.fireAt.getTime() <= t.now.getTime())
    .map((r) => ({ ...r, state: 'skipped', error: 'time had passed when it was set', sentAt: null }));
  if (!rows.length) return 0;
  const done = await t.tx.insert(reminderSends).values(rows).onConflictDoNothing({ target: [reminderSends.nodeId, reminderSends.offsetMin, reminderSends.dueAt] }).returning({ id: reminderSends.id });
  return done.length;
}
