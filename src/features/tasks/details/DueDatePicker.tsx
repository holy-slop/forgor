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

import { dayString, pickerDate, setDay, setTime } from './dueLogic';
import { useDueDatePicker, type DueDatePickerProps } from './useDueDatePicker';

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
export function DueDatePicker({ value, onChange, accent, now }: DueDatePickerProps) {
  const {
    clock, parts, subtitle, calendarOpen, timeOpen, switchDate, switchTime, toggleCalendar, toggleTimePicker, quickPicks,
  } = useDueDatePicker({ value, onChange, now });
  const date = pickerDate(value, clock());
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
        onIsOnChange={switchDate}
        onPressLabel={toggleCalendar}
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
                  {quickPicks.map((pick) => (
                    <Button
                      key={pick.kind}
                      testID={`quick-${pick.kind}`}
                      label={pick.label}
                      onPress={pick.choose}
                      modifiers={[
                        buttonStyle(pick.selected ? 'borderedProminent' : 'bordered'),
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
            onIsOnChange={switchTime}
            onPressLabel={toggleTimePicker}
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
