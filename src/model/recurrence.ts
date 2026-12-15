import ICAL from 'ical.js';
import { dueDate, isAllDay } from './due';
import type { Recurrence, Task, Weekday } from './types';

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
    if (!/^\d{8}$/.test(fields.UNTIL)) return custom;
    end = { kind: 'onDate', date: fields.UNTIL.replace(/(....)(..)(..)/, '$1-$2-$3') };
  }
  const common = { kind: 'structured' as const, raw, interval, end };
  if (!fields.BYDAY) return { ...common, frequency };
  const weekdays = fields.BYDAY.split(',');
  if (frequency !== 'weekly' || weekdays.some(d => !/^(MO|TU|WE|TH|FR|SA|SU)$/.test(d))) return custom;
  return { ...common, frequency, weekdays: weekdays as Weekday[] };
}

function canonical(r: Recurrence): string {
  if (r.kind === 'custom') return r.raw;
  const parts = ['FREQ=' + r.frequency.toUpperCase()];
  if (r.interval !== 1) parts.push('INTERVAL=' + r.interval);
  if (r.frequency === 'weekly' && r.weekdays?.length) parts.push('BYDAY=' + r.weekdays.join(','));
  if (r.end.kind === 'after') parts.push('COUNT=' + r.end.count);
  if (r.end.kind === 'onDate') parts.push('UNTIL=' + r.end.date.replace(/-/g, ''));
  return parts.join(';');
}

export function ruleValue(r?: Recurrence) {
  if (!r) return undefined;
  const value = canonical(r);
  return r.raw && canonical(parseRule(r.raw)) === value ? r.raw : value;
}

// All-day spans count calendar days, timed spans count elapsed milliseconds.
function shift(value: string, from: string, to: string) {
  const date = new Date(Date.parse(value) + Date.parse(to) - Date.parse(from));
  return isAllDay(value) ? date.toISOString().slice(0, 10) : date.toISOString();
}

function localDay(d: Date) {
  return ICAL.Time.fromJSDate(d, false).toString().slice(0, 10);
}

export function normalizeDates(base: Task, next: Task, nowIso: string, toggleBoth = false): Task {
  let { due, start, recurrence } = next;
  if (!due && !start) {
    if (base.start || base.due) recurrence = undefined;
    else if (recurrence && ruleValue(recurrence) !== ruleValue(base.recurrence)) start = nowIso;
  } else if (due && start && (due !== base.due || start !== base.start)) {
    const movingDue = due !== base.due;
    const day = isAllDay(movingDue ? due : start);
    const convert = (s: string) => day === isAllDay(s) ? s :
      day ? localDay(dueDate(s)) : dueDate(s).toISOString();
    const previous = movingDue ? base.due : base.start;
    if ((toggleBoth && previous && day !== isAllDay(previous)) || dueDate(start) > dueDate(due)) {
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
  return { ...next, due, start, recurrence };
}

// Carry completion intent through immutable edits. A manual date change must retain partial progress.
export const advancedTo = Symbol('advancedTo');
export type AdvancedTask = Task & { [advancedTo]?: string };

export function advance(task: Task): AdvancedTask | undefined {
  const instance = task.due ?? task.start;
  const raw = ruleValue(task.recurrence);
  if (!instance || !raw) return;
  const rule = ICAL.Recur.fromString(raw);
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
  if (until && (until.isDate ? date > until.toString() : candidate.toJSDate() > until.toJSDate())) return;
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
