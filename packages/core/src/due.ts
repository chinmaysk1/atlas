// Due-date math shared by the server (reminder scheduler, node writes), the web app and tests.
// Pure functions: no database, no DOM, only Intl for time zones (so it is exact across DST changes).

export const DAY_MIN = 1440;
/** At most this many reminders per task (Alert + Second Alert, as in iOS Calendar). */
export const MAX_REMINDERS = 2;
/** The farthest a reminder may be set before the due time: 365 days. */
export const MAX_REMINDER_MIN = 525_600;
export const DEFAULT_TZ = 'America/Los_Angeles';
export const DEFAULT_ALL_DAY_TIME = '09:00';
/** Default reminders for a new due date: at the time, and 1 day before (CK, 2026-12-14). */
export const DEFAULT_REMINDERS: readonly number[] = [0, DAY_MIN];

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formatters.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

export interface LocalParts {
  y: number;
  m: number;
  d: number;
  h: number;
  min: number;
  s: number;
}

/** The wall-clock date and time of an instant in a time zone. */
export function localParts(at: Date | number, tz: string): LocalParts {
  const out: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(new Date(at))) if (p.type !== 'literal') out[p.type] = Number(p.value);
  return { y: out.year!, m: out.month!, d: out.day!, h: out.hour! % 24, min: out.minute!, s: out.second! };
}

/** How far the zone is ahead of UTC at that instant, in ms (Los Angeles in July: -7 h). */
export function tzOffsetMs(at: Date | number, tz: string): number {
  const ms = new Date(at).getTime();
  const p = localParts(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant at which a wall clock reads y-m-d h:min in `tz`. A time that does not exist (spring forward
 * skips 2:00-3:00) moves forward by the gap, like iOS; one that happens twice (fall back) is the first one.
 */
export function zonedTimeToUtc(y: number, m: number, d: number, h: number, min: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, h, min, 0);
  const before = tzOffsetMs(guess - 36 * 3600_000, tz);
  const after = tzOffsetMs(guess + 36 * 3600_000, tz);
  const fits: number[] = [];
  for (const off of new Set([before, after])) {
    const t = guess - off;
    if (tzOffsetMs(t, tz) === off) fits.push(t);
  }
  if (fits.length) return new Date(Math.min(...fits));
  return new Date(guess - before); // in the gap: the clock before the change, so it lands after the gap
}

export interface LocalDay {
  y: number;
  m: number;
  d: number;
}

export function addDays(day: LocalDay, n: number): LocalDay {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** The calendar day of an instant in `tz` (an all-day due's day). */
export function localDay(at: Date | string | number, tz: string): LocalDay {
  const p = localParts(typeof at === 'string' ? new Date(at) : at, tz);
  return { y: p.y, m: p.m, d: p.d };
}

/** A due date given as a day with no time of day: "2026-12-18". */
export const isDayOnly = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Where an all-day due is stored: noon of its day in `tz` (far from midnight, so the day holds in nearby zones). */
export function dayInstant(day: string, tz: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return zonedTimeToUtc(y, m, d, 12, 0, tz);
}

/**
 * A due saved before the All-day flag existed (an old revision or undo step): the app's only date field was a
 * date with no time, kept as noon in Los Angeles. The same rule migration 0008 used for the live rows.
 */
export function wasAllDay(dueAt: Date | string | null | undefined): boolean {
  if (!dueAt) return false;
  const p = localParts(new Date(dueAt), DEFAULT_TZ);
  return p.h === 12 && p.min === 0 && p.s === 0;
}

/** "HH:MM" (24 h) -> [hours, minutes]; anything else -> 9:00. */
export function parseClock(time: string | undefined): [number, number] {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time ?? '');
  return m ? [Number(m[1]), Number(m[2])] : [9, 0];
}

/**
 * Reminders as stored: ascending, unique. An all-day due only has whole days, so a smaller offset becomes
 * "on the day" (0) and others round down to whole days. Counts and ranges are checked by the callers.
 */
export function normalizeReminders(list: readonly number[], allDay: boolean): number[] {
  const mapped = allDay ? list.map((n) => Math.floor(n / DAY_MIN) * DAY_MIN) : [...list];
  return [...new Set(mapped)].sort((a, b) => a - b);
}

/** Why a reminder list is not allowed, or null when it is fine. */
export function reminderProblem(list: readonly number[], allDay: boolean): string | null {
  if (list.some((n) => !Number.isInteger(n) || n < 0 || n > MAX_REMINDER_MIN)) return 'Reminders are 0 to 365 days before the due date';
  if (new Set(list).size > MAX_REMINDERS) return `At most ${MAX_REMINDERS} reminders per task`;
  if (allDay && list.some((n) => n % DAY_MIN !== 0)) return 'An all-day due only has whole days or weeks';
  return null;
}

/**
 * When a reminder fires. Timed due: `offsetMin` minutes before it. All-day due: `allDayTime` (HH:MM) on the
 * due day minus the whole days of the offset, in `tz`.
 */
export function fireAt(dueAt: Date | string, allDay: boolean, offsetMin: number, tz: string, allDayTime: string = DEFAULT_ALL_DAY_TIME): Date {
  const due = new Date(dueAt);
  if (!allDay) return new Date(due.getTime() - offsetMin * 60_000);
  const day = addDays(localDay(due, tz), -Math.floor(offsetMin / DAY_MIN));
  const [h, min] = parseClock(allDayTime);
  return zonedTimeToUtc(day.y, day.m, day.d, h, min, tz);
}

/** The moment a due counts as late: its time, or for an all-day due the end of its day. */
export function dueInstant(dueAt: Date | string, allDay: boolean, tz: string): Date {
  const due = new Date(dueAt);
  if (!allDay) return due;
  const next = addDays(localDay(due, tz), 1);
  return zonedTimeToUtc(next.y, next.m, next.d, 0, 0, tz);
}

/** 1 when overdue, half-life of 2 days until 14 days out, then 0. Rounded to 0.01 so sheets do not flicker. */
export function urgency(hoursUntilDue: number | null): number {
  if (hoursUntilDue === null || Number.isNaN(hoursUntilDue)) return 0;
  if (hoursUntilDue <= 0) return 1;
  if (hoursUntilDue > 336) return 0;
  return Math.round(0.5 ** (hoursUntilDue / 48) * 100) / 100;
}

export interface NextDue {
  at: string | Date;
  allDay: boolean;
}

/** Priority of a place's sheet for room on screen: 6 x urgency of its nearest due + ln(1 + open tasks + notes). */
export function sheetScore(items: number, nextDue: NextDue | null, now: Date | number, tz: string = DEFAULT_TZ): number {
  const hours = nextDue ? (dueInstant(nextDue.at, nextDue.allDay, tz).getTime() - new Date(now).getTime()) / 3600_000 : null;
  return 6 * urgency(hours) + Math.log(1 + Math.max(0, items));
}
