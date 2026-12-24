import { Button, DatePicker, HStack, Label, Menu, Section, Spacer, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  controlSize,
  datePickerStyle,
  font,
  foregroundStyle,
  disabled,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import type { Recurrence, Weekday } from '../../../model';
import { rowChrome, rowHitShape, secondaryText } from '../../../ui/theme';
import { dayString, dueParts } from './dueLogic';
import {
  clampInterval,
  customRecurrence,
  customRuleOf,
  endLabel,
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
      <Menu modifiers={[...rowChrome(10), tint(accent)]} label={
        <HStack modifiers={[rowHitShape()]} testID="repeat-picker"><RowLabel title="Repeat" icon="repeat" /><Spacer />
          <Text>{REPEAT_PRESETS.find(p => p.preset === preset)?.label}</Text>
        </HStack>
      }>
        {REPEAT_PRESETS.map(p => (
          <Button key={p.preset} testID={`repeat-option-${p.preset}`} label={p.label}
            systemImage={preset === p.preset ? 'checkmark' : undefined}
            modifiers={[accessibilityLabel(p.label)]} onPress={() => choose(p.preset)} />
        ))}
      </Menu>
      {preset === 'custom' && value?.kind === 'custom' ? (
        <Text modifiers={[...rowChrome(10), font({ size: 13 }), secondaryText]}>
          This repeat rule comes from another app and is kept as it is. Choose a preset to replace it.
        </Text>
      ) : null}
      {preset === 'custom' && rule ? <CustomEditor rule={rule} due={due} accent={accent} onChange={onChange} /> : null}
      {end ? <EndRepeat value={value} end={end} due={due} accent={accent} onChange={onChange} /> : null}
    </Section>
  );
}

/**
 * A menu row's label, like the Date and Time rows: the Menu's tint colours the icon and the value,
 * while the title stays primary instead of taking the tint.
 */
function RowLabel({ title, icon }: { title: string; icon: 'repeat' | 'calendar.badge.checkmark' }) {
  return (
    <Label title={title} systemImage={icon}>
      <Text modifiers={[foregroundStyle('primary')]}>{title}</Text>
    </Label>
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
      <HStack spacing={4} modifiers={rowChrome(10)}>
        {FREQUENCIES.map(({ value: frequency, label }) => (
          <Button key={frequency} testID={`repeat-frequency-${frequency}`} label={label}
            onPress={() => set({ frequency, weekdays: frequency === 'weekly' ? current.weekdays ?? [] : undefined })}
            modifiers={[buttonStyle(current.frequency === frequency ? 'borderedProminent' : 'bordered'),
              controlSize('small'), accessibilityLabel(`Frequency: ${label}`)]} />
        ))}
      </HStack>
      <CountButtons
        testID="repeat-interval"
        label={current.interval === 1 ? `Every ${UNIT[current.frequency]}` : `Every ${current.interval} ${UNIT[current.frequency]}s`}
        value={current.interval}
        max={99}
        onValueChange={(interval) => set({ interval: clampInterval(interval) })}
      />
      {current.frequency === 'weekly' ? (
        <HStack spacing={4} modifiers={rowChrome(10)}>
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
      <Menu modifiers={[...rowChrome(10), tint(accent)]} label={
        <HStack modifiers={[rowHitShape()]} testID="end-repeat-picker">
          <RowLabel title="End Repeat" icon="calendar.badge.checkmark" /><Spacer /><Text>{endLabel(end)}</Text>
        </HStack>
      }>
        {(['never', 'onDate', 'after'] as const).map(kind => {
          const label = kind === 'never' ? 'Never' : kind === 'onDate' ? 'On Date' : 'After';
          return <Button key={kind} testID={`end-repeat-option-${kind}`} label={label}
            systemImage={kind === end.kind ? 'checkmark' : undefined}
            modifiers={[accessibilityLabel(label)]} onPress={() => pick(kind)} />;
        })}
      </Menu>
      {end.kind === 'onDate' ? (
        <DatePicker
          testID="end-repeat-date"
          title="End Date"
          selection={new Date(end.date + 'T00:00:00')}
          range={{ start: new Date(dueDay + 'T00:00:00') }}
          displayedComponents={['date']}
          onDateChange={(d) => onChange(withEnd(value, { kind: 'onDate', date: dayString(d) }))}
          modifiers={[...rowChrome(10), datePickerStyle('compact'), tint(accent)]}
        />
      ) : null}
      {end.kind === 'after' ? (
        <CountButtons
          testID="end-repeat-count"
          label={end.count === 1 ? 'After 1 time' : `After ${end.count} times`}
          value={end.count}
          max={999}
          onValueChange={(count) => onChange(withEnd(value, { kind: 'after', count }))}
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


function CountButtons({ testID, label, value, max, onValueChange }: {
  testID: string;
  label: string;
  value: number;
  max: number;
  onValueChange: (value: number) => void;
}) {
  return (
    <HStack modifiers={rowChrome(10)}>
      <Text>{label}</Text>
      <Spacer />
      <Button testID={`${testID}-decrement`} label="−" onPress={() => onValueChange(value - 1)}
        modifiers={[buttonStyle('bordered'), disabled(value <= 1), accessibilityLabel(`Decrease, ${label}`)]} />
      <Button testID={`${testID}-increment`} label="+" onPress={() => onValueChange(value + 1)}
        modifiers={[buttonStyle('bordered'), disabled(value >= max), accessibilityLabel(`Increase, ${label}`)]} />
    </HStack>
  );
}
