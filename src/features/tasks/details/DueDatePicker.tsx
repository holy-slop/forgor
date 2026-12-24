import { DetailToggle } from '../../../ui/components/DetailToggle';
import { ROW_SIDE_INSET, rowChrome } from '../../../ui/theme';
import { Button, DatePicker, HStack, ScrollView, Section, Spacer } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  controlSize,
  datePickerStyle,
  font,
  labelsHidden,
  lineLimit,
  minimumScaleFactor,
  padding,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import {
  dayString, dueParts, dueSubtitle, pickerDate, QUICK_PICKS, quickPickDay, setDay, setTime, toggleTime,
} from './dueLogic';

/**
 * Reminders' Date and Time rows. `value` is a `Task.due` (all-day `YYYY-MM-DD`, a UTC instant, or
 * undefined for no date); `onChange` gets the new one. Clearing the date clears the time with it
 * (D1 clears repeat if no start remains). `now` is injectable for tests.
 *
 * Each row shows its date or time as a subtitle. Switching a row on opens its calendar or wheel;
 * tapping the row's label while on collapses or expands it (view state only: it never calls
 * `onChange`). An existing date opens collapsed, like Reminders. The quick picks show only with the
 * calendar.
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
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [timeOpen, setTimeOpen] = useState(false);
  const clock = () => now ?? new Date();
  const parts = dueParts(value);
  const date = pickerDate(value, clock());
  const subtitle = dueSubtitle(value);
  // One Section, so Date and Time share one rounded group like Reminders.
  return (
    <Section>
      <DetailToggle
        testID="due-date-toggle"
        labelTestID="due-date-row"
        label="Date"
        subtitle={subtitle.date}
        systemImage="calendar"
        isOn={!!parts}
        onIsOnChange={(on) => {
          setCalendarOpen(on);
          onChange(on ? quickPickDay('today', clock()) : undefined);
        }}
        onPressLabel={() => setCalendarOpen((open) => !open)}
        tint={accent}
        modifiers={rowChrome(10)}
      />
      {parts ? (
        <>
          {calendarOpen ? (
            <>
              {/* One row of pills from the rows' text inset; it scrolls instead of wrapping. */}
              <ScrollView axes="horizontal" showsIndicators={false} modifiers={rowChrome(10, 0)}>
                <HStack spacing={8} modifiers={[padding({ leading: ROW_SIDE_INSET, trailing: ROW_SIDE_INSET })]}>
                  {QUICK_PICKS.map((pick) => (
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
              </ScrollView>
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
          <DetailToggle
            testID="due-time-toggle"
            labelTestID="due-time-row"
            label="Time"
            subtitle={subtitle.time}
            systemImage="clock"
            isOn={parts.timed}
            onIsOnChange={(on) => {
              setTimeOpen(on);
              onChange(toggleTime(value, on, clock()));
            }}
            onPressLabel={() => setTimeOpen((open) => !open)}
            tint={accent}
            modifiers={rowChrome(10)}
          />
          {parts.timed && timeOpen ? (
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
        </>
      ) : null}
    </Section>
  );
}
