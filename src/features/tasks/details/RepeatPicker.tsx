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

import type { Recurrence } from '../../../model';
import { rowChrome, rowHitShape, secondaryText } from '../../../ui/theme';
import { dayString } from './dueLogic';
import { endLabel, REPEAT_PRESETS, type RepeatEnd } from './repeatLogic';
import {
  customEditor, END_KINDS, endRepeat, FOREIGN_RULE, FREQUENCIES, useRepeatPicker, WEEKDAYS, type RepeatPickerProps,
} from './useRepeatPicker';

/**
 * Repeat (shown only when a date is set): the presets, Custom… (frequency, interval, weekdays for
 * weekly) and End Repeat. `value` is the task's `Recurrence`; a raw rule the UI cannot express is
 * shown as "Custom…" and kept until another choice replaces it. `due` anchors "weekly on the
 * due weekday" and the earliest end date.
 */
export function RepeatPicker({ value, due, onChange, accent }: RepeatPickerProps) {
  const { preset, end, choose, label, foreign, custom } = useRepeatPicker({ value, due, onChange });

  return (
    <Section>
      <Menu modifiers={[...rowChrome(10), tint(accent)]} label={
        <HStack modifiers={[rowHitShape()]} testID="repeat-picker"><RowLabel title="Repeat" icon="repeat" /><Spacer />
          <Text>{label}</Text>
        </HStack>
      }>
        {REPEAT_PRESETS.map(p => (
          <Button key={p.preset} testID={`repeat-option-${p.preset}`} label={p.label}
            systemImage={preset === p.preset ? 'checkmark' : undefined}
            modifiers={[accessibilityLabel(p.label)]} onPress={() => choose(p.preset)} />
        ))}
      </Menu>
      {foreign ? (
        <Text modifiers={[...rowChrome(10), font({ size: 13 }), secondaryText]}>
          {FOREIGN_RULE}
        </Text>
      ) : null}
      {custom ? <CustomEditor rule={custom} due={due} accent={accent} onChange={onChange} /> : null}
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
  const { frequency: current, interval, intervalLabel, days, setFrequency, setInterval, toggleDay } = customEditor({ rule, due, onChange });
  return (
    <>
      <HStack spacing={4} modifiers={rowChrome(10)}>
        {FREQUENCIES.map(({ value: frequency, label }) => (
          <Button key={frequency} testID={`repeat-frequency-${frequency}`} label={label}
            onPress={() => setFrequency(frequency)}
            modifiers={[buttonStyle(current === frequency ? 'borderedProminent' : 'bordered'),
              controlSize('small'), accessibilityLabel(`Frequency: ${label}`)]} />
        ))}
      </HStack>
      <CountButtons
        testID="repeat-interval"
        label={intervalLabel}
        value={interval}
        max={99}
        onValueChange={setInterval}
      />
      {current === 'weekly' ? (
        <HStack spacing={4} modifiers={rowChrome(10)}>
          {WEEKDAYS.map(({ day, label, name }) => {
            const on = days.includes(day);
            return (
              <Button
                key={day}
                testID={`repeat-day-${day}`}
                label={label}
                onPress={() => toggleDay(day)}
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
  const { dueDay, pick, setDate, setCount } = endRepeat({ value, end, due, onChange });
  return (
    <>
      <Menu modifiers={[...rowChrome(10), tint(accent)]} label={
        <HStack modifiers={[rowHitShape()]} testID="end-repeat-picker">
          <RowLabel title="End Repeat" icon="calendar.badge.checkmark" /><Spacer /><Text>{endLabel(end)}</Text>
        </HStack>
      }>
        {END_KINDS.map(({ kind, label }) => (
          <Button key={kind} testID={`end-repeat-option-${kind}`} label={label}
            systemImage={kind === end.kind ? 'checkmark' : undefined}
            modifiers={[accessibilityLabel(label)]} onPress={() => pick(kind)} />
        ))}
      </Menu>
      {end.kind === 'onDate' ? (
        <DatePicker
          testID="end-repeat-date"
          title="End Date"
          selection={new Date(end.date + 'T00:00:00')}
          range={{ start: new Date(dueDay + 'T00:00:00') }}
          displayedComponents={['date']}
          onDateChange={(d) => setDate(dayString(d))}
          modifiers={[...rowChrome(10), datePickerStyle('compact'), tint(accent)]}
        />
      ) : null}
      {end.kind === 'after' ? (
        <CountButtons
          testID="end-repeat-count"
          label={end.count === 1 ? 'After 1 time' : `After ${end.count} times`}
          value={end.count}
          max={999}
          onValueChange={setCount}
        />
      ) : null}
    </>
  );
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
