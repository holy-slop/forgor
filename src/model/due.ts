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
export const dueZone = Symbol('dueZone');
// Represent wall fields as UTC milliseconds for arithmetic independent of the device.
export type ZoneClock = (instant: number) => number;
export type DayMovedTask = Task & {
  [movedDue]?: string;
  [dueZone]?: { due: string; clock: ZoneClock };
};

// RFC 5545 §3.3.5: try the pre-transition offset first in a repeated hour.
// In a gap, reads use that offset and picker edits advance to the first valid time.
export function resolveWall(clock: ZoneClock, wall: number, picker = false) {
  const day = 86400000;
  const candidate = (sample: number) => wall - (clock(sample) - sample);
  let end = candidate(wall - day);
  if (clock(end) === wall) return end;
  let start = candidate(wall + day);
  if (clock(start) === wall) return start;
  if (picker) {
    while (end - start > 1000) {
      const mid = start + Math.floor((end - start) / 2000) * 1000;
      if (clock(mid) < wall) start = mid;
      else end = mid;
    }
  }
  return end;
}

/** Time off keeps the source TZID clock, otherwise the device clock. */
export function selectionDue(task: DayMovedTask, day: string): string {
  const current = task.due;
  if (!current || isAllDay(current)) return day;
  const old = dueDate(current);
  const [year, month, date] = day.split('-').map(Number);
  if (old.getFullYear() === year && old.getMonth() === month - 1 && old.getDate() === date)
    return current; // In a fall-back overlap even an identical wall clock can name another instant.

  const zone = task[dueZone];
  if (zone && (zone.due === current || task[movedDue] === current)) {
    const wall = new Date(zone.clock(old.getTime()));
    wall.setUTCFullYear(year, month - 1, date);
    return new Date(resolveWall(zone.clock, wall.getTime(), true)).toISOString();
  }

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
