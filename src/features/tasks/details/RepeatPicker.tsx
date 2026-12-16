import { Button, DatePicker, HStack, Picker, Section, Stepper, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  controlSize,
  datePickerStyle,
  font,
  pickerStyle,
  tag,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import type { Recurrence, Weekday } from '../../../model';
import { secondaryText } from '../../../ui/theme';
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

const WEEKDAYS: readonly { day: Weekday; label: string; name: string }[] = [
  { day: 'MO', label: 'M', name: 'Monday' },
  { day: 'TU', label: 'T', name: 'Tuesday' },
  { day: 'WE', label: 'W', name: 'Wednesday' },
  { day: 'TH', label: 'T', name: 'Thursday' },
  { day: 'FR', label: 'F', name: 'Friday' },
  { day: 'SA', label: 'S', name: 'Saturday' },
  { day: 'SU', label: 'S', name: 'Sunday' },
];

const UNIT: Record<RepeatFrequency, string> = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' };
const FREQUENCIES: readonly { value: RepeatFrequency; label: string }[] = [
  { value: 'daily', label: 'Day' },
  { value: 'weekly', label: 'Week' },
  { value: 'monthly', label: 'Month' },
  { value: 'yearly', label: 'Year' },
];

/**
 * Repeat (shown only when a date is set): the presets, Custom… (frequency, interval, weekdays for
 * weekly) and End Repeat. `value` is the task's `Recurrence`; a raw rule the UI cannot express is
 * shown as "Custom…" and kept until another choice replaces it. `due` anchors "weekly on the
 * due weekday" and the earliest end date.
 */
export function RepeatPicker({
  value,
  due,
  onChange,
  accent,
}: {
  value: Recurrence | undefined;
  due: string | undefined;
  onChange: (recurrence: Recurrence | undefined) => void;
  accent: string;
}) {
  const [forcedCustom, setForcedCustom] = useState(false);
  const preset = forcedCustom ? 'custom' : presetOf(value, due);
  const rule = value?.kind === 'structured' ? value : undefined;
  const end = endOf(value);

  const choose = (next: RepeatPreset) => {
    setForcedCustom(next === 'custom');
    onChange(recurrenceForPreset(next, value, due));
  };

  return (
    <Section>
      <Picker
        testID="repeat-picker"
        label="Repeat"
        selection={preset}
        onSelectionChange={(selection: RepeatPreset) => choose(selection)}
        modifiers={[pickerStyle('menu'), tint(accent), accessibilityLabel('Repeat')]}>
        {REPEAT_PRESETS.map((p) => (
          <Text key={p.preset} modifiers={[tag(p.preset)]}>
            {p.label}
          </Text>
        ))}
      </Picker>
      {preset === 'custom' && value?.kind === 'custom' ? (
        <Text modifiers={[font({ size: 13 }), secondaryText]}>
          This repeat rule comes from another app and is kept as it is. Choose a preset to replace it.
        </Text>
      ) : null}
      {preset === 'custom' && rule ? <CustomEditor rule={rule} due={due} accent={accent} onChange={onChange} /> : null}
      {end ? <EndRepeat value={value} end={end} due={due} accent={accent} onChange={onChange} /> : null}
    </Section>
  );
}

function CustomEditor({
  rule,
  due,
  accent,
  onChange,
}: {
  rule: Extract<Recurrence, { kind: 'structured' }>;
  due: string | undefined;
  accent: string;
  onChange: (recurrence: Recurrence) => void;
}) {
  const current = customRuleOf(rule, due);
  const set = (patch: Partial<typeof current>) => onChange(customRecurrence({ ...current, ...patch }, rule.end));
  const days = current.weekdays ?? [];
  return (
    <>
      <Picker
        testID="repeat-frequency"
        label="Frequency"
        selection={current.frequency}
        onSelectionChange={(frequency: RepeatFrequency) =>
          set({ frequency, weekdays: frequency === 'weekly' ? current.weekdays ?? [] : undefined })
        }
        modifiers={[pickerStyle('segmented'), accessibilityLabel('Frequency')]}>
        {FREQUENCIES.map((f) => (
          <Text key={f.value} modifiers={[tag(f.value)]}>
            {f.label}
          </Text>
        ))}
      </Picker>
      <Stepper
        testID="repeat-interval"
        label={current.interval === 1 ? `Every ${UNIT[current.frequency]}` : `Every ${current.interval} ${UNIT[current.frequency]}s`}
        value={current.interval}
        min={1}
        max={99}
        step={1}
        onValueChange={(interval) => set({ interval: clampInterval(interval) })}
        modifiers={[accessibilityLabel('Repeat interval')]}
      />
      {current.frequency === 'weekly' ? (
        <HStack spacing={4}>
          {WEEKDAYS.map(({ day, label, name }) => {
            const on = days.includes(day);
            return (
              <Button
                key={day}
                testID={`repeat-day-${day}`}
                label={label}
                onPress={() => set({ weekdays: on ? days.filter((d) => d !== day) : [...days, day] })}
                modifiers={[
                  buttonStyle(on ? 'borderedProminent' : 'bordered'),
                  controlSize('mini'),
                  tint(accent),
                  accessibilityLabel(`${name}, ${on ? 'on' : 'off'}`),
                ]}
              />
            );
          })}
        </HStack>
      ) : null}
    </>
  );
}

type EndKind = RepeatEnd['kind'];

function EndRepeat({
  value,
  end,
  due,
  accent,
  onChange,
}: {
  value: Recurrence | undefined;
  end: RepeatEnd;
  due: string | undefined;
  accent: string;
  onChange: (recurrence: Recurrence | undefined) => void;
}) {
  if (!value) return null;
  const dueDay = dueParts(due)?.day ?? dayString(new Date());
  const pick = (kind: EndKind) => {
    if (kind === end.kind) return;
    onChange(
      withEnd(
        value,
        kind === 'never' ? { kind } : kind === 'after' ? { kind, count: 5 } : { kind, date: nextMonth(dueDay) },
      ),
    );
  };
  return (
    <>
      <Picker
        testID="end-repeat-picker"
        label="End Repeat"
        selection={end.kind}
        onSelectionChange={(kind: EndKind) => pick(kind)}
        modifiers={[pickerStyle('menu'), tint(accent), accessibilityLabel('End Repeat')]}>
        <Text modifiers={[tag('never')]}>Never</Text>
        <Text modifiers={[tag('onDate')]}>On Date</Text>
        <Text modifiers={[tag('after')]}>After</Text>
      </Picker>
      {end.kind === 'onDate' ? (
        <DatePicker
          testID="end-repeat-date"
          title="End Date"
          selection={new Date(end.date + 'T00:00:00')}
          range={{ start: new Date(dueDay + 'T00:00:00') }}
          displayedComponents={['date']}
          onDateChange={(d) => onChange(withEnd(value, { kind: 'onDate', date: dayString(d) }))}
          modifiers={[datePickerStyle('compact'), tint(accent)]}
        />
      ) : null}
      {end.kind === 'after' ? (
        <Stepper
          testID="end-repeat-count"
          label={end.count === 1 ? 'After 1 time' : `After ${end.count} times`}
          value={end.count}
          min={1}
          max={999}
          step={1}
          onValueChange={(count) => onChange(withEnd(value, { kind: 'after', count }))}
          modifiers={[accessibilityLabel('Number of repeats')]}
        />
      ) : null}
    </>
  );
}

/** A day a month after `day` (a sensible default end date). */
function nextMonth(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return dayString(new Date(y, m, d));
}

