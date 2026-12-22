import { dueDate, isAllDay } from '../../../model';

/**
 * Pure date/time helpers for the due picker. A due value is the codec's `Task.due`: an all-day
 * `YYYY-MM-DD` (a calendar day) or a UTC instant (a day and a time of day in the local zone).
 * Everything here uses local calendar days; nothing reads the clock (callers pass `now`).
 */

export type QuickPick = 'today' | 'tomorrow' | 'weekend' | 'nextWeek';

/** Reminders' quick picks, in its order. */
export const QUICK_PICKS: readonly { kind: QuickPick; label: string; symbol: string }[] = [
  { kind: 'today', label: 'Today', symbol: 'calendar' },
  { kind: 'tomorrow', label: 'Tomorrow', symbol: 'sunrise.fill' },
  { kind: 'weekend', label: 'This Weekend', symbol: 'sofa.fill' },
  { kind: 'nextWeek', label: 'Next Week', symbol: 'calendar.badge.clock' },
];

const pad = (n: number) => String(n).padStart(2, '0');

/** The local calendar day of a Date as `YYYY-MM-DD`. */
export function dayString(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/**
 * The day a quick pick stands for.
 * - Today / Tomorrow: as named.
 * - This Weekend: the coming Saturday; on Saturday or Sunday the next one.
 * - Next Week: the next Monday after today.
 */
export function quickPickDay(kind: QuickPick, now: Date): string {
  const weekday = now.getDay(); // 0 = Sunday
  switch (kind) {
    case 'today':
      return dayString(now);
    case 'tomorrow':
      return dayString(addDays(now, 1));
    case 'weekend':
      return dayString(addDays(now, weekday === 6 ? 7 : (6 - weekday + 7) % 7 || 7));
    case 'nextWeek':
      return dayString(addDays(now, (8 - weekday) % 7 || 7));
  }
}

export interface DueParts {
  day: string;
  timed: boolean;
  hour?: number;
  minute?: number;
}

/** The local day and time of day of a due value. */
export function dueParts(due: string | undefined): DueParts | undefined {
  if (!due) return undefined;
  if (isAllDay(due)) return { day: due, timed: false };
  const d = dueDate(due);
  if (isNaN(d.getTime())) return undefined;
  return { day: dayString(d), timed: true, hour: d.getHours(), minute: d.getMinutes() };
}


/** The timed value for a local day and time of day (a UTC instant). */
export function setTime(day: string, hour: number, minute: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, hour, minute).toISOString();
}

/** Another day, keeping all-day or the time of day. */
export function setDay(current: string | undefined, day: string): string {
  const parts = dueParts(current);
  return parts?.timed ? setTime(day, parts.hour ?? 0, parts.minute ?? 0) : day;
}

/**
 * Time on: the next full hour when the day is today and it is still ahead, otherwise 09:00.
 * Time off: back to the all-day date.
 */
export function toggleTime(current: string | undefined, on: boolean, now: Date): string | undefined {
  const parts = dueParts(current);
  if (!parts) return current;
  if (!on) return parts.day;
  if (parts.timed) return current;
  const nextHour = now.getHours() + 1;
  if (parts.day === dayString(now) && nextHour <= 23) return setTime(parts.day, nextHour, 0);
  return setTime(parts.day, 9, 0);
}

/** The Date the pickers show for a due value (`fallback` when there is none). */
export function pickerDate(due: string | undefined, fallback: Date): Date {
  return due ? dueDate(due) : fallback;
}

/**
 * The blue subtitles of the Date and Time rows, like Reminders: the date in full ("Monday,
 * 1 March 2027" in the given or device locale) and, for a timed due, the time of day.
 */
export function dueSubtitle(due: string | undefined, locale?: string): { date?: string; time?: string } {
  if (!due) return {};
  const d = dueDate(due);
  if (isNaN(d.getTime())) return {};
  const date = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
  if (isAllDay(due)) return { date };
  return { date, time: new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(d) };
}
