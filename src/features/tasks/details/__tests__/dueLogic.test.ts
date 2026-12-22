import { dueDate, isAllDay } from '../../../../model';
import {
  dayString, dueParts, dueSubtitle, quickPickDay, setDay, setTime, QUICK_PICKS, toggleTime,
} from '../dueLogic';

// Wednesday 2026-12-16, 14:30 local.
const now = new Date(2026, 11, 16, 14, 30);

describe('quickPickDay', () => {
  it('Today and Tomorrow', () => {
    expect(quickPickDay('today', now)).toBe('2026-12-16');
    expect(quickPickDay('tomorrow', now)).toBe('2026-12-17');
  });
  it('This Weekend is the coming Saturday on a weekday', () => {
    expect(quickPickDay('weekend', now)).toBe('2026-12-19');
    expect(quickPickDay('weekend', new Date(2026, 11, 14))).toBe('2026-12-19'); // Monday
    expect(quickPickDay('weekend', new Date(2026, 11, 18))).toBe('2026-12-19'); // Friday
  });
  it('This Weekend on Saturday or Sunday is the next Saturday', () => {
    expect(quickPickDay('weekend', new Date(2026, 11, 19))).toBe('2026-12-26');
    expect(quickPickDay('weekend', new Date(2026, 11, 20))).toBe('2026-12-26');
  });
  it('Next Week is the next Monday, strictly after today', () => {
    expect(quickPickDay('nextWeek', now)).toBe('2026-12-21');
    expect(quickPickDay('nextWeek', new Date(2026, 11, 21))).toBe('2026-12-28'); // Monday
    expect(quickPickDay('nextWeek', new Date(2026, 11, 20))).toBe('2026-12-21'); // Sunday
  });
  it('crosses month and year ends', () => {
    expect(quickPickDay('tomorrow', new Date(2026, 11, 31))).toBe('2027-01-01');
    expect(quickPickDay('nextWeek', new Date(2026, 11, 30))).toBe('2027-01-04');
  });
  it('lists the four picks in Reminders order', () => {
    expect(QUICK_PICKS.map((p) => p.kind)).toEqual(['today', 'tomorrow', 'weekend', 'nextWeek']);
  });
});

describe('due values', () => {
  it('dayString is the local calendar day', () => {
    expect(dayString(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });

  it('a timed value is a UTC instant, a day alone is all-day', () => {
    expect(dayString(new Date(2026, 11, 20))).toBe('2026-12-20');
    const timed = setTime('2026-12-20', 9, 5);
    expect(isAllDay(timed)).toBe(false);
    expect(timed).toMatch(/Z$/);
    const d = dueDate(timed);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 20, 9, 5]);
  });

  it('changing the day of a timed due keeps the time of day', () => {
    const timed = setTime('2026-12-20', 9, 5);
    const moved = setDay(timed, '2026-12-24');
    expect(dueParts(moved)).toEqual({ day: '2026-12-24', hour: 9, minute: 5, timed: true });
  });

  it('changing the day of an all-day due stays all-day', () => {
    expect(setDay('2026-12-20', '2026-12-24')).toBe('2026-12-24');
  });

  it('dueParts of nothing and of an all-day date', () => {
    expect(dueParts(undefined)).toBeUndefined();
    expect(dueParts('2026-12-20')).toEqual({ day: '2026-12-20', timed: false });
  });

  it('time on: the next full hour today, 09:00 on another day', () => {
    expect(dueParts(toggleTime('2026-12-16', true, now))).toEqual({ day: '2026-12-16', hour: 15, minute: 0, timed: true });
    expect(dueParts(toggleTime('2026-12-17', true, now))).toEqual({ day: '2026-12-17', hour: 9, minute: 0, timed: true });
    expect(dueParts(toggleTime('2026-12-10', true, now))).toEqual({ day: '2026-12-10', hour: 9, minute: 0, timed: true });
  });

  it('time on at 23:xx today falls back to 09:00 (no rolling to tomorrow)', () => {
    expect(dueParts(toggleTime('2026-12-16', true, new Date(2026, 11, 16, 23, 10)))).toMatchObject({ hour: 9 });
  });

  it('time off keeps the day', () => {
    const timed = setTime('2026-12-20', 18, 0);
    expect(toggleTime(timed, false, now)).toBe('2026-12-20');
  });

  it('a timed due close to local midnight keeps its local day', () => {
    const timed = setTime('2026-12-20', 23, 45);
    expect(dueParts(timed)?.day).toBe('2026-12-20');
    expect(toggleTime(timed, false, now)).toBe('2026-12-20');
  });
});

describe('dueSubtitle', () => {
  it('dueSubtitle formats a timed due in the given locale', () => {
    // Monday 1 March 2027, 09:05 local.
    const { date, time } = dueSubtitle(setTime('2027-03-01', 9, 5), 'en-US');
    expect(date).toContain('Monday');
    expect(date).toContain('March');
    expect(date).toContain('2027');
    expect(time).toContain('9:05');
    expect(time).toMatch(/AM/);
    expect(dueSubtitle(setTime('2027-03-01', 21, 30), 'de-DE').time).toBe('21:30');
  });

  it('dueSubtitle omits time for all-day', () => {
    const subtitle = dueSubtitle('2027-03-01', 'en-US');
    expect(subtitle.date).toContain('Monday');
    expect(subtitle.date).toContain('1');
    expect(subtitle).not.toHaveProperty('time');
  });

  it('dueSubtitle of no due is empty', () => {
    expect(dueSubtitle(undefined, 'en-US')).toEqual({});
  });
});
