import { Button, DatePicker, HStack, Section, Spacer, Toggle } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  controlSize,
  datePickerStyle,
  font,
  labelsHidden,
  tint,
} from '@expo/ui/swift-ui/modifiers';

import { dayString, dueParts, pickerDate, QUICK_PICKS, quickPickDay, setDay, setTime, toggleTime } from './dueLogic';

/**
 * Reminders' Date and Time rows. `value` is a `Task.due` (all-day `YYYY-MM-DD`, a UTC instant, or
 * undefined for no date); `onChange` gets the new one. Clearing the date clears the time with it
 * (the caller clears the repeat, see `applyDraft`). `now` is injectable for tests.
 */
export function DueDatePicker({
  value,
  onChange,
  accent,
  now = new Date(),
}: {
  value: string | undefined;
  onChange: (due: string | undefined) => void;
  accent: string;
  now?: Date;
}) {
  const parts = dueParts(value);
  const date = pickerDate(value, now);
  return (
    <>
      <Section>
        <Toggle
          testID="due-date-toggle"
          label="Date"
          systemImage="calendar"
          isOn={!!parts}
          onIsOnChange={(on) => onChange(on ? quickPickDay('today', now) : undefined)}
          modifiers={[tint(accent), accessibilityLabel('Date')]}
        />
        {parts ? (
          <>
            <HStack spacing={8}>
              {QUICK_PICKS.map((pick) => (
                <Button
                  key={pick.kind}
                  testID={`quick-${pick.kind}`}
                  label={pick.label}
                  onPress={() => onChange(setDay(value, quickPickDay(pick.kind, now)))}
                  modifiers={[
                    buttonStyle(parts.day === quickPickDay(pick.kind, now) ? 'borderedProminent' : 'bordered'),
                    controlSize('mini'),
                    font({ size: 12 }),
                    tint(accent),
                    accessibilityLabel(pick.label),
                  ]}
                />
              ))}
            </HStack>
            <DatePicker
              testID="due-date-picker"
              title="Date"
              selection={date}
              displayedComponents={['date']}
              onDateChange={(d) => onChange(setDay(value, dayString(d)))}
              modifiers={[datePickerStyle('graphical'), tint(accent)]}
            />
          </>
        ) : null}
      </Section>
      {parts ? (
        <Section>
          <Toggle
            testID="due-time-toggle"
            label="Time"
            systemImage="clock"
            isOn={parts.timed}
            onIsOnChange={(on) => onChange(toggleTime(value, on, now))}
            modifiers={[tint(accent), accessibilityLabel('Time')]}
          />
          {parts.timed ? (
            <HStack>
              <Spacer />
              <DatePicker
                testID="due-time-picker"
                title="Time"
                selection={date}
                displayedComponents={['hourAndMinute']}
                onDateChange={(d) => onChange(setTime(parts.day, d.getHours(), d.getMinutes()))}
                modifiers={[datePickerStyle('wheel'), labelsHidden()]}
              />
              <Spacer />
            </HStack>
          ) : null}
        </Section>
      ) : null}
    </>
  );
}
