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
