import { describe, expect, it } from 'vitest';
import { DAY_MIN, addDays, dayInstant, dueInstant, fireAt, isDayOnly, isValidTimeZone, localDay, normalizeReminders, reminderProblem, sheetScore, tzOffsetMs, urgency, wasAllDay, zonedTimeToUtc } from '../src/due';

const LA = 'America/Los_Angeles';
const iso = (d: Date) => d.toISOString();

describe('time zone math', () => {
  it('knows Los Angeles offsets in winter and summer, and rejects unknown zones', () => {
    expect(tzOffsetMs(new Date('2026-12-16T12:00:00Z'), LA)).toBe(-8 * 3600_000);
    expect(tzOffsetMs(new Date('2026-07-16T12:00:00Z'), LA)).toBe(-7 * 3600_000);
    expect(isValidTimeZone(LA)).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
  });

  it('turns a wall clock into the right instant, also on the day clocks change', () => {
    expect(iso(zonedTimeToUtc(2026, 12, 16, 9, 0, LA))).toBe('2026-12-16T17:00:00.000Z');
    expect(iso(zonedTimeToUtc(2026, 7, 16, 9, 0, LA))).toBe('2026-07-16T16:00:00.000Z');
    // spring forward 2026-03-08: 2:30 AM does not exist and lands after the gap (3:30 AM PDT)
    expect(iso(zonedTimeToUtc(2026, 3, 8, 2, 30, LA))).toBe('2026-03-08T10:30:00.000Z');
    expect(iso(zonedTimeToUtc(2026, 3, 8, 9, 0, LA))).toBe('2026-03-08T16:00:00.000Z'); // PDT
    // fall back 2026-11-01: 1:30 AM happens twice, the first one (PDT) counts
    expect(iso(zonedTimeToUtc(2026, 11, 1, 1, 30, LA))).toBe('2026-11-01T08:30:00.000Z');
    expect(iso(zonedTimeToUtc(2026, 11, 1, 9, 0, LA))).toBe('2026-11-01T17:00:00.000Z'); // PST
  });

  it('works in a zone ahead of UTC and one with a half-hour offset', () => {
    expect(iso(zonedTimeToUtc(2026, 12, 16, 9, 0, 'Asia/Tokyo'))).toBe('2026-12-16T00:00:00.000Z');
    expect(iso(zonedTimeToUtc(2026, 12, 16, 9, 0, 'Asia/Kolkata'))).toBe('2026-12-16T03:30:00.000Z');
  });

  it('reads an instant as a calendar day in the zone', () => {
    expect(localDay('2026-12-17T07:59:00Z', LA)).toEqual({ y: 2026, m: 12, d: 16 });
    expect(localDay('2026-12-17T08:00:00Z', LA)).toEqual({ y: 2026, m: 12, d: 17 });
    expect(addDays({ y: 2026, m: 12, d: 31 }, 1)).toEqual({ y: 2027, m: 1, d: 1 });
    expect(addDays({ y: 2026, m: 3, d: 1 }, -1)).toEqual({ y: 2026, m: 2, d: 28 });
  });
});

describe('a day with no time', () => {
  it('is kept as noon of that day in the zone, and knows a day from a time', () => {
    expect(iso(dayInstant('2026-12-18', LA))).toBe('2026-12-18T20:00:00.000Z');
    expect(iso(dayInstant('2026-07-04', LA))).toBe('2026-07-04T19:00:00.000Z');
    expect(isDayOnly('2026-12-18')).toBe(true);
    expect(isDayOnly('2026-12-18T20:00:00Z')).toBe(false);
  });

  it('a due from before the All-day flag counts as all-day only at noon in Los Angeles', () => {
    expect(wasAllDay('2026-12-18T20:00:00.000Z')).toBe(true);
    expect(wasAllDay('2026-07-04T19:00:00.000Z')).toBe(true);
    expect(wasAllDay('2026-12-18T07:59:00.000Z')).toBe(false); // 11:59 PM, a Canvas deadline
    expect(wasAllDay(null)).toBe(false);
  });
});

