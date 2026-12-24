import { isAllDay } from './due';

/** Time zones, local days and due-date classification for the smart lists. Pure: the clock comes in through `QueryContext`. */

/** A local calendar date and wall-clock time. `month` is 1-12. */
export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export interface QueryTimeZone {
  parts(instant: Date): LocalParts;
}

export interface QueryContext {
  now: Date;
  /** Defaults to the device's time zone. */
  timeZone?: QueryTimeZone;
}

export interface DueInfo {
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  allDay: boolean;
  /** Like Reminders: an all-day item from the next day on, a timed one from its time. */
  overdue: boolean;
  /** Timed only: local minutes after midnight. */
  minutes?: number;
  /** Timed only: epoch milliseconds. */
  instant?: number;
}

// -- time zones and days -------------------------------------------------------------------------

export const deviceTimeZone: QueryTimeZone = {
  parts: (d) => ({
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    hour: d.getHours(),
    minute: d.getMinutes(),
  }),
};

/** A zone with a constant UTC offset in minutes (east positive). */
export function fixedOffsetTimeZone(offsetMinutes: number): QueryTimeZone {
  return {
    parts(instant) {
      const d = new Date(instant.getTime() + offsetMinutes * 60_000);
      return {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth() + 1,
        day: d.getUTCDate(),
        hour: d.getUTCHours(),
        minute: d.getUTCMinutes(),
      };
    },
  };
}

/** An IANA zone through Intl (Node and tests; the app uses `deviceTimeZone`). */
export function ianaTimeZone(name: string): QueryTimeZone {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: name,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  });
  return {
    parts(instant) {
      const out: Record<string, number> = {};
      for (const p of format.formatToParts(instant)) {
        if (p.type !== 'literal') out[p.type] = Number(p.value);
      }
      return { year: out.year, month: out.month, day: out.day, hour: out.hour % 24, minute: out.minute };
    },
  };
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

export function dayOf(p: Pick<LocalParts, 'year' | 'month' | 'day'>): string {
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** The local calendar day (YYYY-MM-DD) of an instant. */
export function localDayOf(instant: Date, zone: QueryTimeZone = deviceTimeZone): string {
  return dayOf(zone.parts(instant));
}

/** Calendar arithmetic on YYYY-MM-DD (no time zone involved). */
export function shiftDay(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return dayOf({ year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() });
}

export const zoneOf = (ctx: QueryContext) => ctx.timeZone ?? deviceTimeZone;
export const todayOf = (ctx: QueryContext) => localDayOf(ctx.now, zoneOf(ctx));

function timedInfo(instant: number, ctx: QueryContext, p: LocalParts): DueInfo {
  return {
    day: dayOf(p),
    allDay: false,
    overdue: instant <= ctx.now.getTime(),
    minutes: p.hour * 60 + p.minute,
    instant,
  };
}

/** Day, kind and overdue state of a task's `due` (YYYY-MM-DD or an ISO instant). */
export function taskDueInfo(due: string, ctx: QueryContext): DueInfo | undefined {
  if (isAllDay(due)) return { day: due, allDay: true, overdue: due < todayOf(ctx) };
  const instant = Date.parse(due);
  if (Number.isNaN(instant)) return undefined;
  return timedInfo(instant, ctx, zoneOf(ctx).parts(new Date(instant)));
}

/**
 * Deck has no all-day dues: the web UI stores a date-only choice as local end of day, so a due
 * at local 23:59 counts as date-only on that day (docs/nextcloud-api.md Part D). A due already in the task format
 * (YYYY-MM-DD, how src/data/deck maps such dues) is all-day as it is.
 */
export function deckDueInfo(due: string, ctx: QueryContext): DueInfo | undefined {
  if (isAllDay(due)) return taskDueInfo(due, ctx);
  const instant = Date.parse(due);
  if (Number.isNaN(instant)) return undefined;
  const p = zoneOf(ctx).parts(new Date(instant));
  if (p.hour === 23 && p.minute === 59) {
    const day = dayOf(p);
    return { day, allDay: true, overdue: day < todayOf(ctx) };
  }
  return timedInfo(instant, ctx, p);
}
