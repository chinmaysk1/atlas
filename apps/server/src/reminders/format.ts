// The words in a reminder: "Due today 5:00 PM", "Due tomorrow", "Due Fri, Dec 18 at 5:00 PM".
import { addDays, localDay, type LocalDay } from '@atlas/core';

const sameDay = (a: LocalDay, b: LocalDay) => a.y === b.y && a.m === b.m && a.d === b.d;

/** Intl in newer Node puts a narrow no-break space before AM/PM; plain text and emails want a normal space. */
const plain = (s: string) => s.replace(/[\u202f\u00a0]/g, ' ');

export function timeText(at: Date, tz: string): string {
  return plain(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(at));
}

export function dayText(at: Date, tz: string): string {
  return plain(new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' }).format(at));
}

export function dueText(dueAt: Date, allDay: boolean, tz: string, now: Date): string {
  const due = localDay(dueAt, tz);
  const today = localDay(now, tz);
  const rel = sameDay(due, today) ? 'today' : sameDay(due, addDays(today, 1)) ? 'tomorrow' : null;
  if (allDay) return `Due ${rel ?? dayText(dueAt, tz)}`;
  return rel ? `Due ${rel} ${timeText(dueAt, tz)}` : `Due ${dayText(dueAt, tz)} at ${timeText(dueAt, tz)}`;
}