describe('fireAt', () => {
  it('a timed due fires the given minutes before its time', () => {
    const due = '2026-12-18T01:00:00.000Z'; // 5:00 PM Dec 17 in LA
    expect(iso(fireAt(due, false, 0, LA))).toBe(due);
    expect(iso(fireAt(due, false, 60, LA))).toBe('2026-12-18T00:00:00.000Z');
    expect(iso(fireAt(due, false, DAY_MIN, LA))).toBe('2026-12-17T01:00:00.000Z');
    expect(iso(fireAt(due, false, 7 * DAY_MIN, LA))).toBe('2026-12-11T01:00:00.000Z');
  });

  it('a timed "1 day before" is 24 hours, also across a clock change', () => {
    const due = '2026-03-08T17:00:00Z'; // 10:00 AM PDT on the day clocks spring forward
    expect(iso(fireAt(due, false, DAY_MIN, LA))).toBe('2026-03-07T17:00:00.000Z'); // 9:00 AM PST the day before
  });

  it('an all-day due fires at the all-day time on its local day minus whole days', () => {
    const due = '2026-12-18T20:00:00Z'; // saved as local noon, Fri Dec 18
    expect(iso(fireAt(due, true, 0, LA, '09:00'))).toBe('2026-12-18T17:00:00.000Z');
    expect(iso(fireAt(due, true, DAY_MIN, LA, '09:00'))).toBe('2026-12-17T17:00:00.000Z');
    expect(iso(fireAt(due, true, 7 * DAY_MIN, LA, '09:00'))).toBe('2026-12-11T17:00:00.000Z');
    expect(iso(fireAt(due, true, 0, LA, '18:30'))).toBe('2026-12-19T02:30:00.000Z');
  });

  it('an all-day 9:00 AM reminder is 9:00 AM on the wall clock across both clock changes', () => {
    // due Mon Mar 9, 1 day before = Sun Mar 8 (spring forward day): 9:00 AM PDT
    expect(iso(fireAt('2026-03-09T19:00:00Z', true, DAY_MIN, LA))).toBe('2026-03-08T16:00:00.000Z');
    // due Sun Mar 8 itself, 1 day before = Sat Mar 7 9:00 AM PST
    expect(iso(fireAt('2026-03-08T19:00:00Z', true, DAY_MIN, LA))).toBe('2026-03-07T17:00:00.000Z');
    // due Mon Nov 2, 1 day before = Sun Nov 1 (fall back day): 9:00 AM PST
    expect(iso(fireAt('2026-11-02T20:00:00Z', true, DAY_MIN, LA))).toBe('2026-11-01T17:00:00.000Z');
    // due Sun Nov 1, 7 days before = Sun Oct 25 9:00 AM PDT
    expect(iso(fireAt('2026-11-01T20:00:00Z', true, 7 * DAY_MIN, LA))).toBe('2026-10-25T16:00:00.000Z');
  });

  it('an all-day due near midnight UTC still uses the day in the settings zone', () => {
    // Dec 18 11:30 PM PST is already Dec 19 in UTC
    expect(iso(fireAt('2026-12-19T07:30:00Z', true, 0, LA))).toBe('2026-12-18T17:00:00.000Z');
  });

  it('a due moment is the end of its local day when all-day', () => {
    expect(iso(dueInstant('2026-12-18T20:00:00Z', true, LA))).toBe('2026-12-19T08:00:00.000Z');
    expect(iso(dueInstant('2026-12-18T20:00:00Z', false, LA))).toBe('2026-12-18T20:00:00.000Z');
  });
});

describe('reminder lists', () => {
  it('sorts, removes duplicates and rounds an all-day list down to whole days', () => {
    expect(normalizeReminders([1440, 0, 1440], false)).toEqual([0, 1440]);
    expect(normalizeReminders([60, 1500], true)).toEqual([0, 1440]);
    expect(normalizeReminders([], true)).toEqual([]);
  });

  it('allows at most 2, 0 to 365 days, whole days when all-day', () => {
    expect(reminderProblem([0, 60], false)).toBeNull();
    expect(reminderProblem([0, 60, 120], false)).toMatch(/At most 2/);
    expect(reminderProblem([-1], false)).toMatch(/365 days/);
    expect(reminderProblem([525_601], false)).toMatch(/365 days/);
    expect(reminderProblem([525_600], false)).toBeNull();
    expect(reminderProblem([60], true)).toMatch(/whole days/);
    expect(reminderProblem([0, 1440, 10_080], true)).toMatch(/At most 2/);
    expect(reminderProblem([0, 10_080], true)).toBeNull();
  });
});

describe('sheet priority score', () => {
  const now = new Date('2026-12-16T20:00:00Z');
  const hours = (h: number) => ({ at: new Date(now.getTime() + h * 3600_000), allDay: false });

  it('urgency is 1 when overdue, halves every 2 days and ends at 14 days', () => {
    expect(urgency(null)).toBe(0);
    expect(urgency(-5)).toBe(1);
    expect(urgency(0)).toBe(1);
    expect(urgency(48)).toBe(0.5);
    expect(urgency(96)).toBe(0.25);
    expect(urgency(336)).toBeCloseTo(0.01, 2);
    expect(urgency(337)).toBe(0);
  });

  it('reproduces the plan table (its figures are before urgency is rounded to 0.01)', () => {
    const score = (items: number, due: ReturnType<typeof hours> | null) => sheetScore(items, due, now);
    expect(score(1, hours(-3))).toBeCloseTo(6.69, 1); // E: overdue
    expect(score(2, hours(6))).toBeCloseTo(6.6, 1); // B: due in 6 h
    expect(score(50, null)).toBeCloseTo(3.93, 2); // D
    expect(score(5, hours(72))).toBeCloseTo(3.91, 1); // C: due in 3 days
    expect(score(20, null)).toBeCloseTo(3.04, 2); // A
    const order = [score(1, hours(-3)), score(2, hours(6)), score(50, null), score(5, hours(72)), score(20, null)];
    expect([...order].sort((a, b) => b - a)).toEqual(order);
  });

  it('with no dues anywhere the order is the item count order, as before', () => {
    const scores = [3, 20, 7, 50, 1].map((n) => sheetScore(n, null, now));
    expect([...scores].sort((a, b) => b - a).map((s) => scores.indexOf(s))).toEqual([3, 1, 2, 0, 4]);
  });

  it('an all-day due today is not overdue at noon', () => {
    const noon = new Date('2026-12-16T20:00:00Z'); // noon in LA
    const due = { at: '2026-12-16T20:00:00Z', allDay: true };
    expect(sheetScore(1, due, noon, LA)).toBeLessThan(sheetScore(1, { at: due.at, allDay: false }, new Date('2026-12-16T20:00:01Z'), LA));
  });
});
