/** @jest-environment ./src/model/__tests__/timeZone.cjs */
import { dueDate, isAllDay, isOverdue } from '../due';

declare function setTimeZone(zone: string): void;

const zones = [
  ['America/Los_Angeles', 1],
  ['Europe/Berlin', 10],
  ['Pacific/Kiritimati', 23],
] as const;

describe.each(zones)('due dates in %s', (zone, hour) => {
  beforeEach(() => {
    setTimeZone(zone);
  });

  it('shows an all-day date on its own calendar day', () => {
    const d = dueDate('2026-12-16');
    expect([d.getFullYear(), d.getMonth() + 1, d.getDate()]).toEqual([2026, 12, 16]);
  });

  it('shows a date-time at its instant', () => {
    expect(dueDate('2026-12-16T09:30:00.000Z').getTime()).toBe(Date.UTC(2026, 11, 16, 9, 30));
    expect(dueDate('2026-12-16T09:30:00.000Z').getHours()).toBe(hour);
  });

  it('an all-day task is due through the end of its local day', () => {
    expect(isOverdue('2026-12-16', new Date(2026, 11, 16, 23, 59))).toBe(false);
    expect(isOverdue('2026-12-16', new Date(2026, 11, 17, 0, 0))).toBe(true);
    expect(isOverdue('2026-12-16', new Date(2026, 11, 15, 12, 0))).toBe(false);
  });
});

it('a timed task is overdue from its time on', () => {
  const due = '2026-12-16T09:30:00.000Z';
  expect(isOverdue(due, new Date(Date.UTC(2026, 11, 16, 9, 29)))).toBe(false);
  expect(isOverdue(due, new Date(Date.UTC(2026, 11, 16, 9, 30)))).toBe(true);
});

it('tells all-day dates from date-times', () => {
  expect(isAllDay('2026-12-16')).toBe(true);
  expect(isAllDay('2026-12-16T00:00:00.000Z')).toBe(false);
});
