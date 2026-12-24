import {
  deckDueInfo,
  deviceTimeZone,
  fixedOffsetTimeZone,
  ianaTimeZone,
  localDayOf,
  shiftDay,
  taskDueInfo,
} from '../queryDates';
import type { QueryContext } from '../queryDates';

/** 2026-12-15 11:30 local time in a UTC+1 zone (CET, no DST in December). */
const CTX: QueryContext = { now: new Date('2026-12-15T10:30:00Z'), timeZone: fixedOffsetTimeZone(60) };

describe('time zones and days', () => {
  it('fixed offsets shift the local calendar day', () => {
    const zone = fixedOffsetTimeZone(60);
    expect(zone.parts(new Date('2026-12-14T23:30:00Z'))).toEqual({
      year: 2026,
      month: 12,
      day: 15,
      hour: 0,
      minute: 30,
    });
    expect(localDayOf(new Date('2026-12-14T23:30:00Z'), zone)).toBe('2026-12-15');
    expect(localDayOf(new Date('2026-12-14T23:30:00Z'), fixedOffsetTimeZone(0))).toBe('2026-12-14');
  });

  it('IANA zones follow daylight saving time', () => {
    const la = ianaTimeZone('America/Los_Angeles');
    // DST started on 2026-03-08: 07:30Z is 00:30 PDT on the 9th (it would be 23:30 PST on the 8th).
    expect(localDayOf(new Date('2026-03-09T07:30:00Z'), la)).toBe('2026-03-09');
    expect(la.parts(new Date('2026-01-09T07:30:00Z')).hour).toBe(23);
    expect(la.parts(new Date('2026-12-15T08:00:00Z')).hour).toBe(0); // midnight is 0, not 24
  });

  it('the device zone is the default and matches Date getters', () => {
    const d = new Date('2026-06-01T12:34:00Z');
    expect(deviceTimeZone.parts(d)).toEqual({
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
    });
    expect(taskDueInfo('2026-06-01T12:34:00Z', { now: d })?.day).toBe(localDayOf(d, deviceTimeZone));
  });

  it('adds calendar days across month and year ends', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftDay('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('taskDueInfo: all-day dates name a day; timed dates use the local day and time', () => {
    expect(taskDueInfo('2026-12-14', CTX)).toEqual({ day: '2026-12-14', allDay: true, overdue: true });
    expect(taskDueInfo('2026-12-15', CTX)).toEqual({ day: '2026-12-15', allDay: true, overdue: false });
    expect(taskDueInfo('2026-12-15T07:00:00Z', CTX)).toEqual({
      day: '2026-12-15',
      allDay: false,
      overdue: true, // 08:00 local, it is 11:30
      minutes: 8 * 60,
      instant: Date.parse('2026-12-15T07:00:00Z'),
    });
    expect(taskDueInfo('2026-12-15T11:00:00Z', CTX)?.overdue).toBe(false);
    expect(taskDueInfo('not a date', CTX)).toBeUndefined();
  });

  it('a Deck due at local 23:59 counts as date-only (nextcloud-api.md Part D)', () => {
    expect(deckDueInfo('2026-12-15T22:59:00+00:00', CTX)).toEqual({
      day: '2026-12-15',
      allDay: true,
      overdue: false,
    });
    expect(deckDueInfo('2026-12-15T22:59:30+00:00', CTX)?.allDay).toBe(true);
    expect(deckDueInfo('2026-12-15T22:58:00+00:00', CTX)?.allDay).toBe(false);
    // 23:59 UTC is 00:59 local the next day: timed, not date-only.
    expect(deckDueInfo('2026-12-15T23:59:00+00:00', CTX)).toMatchObject({ day: '2026-12-16', allDay: false });
  });

  it('a Deck due already mapped to the task format (YYYY-MM-DD, see src/data/deck) is all-day', () => {
    expect(deckDueInfo('2026-12-15', CTX)).toEqual({ day: '2026-12-15', allDay: true, overdue: false });
    expect(deckDueInfo('2026-12-14', CTX)).toEqual({ day: '2026-12-14', allDay: true, overdue: true });
    expect(deckDueInfo('2026-12-15T13:00:00Z', CTX)).toMatchObject({ day: '2026-12-15', allDay: false, minutes: 14 * 60 });
  });
});
