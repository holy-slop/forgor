/** @jest-environment ./src/model/__tests__/timeZone.cjs */
import { formatDay, formatDue, formatTime, relativeDayName } from '../dateFormat';

declare function setTimeZone(zone: string): void;

const zones = ['America/Los_Angeles', 'Pacific/Kiritimati'];

describe('relativeDayName', () => {
  test('names today and tomorrow only, across month and year ends', () => {
    expect(relativeDayName('2026-12-31', '2026-12-31')).toBe('Today');
    expect(relativeDayName('2027-01-01', '2026-12-31')).toBe('Tomorrow');
    expect(relativeDayName('2027-01-02', '2026-12-31')).toBeUndefined();
    expect(relativeDayName('2026-12-30', '2026-12-31')).toBeUndefined();
  });
});

describe.each(zones)('formatting in %s', (zone) => {
  beforeEach(() => setTimeZone(zone));

  test('formatDay shows the calendar day itself in every style', () => {
    expect(formatDay('2027-03-01', 'weekday', 'en-US')).toBe('Monday');
    expect(formatDay('2027-03-01', 'short', 'en-US')).toBe('Mar 1');
    expect(formatDay('2027-03-01', 'shortYear', 'en-US')).toBe('Mar 1, 2027');
    expect(formatDay('2027-03-01', 'full', 'en-US')).toBe('Monday, March 1, 2027');
    expect(formatDay('2026-12-31', 'short', 'en-US')).toBe('Dec 31');
  });

  test('formatTime is the local time of day of an instant', () => {
    const instant = new Date(2027, 2, 1, 0, 5).toISOString();
    expect(formatTime(instant, 'en-US')).toBe('12:05 AM');
    expect(formatTime(new Date(2027, 2, 1, 23, 59).toISOString(), 'en-US')).toBe('11:59 PM');
  });

  test('formatDue words all-day dates around midnight', () => {
    const now = new Date(2026, 11, 31, 23, 59);
    expect(formatDue('2026-12-31', now)).toBe('Today');
    expect(formatDue('2027-01-01', now)).toBe('Tomorrow');
    expect(formatDue('2026-12-30', now)).toBe(formatDay('2026-12-30', 'short'));
    expect(formatDue('2027-01-05', now)).toBe(formatDay('2027-01-05', 'weekday'));
    expect(formatDue('2027-02-05', now)).toBe(formatDay('2027-02-05', 'shortYear'));
  });

  test('formatDue adds the time to timed values and follows the local day', () => {
    const now = new Date(2026, 11, 31, 23, 59);
    const late = new Date(2026, 11, 31, 23, 30).toISOString();
    const early = new Date(2027, 0, 1, 0, 30).toISOString();
    expect(formatDue(late, now)).toBe('Today ' + formatTime(late));
    expect(formatDue(early, now)).toBe('Tomorrow ' + formatTime(early));
  });
});
