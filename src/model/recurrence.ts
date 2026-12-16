import ICAL from 'ical.js';
import { dueDate, isAllDay } from './due';
import type { Recurrence, Task, Weekday } from './types';

// ical.js only recognizes an uppercase UTC designator when it parses UNTIL.
export function normalizeUntilUtc(raw: string): string {
  return raw.replace(/(^|;)(UNTIL=\d{8}T\d{6})z(?=;|$)/gi, '$1$2Z');
}

export function parseRule(raw: string): Recurrence {
  const custom: Recurrence = { kind: 'custom', raw };
  const parts = raw.toUpperCase().split(';');
  const fields: Record<string, string> = Object.fromEntries(parts.map(p => p.split('=')));
  if (Object.keys(fields).length !== parts.length ||
      parts.some(p => !/^(FREQ|INTERVAL|COUNT|UNTIL|BYDAY)=[^=]+$/.test(p))) return custom;
  const frequency = fields.FREQ?.toLowerCase();
  if (frequency !== 'daily' && frequency !== 'weekly' && frequency !== 'monthly' && frequency !== 'yearly') return custom;
  const interval = Number(fields.INTERVAL ?? 1);
  if (!Number.isInteger(interval) || interval < 1 || (fields.COUNT && fields.UNTIL)) return custom;
  let end: Extract<Recurrence, { kind: 'structured' }>['end'] = { kind: 'never' };
  if (fields.COUNT) {
    const count = Number(fields.COUNT);
    if (!Number.isInteger(count) || count < 1) return custom;
    end = { kind: 'after', count };
  }
  if (fields.UNTIL) {
    const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/.exec(fields.UNTIL);
    if (!match) return custom;
    const [, year, month, day, hour, minute, second] = match;
    let date = [year, month, day].join('-');
    if (hour) {
      const instant = new Date(date + 'T' + [hour, minute, second].join(':') + 'Z');
      if (isNaN(instant.getTime())) return custom;
      date = localDay(instant);
    }
    end = { kind: 'onDate', date };
  }
  const common = { kind: 'structured' as const, raw, interval, end };
  if (!fields.BYDAY) return { ...common, frequency };
  const weekdays = fields.BYDAY.split(',');
  if (frequency !== 'weekly' || weekdays.some(d => !/^(MO|TU|WE|TH|FR|SA|SU)$/.test(d))) return custom;
  return { ...common, frequency, weekdays: weekdays as Weekday[] };
}

function canonical(r: Recurrence, allDay: boolean): string {
  if (r.kind === 'custom') return r.raw;
  const parts = ['FREQ=' + r.frequency.toUpperCase()];
  if (r.interval !== 1) parts.push('INTERVAL=' + r.interval);
  if (r.frequency === 'weekly' && r.weekdays?.length) parts.push('BYDAY=' + r.weekdays.join(','));
  if (r.end.kind === 'after') parts.push('COUNT=' + r.end.count);
  if (r.end.kind === 'onDate') {
    const until = allDay ? r.end.date.replace(/-/g, '')
      : ICAL.Time.fromJSDate(new Date(r.end.date + 'T23:59:59'), true).toICALString();
    parts.push('UNTIL=' + until);
  }
  return parts.join(';');
}

export function ruleValue({ recurrence: r, due, start }: Task) {
  const allDay = isAllDay(due ?? start ?? '');
  if (!r) return undefined;
  const value = canonical(r, allDay);
  return r.raw && canonical(parseRule(r.raw), allDay) === value ? r.raw : value;
}

// All-day spans count calendar days, timed spans count elapsed milliseconds.
function shift(value: string, from: string, to: string) {
  if (isAllDay(value)) {
    from = localDay(dueDate(from));
    to = localDay(dueDate(to));
  }
  const date = new Date(Date.parse(value) + Date.parse(to) - Date.parse(from));
  return isAllDay(value) ? date.toISOString().slice(0, 10) : date.toISOString();
}

function localDay(d: Date) {
  return ICAL.Time.fromJSDate(d, false).toString().slice(0, 10);
}

/**
 * Rewrites UNTIL in the form the anchor now has (DATE or UTC date-time), keeping the end day and every other
 * rule part. A stale form would end the series one occurrence early or late (RFC 5545 asks UNTIL to match DTSTART).
 */
