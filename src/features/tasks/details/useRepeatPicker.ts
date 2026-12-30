import { useState } from 'react';

import type { Recurrence, Weekday } from '../../../model';
import { dayString, dueParts } from './dueLogic';
import {
  clampInterval,
  customRecurrence,
  customRuleOf,
  endOf,
  presetOf,
  recurrenceForPreset,
  REPEAT_PRESETS,
  withEnd,
  type RepeatEnd,
  type RepeatFrequency,
  type RepeatPreset,
} from './repeatLogic';

export const WEEKDAYS: readonly { day: Weekday; label: string; name: string }[] = [
  { day: 'MO', label: 'M', name: 'Monday' },
  { day: 'TU', label: 'T', name: 'Tuesday' },
  { day: 'WE', label: 'W', name: 'Wednesday' },
  { day: 'TH', label: 'T', name: 'Thursday' },
  { day: 'FR', label: 'F', name: 'Friday' },
  { day: 'SA', label: 'S', name: 'Saturday' },
  { day: 'SU', label: 'S', name: 'Sunday' },
];

const UNIT: Record<RepeatFrequency, string> = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' };
export const FREQUENCIES: readonly { value: RepeatFrequency; label: string }[] = [
  { value: 'daily', label: 'Day' },
  { value: 'weekly', label: 'Week' },
  { value: 'monthly', label: 'Month' },
  { value: 'yearly', label: 'Year' },
];

export interface RepeatPickerProps {
  value: Recurrence | undefined;
  due: string | undefined;
  onChange: (recurrence: Recurrence | undefined) => void;
  accent: string;
}

/** Shown for a raw rule the UI cannot express. */
export const FOREIGN_RULE = 'This repeat rule comes from another app and is kept as it is. Choose a preset to replace it.';

/** The preset a rule is shown as, and what choosing another does. */
export function useRepeatPicker({ value, due, onChange }: Omit<RepeatPickerProps, 'accent'>) {
  const [forcedCustom, setForcedCustom] = useState(false);
  const preset = forcedCustom ? 'custom' : presetOf(value, due);
  const rule = value?.kind === 'structured' ? value : undefined;
  const end = endOf(value);

  const choose = (next: RepeatPreset) => {
    setForcedCustom(next === 'custom');
    onChange(recurrenceForPreset(next, value, due));
  };
  return {
    preset, end, choose, label: REPEAT_PRESETS.find(p => p.preset === preset)?.label,
    /** The rule comes from another app: only a preset can replace it. */
    foreign: preset === 'custom' && value?.kind === 'custom',
    /** What the Custom editor edits; undefined: it is hidden. */
    custom: preset === 'custom' ? rule : undefined,
  };
}

/** The Custom editor's values and changes. */
export function customEditor({ rule, due, onChange }: {
  rule: Extract<Recurrence, { kind: 'structured' }>;
  due: string | undefined;
  onChange: (recurrence: Recurrence) => void;
}) {
  const current = customRuleOf(rule, due);
  const set = (patch: Partial<typeof current>) => onChange(customRecurrence({ ...current, ...patch }, rule.end));
  const days = current.weekdays ?? [];
  return {
    frequency: current.frequency,
    interval: current.interval,
    intervalLabel: current.interval === 1 ? `Every ${UNIT[current.frequency]}` : `Every ${current.interval} ${UNIT[current.frequency]}s`,
    days,
    setFrequency: (frequency: RepeatFrequency) =>
      set({ frequency, weekdays: frequency === 'weekly' ? current.weekdays ?? [] : undefined }),
    setInterval: (interval: number) => set({ interval: clampInterval(interval) }),
    toggleDay: (day: Weekday) => set({ weekdays: days.includes(day) ? days.filter((d) => d !== day) : [...days, day] }),
  };
}

type EndKind = RepeatEnd['kind'];

export const END_KINDS: readonly { kind: EndKind; label: string }[] = [
  { kind: 'never', label: 'Never' },
  { kind: 'onDate', label: 'On Date' },
  { kind: 'after', label: 'After' },
];

/** End Repeat's changes. `dueDay` is the earliest end date. */
export function endRepeat({ value, end, due, onChange }: {
  value: Recurrence;
  end: RepeatEnd;
  due: string | undefined;
  onChange: (recurrence: Recurrence | undefined) => void;
}) {
  const dueDay = dueParts(due)?.day ?? dayString(new Date());
  return {
    dueDay,
    pick(kind: EndKind) {
      if (kind === end.kind) return;
      onChange(
        withEnd(
          value,
          kind === 'never' ? { kind } : kind === 'after' ? { kind, count: 5 } : { kind, date: nextMonth(dueDay) },
        ),
      );
    },
    setDate: (date: string) => onChange(withEnd(value, { kind: 'onDate', date })),
    setCount: (count: number) => onChange(withEnd(value, { kind: 'after', count })),
  };
}

/** A day a month after `day` (a sensible default end date). */
function nextMonth(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return dayString(new Date(y, m, d));
}
