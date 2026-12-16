import { isAllDay, dueDate, type Recurrence, type Weekday } from '../../../model';

/**
 * Pure mapping between the Repeat picker's choices and the model's `Recurrence`. The model keeps
 * the original RRULE text (`raw`) until the rule is edited; every function here returns the
 * *same object* when the user's choice does not change the rule, so an unchanged rule is written
 * back byte for byte, and a rule the UI cannot express is shown as Custom and kept.
 */

export type RepeatPreset =
  | 'never' | 'daily' | 'weekdays' | 'weekly' | 'biweekly' | 'monthly' | 'every3Months' | 'every6Months'
  | 'yearly' | 'custom';

export const REPEAT_PRESETS: readonly { preset: RepeatPreset; label: string }[] = [
  { preset: 'never', label: 'Never' },
  { preset: 'daily', label: 'Daily' },
  { preset: 'weekdays', label: 'Weekdays' },
  { preset: 'weekly', label: 'Weekly' },
  { preset: 'biweekly', label: 'Biweekly' },
  { preset: 'monthly', label: 'Monthly' },
  { preset: 'every3Months', label: 'Every 3 Months' },
  { preset: 'every6Months', label: 'Every 6 Months' },
  { preset: 'yearly', label: 'Yearly' },
  { preset: 'custom', label: 'Custom…' },
];

type Structured = Extract<Recurrence, { kind: 'structured' }>;
export type RepeatEnd = Structured['end'];
export type RepeatFrequency = Structured['frequency'];

const WEEK: readonly Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const WORKDAYS: readonly Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR'];
const JS_WEEKDAY: readonly Weekday[] = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

const sortWeekdays = (days: readonly Weekday[]) =>
  WEEK.filter((d) => days.includes(d));

const sameDays = (a: readonly Weekday[], b: readonly Weekday[]) =>
  a.length === b.length && a.every((d) => b.includes(d));

/** The weekday (MO..SU) of a due value, if any. */
export function weekdayOf(due: string | undefined): Weekday | undefined {
  if (!due) return undefined;
  const d = dueDate(due);
  return isNaN(d.getTime()) ? undefined : JS_WEEKDAY[d.getDay()];
}

/** Which preset a rule is (the end is ignored). Anything else is `custom`. */
export function presetOf(r: Recurrence | undefined, due?: string): RepeatPreset {
  if (!r) return 'never';
  if (r.kind === 'custom') return 'custom';
  const { interval } = r;
  if (r.frequency === 'daily') return interval === 1 ? 'daily' : 'custom';
  if (r.frequency === 'yearly') return interval === 1 ? 'yearly' : 'custom';
  if (r.frequency === 'monthly') {
    return interval === 1 ? 'monthly' : interval === 3 ? 'every3Months' : interval === 6 ? 'every6Months' : 'custom';
  }
  const days = ('weekdays' in r ? r.weekdays : undefined) ?? [];
  if (!days.length || (days.length === 1 && days[0] === weekdayOf(due))) {
    return interval === 1 ? 'weekly' : interval === 2 ? 'biweekly' : 'custom';
  }
  return interval === 1 && sameDays(days, WORKDAYS) ? 'weekdays' : 'custom';
}

const endEquals = (a: RepeatEnd, b: RepeatEnd) =>
  a.kind === b.kind &&
  (a.kind !== 'after' || a.count === (b as typeof a).count) &&
  (a.kind !== 'onDate' || a.date === (b as typeof a).date);

/** The end of a rule; `undefined` for a raw rule the UI cannot express (no End Repeat control). */
export function endOf(r: Recurrence | undefined): RepeatEnd | undefined {
  if (!r) return { kind: 'never' };
  return r.kind === 'structured' ? r.end : undefined;
}

function structured(
  shape: { frequency: RepeatFrequency; interval: number; weekdays?: readonly Weekday[] },
  end: RepeatEnd,
): Structured {
  const common = { kind: 'structured' as const, interval: shape.interval, end };
  return shape.frequency === 'weekly'
    ? { ...common, frequency: 'weekly', ...(shape.weekdays?.length ? { weekdays: sortWeekdays(shape.weekdays) } : {}) }
    : { ...common, frequency: shape.frequency };
}

