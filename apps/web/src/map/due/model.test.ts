import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_DUE, alertText, clockText, customMax, customStart, customUnits, dateValue, dayText, dueOf, goodDate, lastTime, momentText, rememberTime, rowDue, timeValue, toAllDay, toTimed, withAlert, withDate, withTime, zoneText, type Due } from './model';

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).toISOString();
const timed: Due = { dueAt: at(2026, 12, 18, 17), dueAllDay: false, reminders: [60, 2880] };
const DAY = 1440;

describe('a date with no time is all-day', () => {
  it('picking the first date: all-day, noon of that day, the default alerts', () => {
    expect(withDate(NO_DUE, '2026-12-18', [0, DAY])).toEqual({ dueAt: at(2026, 12, 18), dueAllDay: true, reminders: [0, DAY] });
    expect(withDate(NO_DUE, '2026-12-18', [60, DAY]).reminders).toEqual([0, DAY]); // an all-day due has whole days only
    expect(withDate(NO_DUE, '2026-12-18', []).reminders).toEqual([]);
  });

  it('moving the date keeps the time, the alerts and All-day as they are', () => {
    expect(withDate(timed, '2027-01-04', [0])).toEqual({ ...timed, dueAt: at(2027, 1, 4, 17) });
    expect(withDate(toAllDay(timed), '2027-01-04', [0])).toMatchObject({ dueAt: at(2027, 1, 4), dueAllDay: true });
  });

  it('All-day on drops the time and keeps the date; off brings the time and its alerts back, or 9:00 AM', () => {
    const on = toAllDay(timed);
    expect(on).toEqual({ dueAt: at(2026, 12, 18), dueAllDay: true, reminders: [0, 2880] });
    expect(toTimed(on, { time: '17:00', reminders: timed.reminders })).toEqual(timed);
    expect(toTimed(on, null)).toEqual({ dueAt: at(2026, 12, 18, 9), dueAllDay: false, reminders: [0, 2880] });
    // alerts changed while it was all-day stay as they were changed
    expect(toTimed({ ...on, reminders: [DAY] }, { time: '17:00', reminders: timed.reminders }).reminders).toEqual([DAY]);
  });

  it('a new time keeps the date', () => {
    expect(withTime(timed, '08:30')).toEqual({ ...timed, dueAt: at(2026, 12, 18, 8, 30) });
  });

  it('reads the fields, and ignores a year that is still being typed', () => {
    expect(dateValue(timed.dueAt)).toBe('2026-12-18');
    expect(timeValue(timed.dueAt)).toBe('17:00');
    expect(dateValue(null)).toBe('');
    expect([goodDate('2026-12-18'), goodDate('0002-12-18'), goodDate('0202-12-18'), goodDate('')]).toEqual([true, false, false, false]);
    expect(dueOf({ dueAt: null, dueAllDay: true })).toEqual(NO_DUE);
  });
});

describe('Alert and Second Alert', () => {
  it('re-sort so the closer one is Alert, stay at two, and None moves the other up', () => {
    expect(withAlert([], 0, 60)).toEqual([60]);
    expect(withAlert([60], 1, 0)).toEqual([0, 60]);
    expect(withAlert([0, 60], 0, DAY)).toEqual([60, DAY]);
    expect(withAlert([0, DAY], 0, null)).toEqual([DAY]);
    expect(withAlert([0, DAY], 1, null)).toEqual([0]);
    expect(withAlert([0, DAY], 5, 60)).toHaveLength(2); // never a third
    expect(withAlert([0, DAY], 0, DAY)).toEqual([DAY]); // the same one twice is one
  });

  it('are named like the iPhone Calendar’s', () => {
    const t = (m: number | null) => alertText(m, false, '09:00');
    expect([null, 0, 5, 60, 120, 180, 90, DAY, 2 * DAY, 10080, 20160].map(t)).toEqual(['None', 'At time of due', '5 minutes before', '1 hour before', '2 hours before', '3 hours before', '90 minutes before', '1 day before', '2 days before', '1 week before', '2 weeks before']);
    expect(alertText(0, true, '09:00')).toBe('On the day (9:00 AM)');
    expect(alertText(DAY, true, '18:30')).toBe('1 day before (6:30 PM)');
  });

  it('Custom starts from the row’s own custom alert, else from 3 hours (3 days all-day), and stays within a year', () => {
    expect(customStart(180, false)).toEqual({ n: 3, unit: 'Hours' });
    expect(customStart(45, false)).toEqual({ n: 45, unit: 'Minutes' });
    expect(customStart(4 * DAY, true)).toEqual({ n: 4, unit: 'Days' });
    expect(customStart(0, false)).toEqual({ n: 3, unit: 'Hours' });
    expect(customStart(DAY, true)).toEqual({ n: 3, unit: 'Days' });
    expect(customUnits(true)).toEqual(['Days', 'Weeks']);
    expect(customMax('Weeks') * 10080).toBeLessThanOrEqual(525_600);
  });
});

