import { DetailToggle } from '../../../ui/components/DetailToggle';
import { rowChrome } from '../../../ui/theme';
import { Button, DatePicker, HStack, Section, Spacer, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  controlSize,
  datePickerStyle,
  font,
  labelsHidden,
  lineLimit,
  minimumScaleFactor,
  tint,
} from '@expo/ui/swift-ui/modifiers';

import { useWindowDimensions } from 'react-native';

import { dayString, dueParts, pickerDate, QUICK_PICKS, quickPickDay, setDay, setTime, toggleTime } from './dueLogic';

/**
 * Reminders' Date and Time rows. `value` is a `Task.due` (all-day `YYYY-MM-DD`, a UTC instant, or
 * undefined for no date); `onChange` gets the new one. Clearing the date clears the time with it
 * (D1 clears repeat if no start remains). `now` is injectable for tests.
 */
export function DueDatePicker({
  value,
  onChange,
  accent,
  now,
}: {
  value: string | undefined;
  onChange: (due: string | undefined) => void;
  accent: string;
  now?: Date;
}) {
  const { width, fontScale } = useWindowDimensions();
  const columns = fontScale > 1.3 || width < 360 ? 1 : 2;
  const clock = () => now ?? new Date();
  const parts = dueParts(value);
  const date = pickerDate(value, clock());
  return (
    <>
      <Section>
        <DetailToggle
          testID="due-date-toggle"
          label="Date"
          systemImage="calendar"
          isOn={!!parts}
          onIsOnChange={(on) => onChange(on ? quickPickDay('today', clock()) : undefined)}
          tint={accent}
          modifiers={rowChrome(10)}
        />
        {parts ? (
          <>
            <VStack spacing={8} modifiers={rowChrome(10)}>
              {QUICK_PICKS.map((first, index) => index % columns === 0 ? (
                <HStack key={first.kind} spacing={8}>
                  {QUICK_PICKS.slice(index, index + columns).map((pick) => (
                    <Button
                      key={pick.kind}
                      testID={`quick-${pick.kind}`}
                      label={pick.label}
                      onPress={() => onChange(setDay(value, quickPickDay(pick.kind, clock())))}
                      modifiers={[
                        buttonStyle(parts.day === quickPickDay(pick.kind, clock()) ? 'borderedProminent' : 'bordered'),
                        controlSize('small'),
                        font({ textStyle: 'subheadline' }),
                        lineLimit(1),
                        minimumScaleFactor(0.5),
                        tint(accent),
                        accessibilityLabel(pick.label),
                      ]}
                    />
                  ))}
                </HStack>
              ) : null)}
            </VStack>
            <DatePicker
              testID="due-date-picker"
              title="Date"
              selection={date}
              displayedComponents={['date']}
              onDateChange={(d) => onChange(setDay(value, dayString(d)))}
              modifiers={[...rowChrome(10), datePickerStyle('graphical'), tint(accent)]}
            />
          </>
        ) : null}
      </Section>
      {parts ? (
        <Section>
          <DetailToggle
            testID="due-time-toggle"
            label="Time"
            systemImage="clock"
            isOn={parts.timed}
            onIsOnChange={(on) => onChange(toggleTime(value, on, clock()))}
            tint={accent}
            modifiers={rowChrome(10)}
          />
          {parts.timed ? (
            <HStack modifiers={rowChrome(10)}>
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