function retargetUntil(r: Recurrence | undefined, toAllDay: boolean): Recurrence | undefined {
  const match = r?.raw && /(^|;)UNTIL=(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?(?=;|$)/i.exec(r.raw);
  if (!r || !match) return r;
  const [text, lead, year, month, day, hour, minute, second, utc] = match;
  if (!!hour === !toAllDay) return r;
  let end = `${year}-${month}-${day}`;
  // A floating UNTIL is already a local wall time; only a UTC one needs converting to the local day.
  if (utc) end = localDay(new Date(`${end}T${hour}:${minute}:${second}Z`));
  const until = toAllDay ? end.replace(/-/g, '')
    : ICAL.Time.fromJSDate(new Date(end + 'T23:59:59'), true).toICALString();
  return { ...r, raw: r.raw!.replace(text, `${lead}UNTIL=${until}`) };
}

export function normalizeDates(base: Task, next: Task, nowIso: string, toggleBoth = false): Task {
  let { due, start, recurrence } = next;
  if (!due && !start) {
    if (base.start || base.due) recurrence = undefined;
    else if (recurrence && ruleValue(next) !== ruleValue(base)) start = nowIso;
  } else if (due && start && (due !== base.due || start !== base.start)) {
    const movingDue = due !== base.due;
    const day = isAllDay(movingDue ? due : start);
    const convert = (s: string) => day === isAllDay(s) ? s :
      day ? localDay(dueDate(s)) : dueDate(s).toISOString();
    const previous = movingDue ? base.due : base.start;
    // DUE and DTSTART keep one value type (sabre refuses a mixed pair; the web app converts both):
    // the date that was not edited takes the edited one's form, whatever `previous` was.
    if (isAllDay(due) !== isAllDay(start) || (toggleBoth && previous && day !== isAllDay(previous))) {
      due = convert(due);
      start = convert(start);
    }
    if (dueDate(start) > dueDate(due)) {
      if (movingDue) {
        start = base.due ? shift(start, convert(base.due), due) : due;
        if (dueDate(start) > dueDate(due)) start = due;
      } else {
        due = base.start ? shift(due, convert(base.start), start) : start;
        if (dueDate(due) < dueDate(start)) due = start;
      }
    }
  }
  const before = base.due ?? base.start;
  const after = due ?? start;
  if (before && after && isAllDay(before) !== isAllDay(after)) recurrence = retargetUntil(recurrence, isAllDay(after));
  return { ...next, due, start, recurrence };
}

// Carry completion intent through immutable edits. A manual date change must retain partial progress.
export const advancedTo = Symbol('advancedTo');
export type AdvancedTask = Task & { [advancedTo]?: string };

export function advance(task: Task): AdvancedTask | undefined {
  try {
    return nextOccurrence(task);
  } catch {
    // Invalid external rules can fail during parsing or even midway through iteration.
    return undefined;
  }
}

function nextOccurrence(task: Task): AdvancedTask | undefined {
  const instance = task.due ?? task.start;
  const raw = ruleValue(task);
  if (!instance || !raw) return;
  const rule = ICAL.Recur.fromString(normalizeUntilUtc(raw));
  if (rule.count !== null && rule.count <= 1) return;
  const day = isAllDay(instance);
  const anchor = day ? ICAL.Time.fromDateString(instance) : ICAL.Time.fromJSDate(new Date(instance), false);
  // Compare UNTIL in its own domain after resolving the floating occurrence.
  const until = rule.until;
  rule.until = null;
  const iterator = rule.iterator(anchor);
  const current = anchor.toString().slice(0, 10);
  let candidate = iterator.next();
  while (candidate && candidate.toString().slice(0, 10) <= current) candidate = iterator.next();
  if (!candidate) return;
  const date = candidate.toString().slice(0, 10);
  if (until?.isDate) {
    if (day ? date > until.toString() : date >= until.toString()) return;
  } else if (until && candidate.toJSDate() > until.toJSDate()) return;
  const next = day ? date : candidate.toJSDate().toISOString();
  const recurrence = rule.count
    ? parseRule(raw.replace(/COUNT=\d+/i, 'COUNT=' + (rule.count - 1)))
    : task.recurrence;
  return {
    ...task, recurrence, completedAt: undefined, [advancedTo]: next,
    due: task.due && next,
    start: task.start && (task.due ? shift(task.start, task.due, next) : next),
  };
}
