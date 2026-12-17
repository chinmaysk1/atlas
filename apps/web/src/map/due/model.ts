// REMINDERS S4: a task's due date, All-day switch and two alerts, as pure functions (no DOM, no React).
// The rows in DueEditor.tsx, the sheet rows and Settings → Default alerts all read and change dues through here.
//
// One rule everywhere: a date with no time is an all-day due (kept as noon of its day, with the flag).
import { DAY_MIN, MAX_REMINDERS, normalizeReminders } from '@atlas/core/due';

export interface Due {
  dueAt: string | null;
  dueAllDay: boolean;
  /** Minutes before the due, ascending, at most 2: the first is Alert (the closer one), the second Second Alert. */
  reminders: number[];
}

export const dueOf = (n: { dueAt: string | null; dueAllDay?: boolean; reminders?: number[] }): Due => ({ dueAt: n.dueAt, dueAllDay: !!n.dueAt && !!n.dueAllDay, reminders: n.reminders ?? [] });
export const sameDue = (a: Due, b: Due) => a.dueAt === b.dueAt && a.dueAllDay === b.dueAllDay && a.reminders.join() === b.reminders.join();
export const NO_DUE: Due = { dueAt: null, dueAllDay: false, reminders: [] };

/** What turning All-day off gives a due that never had a time. */
export const FIRST_TIME = '09:00';

/* ------------------------------------------------------------------ date and time fields (this device's clock) */

const p2 = (n: number) => String(n).padStart(2, '0');
const read = (iso: string | null | undefined): Date | null => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
/** "2026-12-18" for a date field. */
export function dateValue(iso: string | null | undefined): string {
  const d = read(iso);
  return d ? `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}` : '';
}
/** "17:00" for a time field. */
export function timeValue(iso: string | null | undefined): string {
  const d = read(iso);
  return d ? `${p2(d.getHours())}:${p2(d.getMinutes())}` : '';
}
/** A date field's value worth keeping: whole, and not a year still being typed ("0002-12-18"). */
export const goodDate = (v: string) => /^2\d{3}-\d{2}-\d{2}$/.test(v);
export const goodTime = (v: string) => /^\d{2}:\d{2}/.test(v);
const at = (date: string, time: string) => new Date(`${date}T${time.slice(0, 5)}:00`).toISOString();

/* ------------------------------------------------------------------ changes */

/** Picks a date. A new due is all-day with the default alerts; a timed one keeps its time. */
export function withDate(cur: Due, date: string, defaults: readonly number[]): Due {
  if (!cur.dueAt) return { dueAt: at(date, '12:00'), dueAllDay: true, reminders: normalizeReminders(defaults, true).slice(0, MAX_REMINDERS) };
  return { ...cur, dueAt: at(date, cur.dueAllDay ? '12:00' : timeValue(cur.dueAt)) };
}
export const withTime = (cur: Due, time: string): Due => ({ ...cur, dueAt: at(dateValue(cur.dueAt), time), dueAllDay: false });
/** All-day on: the time goes, the date stays, the alerts become whole days. */
export const toAllDay = (cur: Due): Due => ({ dueAt: at(dateValue(cur.dueAt), '12:00'), dueAllDay: true, reminders: normalizeReminders(cur.reminders, true) });
/** All-day off: the last time comes back (or 9:00 AM), and so do its alerts if they were not changed meanwhile. */
export function toTimed(cur: Due, last: { time: string; reminders: number[] } | null): Due {
  const untouched = !!last && normalizeReminders(last.reminders, true).join() === cur.reminders.join();
  return { dueAt: at(dateValue(cur.dueAt), last?.time ?? FIRST_TIME), dueAllDay: false, reminders: untouched ? last.reminders : cur.reminders };
}
/** Sets the alert in a row (null = None). The two re-sort, so the closer one is always Alert; None moves the other one up. */
export function withAlert(list: readonly number[], slot: number, minutes: number | null): number[] {
  const out = [...list];
  if (minutes === null) out.splice(slot, 1);
  else if (slot < out.length) out[slot] = minutes;
  else out.push(minutes);
  return normalizeReminders(out, false).slice(0, MAX_REMINDERS);
}

/* ------------------------------------------------------------------ words */

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "17:00" -> "5:00 PM"; short: "5 PM", "5:30 PM". */
export function clockText(time: string, short = false): string {
  const [h = 0, m = 0] = time.split(':').map(Number);
  return `${h % 12 || 12}${short && !m ? '' : `:${p2(m)}`} ${h < 12 ? 'AM' : 'PM'}`;
}
/** "Fri, Dec 18", with the year when it is not this one. */
export function dayText(iso: string | Date, now: Date = new Date()): string {
  const d = new Date(iso);
  return `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() === now.getFullYear() ? '' : `, ${d.getFullYear()}`}`;
}
/** "Wed, Dec 16, 3:00 PM": when an alert will arrive. */
export const momentText = (d: Date, now?: Date) => `${dayText(d, now)}, ${clockText(timeValue(d.toISOString()))}`;