describe('words', () => {
  const now = new Date(2026, 11, 14, 10, 0);
  const row = (iso: string, dueAllDay = false) => rowDue({ dueAt: iso, dueAllDay }, now);
  it('a row says the day and the time, and is late once its time or its whole day is over', () => {
    expect(row(at(2026, 12, 14, 17))).toEqual({ text: 'Today 5 PM', late: false });
    expect(row(at(2026, 12, 14, 9, 30))).toEqual({ text: 'Today 9:30 AM', late: true });
    expect(row(at(2026, 12, 14), true)).toEqual({ text: 'Today', late: false });
    expect(row(at(2026, 12, 15, 23, 30))).toEqual({ text: 'Tomorrow 11:30 PM', late: false });
    expect(row(at(2026, 12, 18, 17))).toEqual({ text: 'Fri 5 PM', late: false });
    expect(row(at(2026, 12, 21), true)).toEqual({ text: 'Dec 21', late: false }); // a week on is not "Mon"
    expect(row(at(2026, 12, 13), true)).toEqual({ text: 'Yesterday', late: true });
    expect(row(at(2026, 12, 11, 17))).toEqual({ text: 'Dec 11', late: true });
    expect(row(at(2027, 1, 4, 8))).toEqual({ text: 'Jan 4 8 AM', late: false });
    expect(row(at(2027, 9, 4), true)).toEqual({ text: 'Sep 4, 2027', late: false });
    expect(rowDue({ dueAt: null })).toBeNull();
  });
  it('dates, times and zones', () => {
    expect(dayText(at(2026, 12, 18), now)).toBe('Fri, Dec 18');
    expect(dayText(at(2027, 1, 4), now)).toBe('Mon, Jan 4, 2027');
    expect(momentText(new Date(2026, 11, 16, 15, 0), now)).toBe('Wed, Dec 16, 3:00 PM');
    expect([clockText('00:05'), clockText('12:00'), clockText('17:00', true), clockText('17:30', true)]).toEqual(['12:05 AM', '12:00 PM', '5 PM', '5:30 PM']);
    expect(zoneText('America/Los_Angeles')).toBe('Los Angeles');
  });
});

describe('the last time, on this device', () => {
  beforeEach(() => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
  });
  it('is kept per task, newest first, at most 100; an all-day due has none to keep', () => {
    rememberTime('a', timed);
    rememberTime('b', toAllDay(timed));
    expect(lastTime('a')).toEqual({ time: '17:00', reminders: [60, 2880] });
    expect(lastTime('b')).toBeNull();
    for (let i = 0; i < 100; i++) rememberTime(`t${i}`, timed);
    expect(lastTime('a')).toBeNull();
    expect(lastTime('t0')).not.toBeNull();
  });
  it('storage full of something else is ignored', () => {
    localStorage.setItem('atlas.dueTimes', '{"x":1}');
    expect(lastTime('a')).toBeNull();
    localStorage.setItem('atlas.dueTimes', 'nope');
    expect(lastTime('a')).toBeNull();
  });
});