const PRESET_SHAPES: Record<Exclude<RepeatPreset, 'never' | 'custom'>, Parameters<typeof structured>[0]> = {
  daily: { frequency: 'daily', interval: 1 },
  weekdays: { frequency: 'weekly', interval: 1, weekdays: WORKDAYS },
  weekly: { frequency: 'weekly', interval: 1 },
  biweekly: { frequency: 'weekly', interval: 2 },
  monthly: { frequency: 'monthly', interval: 1 },
  every3Months: { frequency: 'monthly', interval: 3 },
  every6Months: { frequency: 'monthly', interval: 6 },
  yearly: { frequency: 'yearly', interval: 1 },
};

/**
 * The rule after choosing a preset. Choosing what the rule already is returns it unchanged. The
 * end carries over between structured rules. `custom` keeps the current rule (the editor refines
 * it) or starts at "every 2 days".
 */
export function recurrenceForPreset(preset: RepeatPreset, prev: Recurrence | undefined, due?: string): Recurrence | undefined {
  if (preset === 'never') return undefined;
  if (presetOf(prev, due) === preset) return prev;
  if (preset === 'custom') return prev ?? structured({ frequency: 'daily', interval: 2 }, { kind: 'never' });
  const end = prev?.kind === 'structured' ? prev.end : { kind: 'never' as const };
  return structured(PRESET_SHAPES[preset], end);
}

export interface CustomRule {
  frequency: RepeatFrequency;
  interval: number;
  weekdays?: readonly Weekday[];
}

export const clampInterval = (n: number) => Math.min(99, Math.max(1, Math.round(Number.isFinite(n) ? n : 1)));

/** A rule from the Custom editor (weekdays only apply to weekly). */
export function customRecurrence(rule: CustomRule, end: RepeatEnd): Structured {
  return structured({ ...rule, interval: clampInterval(rule.interval) }, normalizeEnd(end));
}

/** The editor's current values for a rule (defaults for a new one). */
export function customRuleOf(r: Recurrence | undefined, due?: string): CustomRule {
  if (r?.kind === 'structured') {
    return {
      frequency: r.frequency,
      interval: r.interval,
      weekdays: r.frequency === 'weekly' ? r.weekdays ?? defaultWeekdays(due) : undefined,
    };
  }
  return { frequency: 'daily', interval: 1 };
}

function defaultWeekdays(due: string | undefined): Weekday[] {
  const day = weekdayOf(due);
  return day ? [day] : [];
}

function normalizeEnd(end: RepeatEnd): RepeatEnd {
  return end.kind === 'after' ? { kind: 'after', count: Math.max(1, Math.round(end.count) || 1) } : end;
}

/** Sets the end. A raw rule the UI cannot express is kept as it is; no rule has no end. */
export function withEnd(r: Recurrence | undefined, end: RepeatEnd): Recurrence | undefined {
  if (r?.kind !== 'structured') return r;
  const next = normalizeEnd(end);
  if (endEquals(r.end, next)) return r;
  // The original text no longer describes the rule.
  return { ...r, raw: undefined, end: next };
}

/**
 * D1 carry-over. A rule's end date is written as a DATE for an all-day task and as the UTC end of
 * the local day for a timed one. When the time is toggled the old `raw` text would keep the old
 * form (and end the series one occurrence early), so it is dropped and the rule is written again
 * in the form that matches the new due.
 */
export function retargetRecurrence(
  r: Recurrence | undefined,
  before: string | undefined,
  after: string | undefined,
): Recurrence | undefined {
  if (r?.kind !== 'structured' || r.end.kind !== 'onDate' || !before || !after) return r;
  if (isAllDay(before) === isAllDay(after)) return r;
  return { ...r, raw: undefined };
}

export function repeatLabel(r: Recurrence | undefined, due?: string): string {
  const preset = presetOf(r, due);
  return REPEAT_PRESETS.find((p) => p.preset === preset)?.label ?? 'Custom…';
}

export function endLabel(end: RepeatEnd | undefined): string {
  if (!end || end.kind === 'never') return 'Never';
  return end.kind === 'after' ? (end.count === 1 ? 'After 1 time' : `After ${end.count} times`) : `On ${end.date}`;
}
