import type { Task } from './types';

/**
 * Due dates as the UI shows them. `Task.due` is either an all-day date ("2026-12-16", from
 * DUE;VALUE=DATE) or a UTC date-time. An all-day date names a calendar day, not an instant:
 * `new Date("2026-12-16")` is UTC midnight, which is still Dec 15 anywhere west of UTC.
 */
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isAllDay(due: string): boolean {
  return DATE_ONLY.test(due);
}

/** The local Date to display: midnight local time for an all-day date, the instant otherwise. */
export function dueDate(due: string): Date {
  const m = DATE_ONLY.exec(due);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(due);
}

/** Overdue like Reminders: an all-day task is overdue from the next day on, a timed one from its time. */
export function isOverdue(due: string, now: Date): boolean {
  const d = dueDate(due);
  if (isAllDay(due)) return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1) <= now;
  return d <= now;
}

// Like recurrence advancement, this edit intent travels with the immutable task
// until serialization. A subsequent change to a different instant invalidates it.
export const movedDue = Symbol('movedDue');
export type DayMovedTask = Task & { [movedDue]?: string };

/** Multi-select Date with Time off uses the clock shown in the device calendar. */
export function selectionDue(current: string | undefined, day: string): string {
  if (!current || isAllDay(current)) return day;
  const old = dueDate(current);
  const [year, month, date] = day.split('-').map(Number);
  if (old.getFullYear() === year && old.getMonth() === month - 1 && old.getDate() === date)
    return current; // In a fall-back overlap even an identical wall clock can name another instant.

  const clock = [old.getHours(), old.getMinutes(), old.getSeconds(), old.getMilliseconds()] as const;
  const next = new Date(year, month - 1, date, ...clock);
  // Date shifts a nonexistent time by the gap length. Find the first instant
  // after the transition, so e.g. 02:30:37 becomes 03:00:00, not 03:30:37.
  const requested = Date.UTC(year, month - 1, date, ...clock);
  const offset = next.getTimezoneOffset();
  const gap = next.getTime() - offset * 60000 - requested;
  let end = next.getTime();
  let start = end - gap;
  while (end - start > 1) {
    const mid = Math.floor((start + end) / 2);
    if (new Date(mid).getTimezoneOffset() === offset) end = mid;
    else start = mid;
  }
  return new Date(end).toISOString();
}