/** A due in a row: "Today 5 PM", "Tomorrow", "Fri 11:30 PM", "Jan 4"; `late` once its time (or its whole day) is over. */
export function rowDue(due: { dueAt: string | null; dueAllDay?: boolean }, now: Date = new Date()): { text: string; late: boolean } | null {
  const d = read(due.dueAt);
  if (!d) return null;
  const days = Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
  const late = due.dueAllDay ? days < 0 : d.getTime() < now.getTime();
  const far = Math.abs(days) > 180 && d.getFullYear() !== now.getFullYear() ? `, ${d.getFullYear()}` : '';
  const day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday' : days > 1 && days < 7 ? DAYS[d.getDay()]! : `${MONTHS[d.getMonth()]} ${d.getDate()}${far}`;
  return { text: due.dueAllDay || days < 0 ? day : `${day} ${clockText(timeValue(due.dueAt), true)}`, late };
}

/** "Los Angeles" from "America/Los_Angeles". */
export const zoneText = (tz: string) => tz.split('/').pop()!.replace(/_/g, ' ');

/* ------------------------------------------------------------------ the alert menu */

const HOUR = 60, WEEK = 7 * DAY_MIN;
/** The iPhone Calendar's list. */
const TIMED = [0, 5, 10, 15, 30, HOUR, 2 * HOUR, DAY_MIN, 2 * DAY_MIN, WEEK];
const ALL_DAY = [0, DAY_MIN, 2 * DAY_MIN, WEEK];
export const alertChoices = (allDay: boolean): readonly number[] => (allDay ? ALL_DAY : TIMED);

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
function beforeText(min: number): string {
  const [n, word] = min % WEEK === 0 ? [min / WEEK, 'week'] : min % DAY_MIN === 0 ? [min / DAY_MIN, 'day'] : min % HOUR === 0 ? [min / HOUR, 'hour'] : [min, 'minute'];
  return `${count(n, word)} before`;
}
/** "At time of due", "3 hours before", "1 day before (9:00 AM)", "None". */
export function alertText(minutes: number | null | undefined, allDay: boolean, allDayTime: string): string {
  if (minutes == null) return 'None';
  if (allDay) return `${minutes === 0 ? 'On the day' : beforeText(minutes)} (${clockText(allDayTime)})`;
  return minutes === 0 ? 'At time of due' : beforeText(minutes);
}

/* ------------------------------------------------------------------ Custom… */

export type Unit = 'Minutes' | 'Hours' | 'Days' | 'Weeks';
export const UNIT_MIN: Record<Unit, number> = { Minutes: 1, Hours: HOUR, Days: DAY_MIN, Weeks: WEEK };
export const customUnits = (allDay: boolean): Unit[] => (allDay ? ['Days', 'Weeks'] : ['Minutes', 'Hours', 'Days', 'Weeks']);
/** The wheel goes to 99, and to 52 weeks (an alert is at most a year before). */
export const customMax = (u: Unit) => (u === 'Weeks' ? 52 : 99);
/** Where the wheels start: the row's own custom alert, else 3 hours (3 days for an all-day due). */
export function customStart(minutes: number | null | undefined, allDay: boolean): { n: number; unit: Unit } {
  if (minutes && !alertChoices(allDay).includes(minutes))
    for (const unit of customUnits(allDay).reverse()) {
      const n = minutes / UNIT_MIN[unit];
      if (Number.isInteger(n) && n <= customMax(unit)) return { n, unit };
    }
  return { n: 3, unit: allDay ? 'Days' : 'Hours' };
}

/* ------------------------------------------------------------------ the time a due had before All-day was turned on */

const KEY = 'atlas.dueTimes', KEEP = 100;
type Last = { time: string; reminders: number[] };
function stored(): [string, Last][] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as [string, Last][]) : [];
  } catch {
    return [];
  }
}
/** Remembered on this device, so All-day can be turned off again later, also after a reload. */
export function rememberTime(id: string, due: Due) {
  if (!due.dueAt || due.dueAllDay) return;
  try {
    localStorage.setItem(KEY, JSON.stringify([[id, { time: timeValue(due.dueAt), reminders: due.reminders }], ...stored().filter((x) => x[0] !== id)].slice(0, KEEP)));
  } catch {
    /* storage blocked: it comes back as 9:00 AM */
  }
}
export function lastTime(id: string): Last | null {
  const hit = stored().find((x) => x[0] === id)?.[1];
  return hit && goodTime(hit.time) && Array.isArray(hit.reminders) ? hit : null;
}
