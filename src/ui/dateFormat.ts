import { dueDate, isAllDay, localDayOf, shiftDay } from '../model';
import { hourCycle } from './hourCycle';

/**
 * Local date and time formatting shared by the screens (`Intl`, device locale unless given). Pure:
 * nothing reads the clock (callers pass `now` or `today`). The wording of a screen ("Overdue",
 * "Board · ...") stays with the screen; the day names and the Intl shapes live here.
 */

export type DayStyle = 'weekday' | 'short' | 'shortYear' | 'full';

const DAY_OPTIONS: Record<DayStyle, Intl.DateTimeFormatOptions> = {
  weekday: { weekday: 'long' },
  short: { month: 'short', day: 'numeric' },
  shortYear: { month: 'short', day: 'numeric', year: 'numeric' },
  full: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
};

const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };

/** "Today" or "Tomorrow" for those days (`YYYY-MM-DD`), otherwise undefined. */
export function relativeDayName(day: string, today: string): 'Today' | 'Tomorrow' | undefined {
  if (day === today) return 'Today';
  if (day === shiftDay(today, 1)) return 'Tomorrow';
  return undefined;
}

/** Local noon of a calendar day (`YYYY-MM-DD`), built from its parts (never parsed, which would be UTC). */
export function dayNoon(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
}

/** A calendar day (`YYYY-MM-DD`) in the given style; read at local noon so no zone moves it. */
export function formatDay(day: string, style: DayStyle, locale?: string): string {
  return dayNoon(day).toLocaleDateString(locale, DAY_OPTIONS[style]);
}

/** The local time of day of a due instant. */
export function formatTime(instant: string, locale?: string): string {
  const cycle = hourCycle();
  return dueDate(instant).toLocaleTimeString(locale, cycle ? { ...TIME_OPTIONS, hourCycle: cycle } : TIME_OPTIONS);
}

/** A due value as Reminders words it: "Today", "Tomorrow", a weekday within a week, or a date; plus the time when timed. */
export function formatDue(due: string, now: Date = new Date(), locale?: string): string {
  const d = dueDate(due);
  const day = localDayOf(d);
  const today = localDayOf(now);
  const label =
    relativeDayName(day, today) ??
    (d > now && d < new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7)
      ? formatDay(day, 'weekday', locale)
      : formatDay(day, d.getFullYear() === now.getFullYear() ? 'short' : 'shortYear', locale));
  return isAllDay(due) ? label : label + ' ' + formatTime(due, locale);
}
