import { Box, DateTimePicker, FilterChip, Row, Text } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, horizontalScroll, padding, testID } from '@expo/ui/jetpack-compose/modifiers';
import { useContext } from 'react';

import { ClockField, turnedOff } from '../../../../modules/forgor-compose';
import { useCalendarColors } from '../../../ui/calendarColors';
import { DetailToggle } from '../../../ui/components/DetailToggle';
import { FormContext, FormSection } from '../../../ui/components/Form';
import { useHourCycle } from '../../../ui/hourCycle';
import { dayOfPicker, pickerDay } from '../../../ui/pickedDate';
import { badgeInk, ROW_SIDE_INSET, useColors } from '../../../ui/theme';
import { useShownPick } from '../../../ui/useShownPick';
import { setDay, setTime } from './dueLogic';
import { useDueDatePicker, type DueDatePickerProps } from './useDueDatePicker';

/**
 * Reminders' Date and Time rows, in a section of their own. `value` is a `Task.due` (all-day `YYYY-MM-DD`, a
 * UTC instant, or undefined for no date); `onChange` gets the new one. Clearing the date clears the time with
 * it. `now` is injectable for tests.
 *
 * Each row shows its date or time as a subtitle. Switching a row on opens its calendar or clock; tapping the
 * row's label while on collapses or expands it (view state only: it never calls `onChange`). An existing date
 * opens collapsed. The quick picks show only with the calendar.
 */
export function DueDatePicker({ value, onChange, accent, now }: DueDatePickerProps) {
  // The subtitle depends on it, too.
  const is24Hour = useHourCycle() === 'h23';
  const {
    parts, subtitle, calendarOpen, timeOpen, switchDate, switchTime, toggleCalendar, toggleTimePicker, quickPicks,
  } = useDueDatePicker({ value, onChange, now });
  const { disabled } = useContext(FormContext);
  return (
    <FormSection>
      <DetailToggle testID="due-date-toggle" labelTestID="due-date-row" label="Date" subtitle={subtitle.date} systemImage="calendar"
        isOn={!!parts} onIsOnChange={switchDate} onPressLabel={toggleCalendar} tint={accent} />
      {parts ? (
        <>
          {calendarOpen ? (
            <>
              {/* One row that scrolls instead of wrapping, from the rows' text inset to the card's edges. */}
              <Row horizontalArrangement={{ spacedBy: 8 }} modifiers={[fillMaxWidth(), horizontalScroll(), padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 0)]}>
                {quickPicks.map(pick => (
                  <FilterChip key={pick.kind} selected={pick.selected} enabled={!disabled} onClick={pick.choose}
                    colors={{ selectedContainerColor: accent, selectedLabelColor: badgeInk(accent) }} modifiers={[testID(`quick-${pick.kind}`)]}>
                    <FilterChip.Label><Text maxLines={1}>{pick.label}</Text></FilterChip.Label>
                  </FilterChip>
                ))}
              </Row>
              <Calendar value={value} day={parts.day} onChange={onChange} accent={accent} />
            </>
          ) : null}
          <DetailToggle testID="due-time-toggle" labelTestID="due-time-row" label="Time" subtitle={subtitle.time} systemImage="clock"
            isOn={parts.timed} onIsOnChange={switchTime} onPressLabel={toggleTimePicker} tint={accent} />
          {parts.timed && timeOpen ? (
            <Clock day={parts.day} hour={parts.hour ?? 0} minute={parts.minute ?? 0} is24Hour={is24Hour} onChange={onChange} accent={accent} />
          ) : null}
        </>
      ) : null}
    </FormSection>
  );
}

function Calendar({ value, day, onChange, accent }: Omit<DueDatePickerProps, 'now'> & { day: string }) {
  const { start, key, isShown, picked } = useShownPick(day);
  const { disabled } = useContext(FormContext);
  const colors = useCalendarColors(accent, useColors().surfaceBright);
  return (
    <DateTimePicker key={key} initialDate={pickerDay(start)} displayedComponents="date" showTitle={false} showHeadline={false}
      showVariantToggle={false} elementColors={colors}
      onDateSelected={date => {
        // It also reports the day it starts with, and `null` when the selected one is tapped again.
        const next = date && dayOfPicker(date);
        if (!next || isShown(next)) return;
        picked(next);
        onChange(setDay(value, next));
      }}
      modifiers={[testID('due-date-picker'), turnedOff(disabled), fillMaxWidth()]} />
  );
}

function Clock({ day, hour, minute, is24Hour, onChange, accent }: Pick<DueDatePickerProps, 'onChange' | 'accent'> & {
  day: string; hour: number; minute: number; is24Hour: boolean;
}) {
  const { disabled } = useContext(FormContext);
  return (
    <Box contentAlignment="center" modifiers={[testID('due-time-picker'), turnedOff(disabled), fillMaxWidth(), padding(0, 8, 0, 16)]}>
      {/* A time that the day doesn't have, because clocks go forward, comes back as the later one that was stored. */}
      <ClockField hour={hour} minute={minute} is24Hour={is24Hour} enabled={!disabled} color={accent} contentColor={badgeInk(accent)}
        onChange={time => onChange(setTime(day, time.hour, time.minute))} />
    </Box>
  );
}
