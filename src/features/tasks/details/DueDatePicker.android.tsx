import { DateTimePicker, FilterChip, Row, Text } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, horizontalScroll, padding, testID } from '@expo/ui/jetpack-compose/modifiers';
import { useContext } from 'react';

import { clockInScroll } from '../../../../modules/forgor-compose';
import { useCalendarColors } from '../../../ui/calendarColors';
import { DetailToggle } from '../../../ui/components/DetailToggle';
import { FormContext, FormSection } from '../../../ui/components/Form';
import { dayOfPicker, pickerDay, pickerTime, timeOfPicker } from '../../../ui/pickedDate';
import { badgeInk, ROW_SIDE_INSET, useColors } from '../../../ui/theme';
import { useShownPick } from '../../../ui/useShownPick';
import { dueParts, setDay, setTime } from './dueLogic';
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
            <Clock day={parts.day} hour={parts.hour ?? 0} minute={parts.minute ?? 0} onChange={onChange} accent={accent} />
          ) : null}
        </>
      ) : null}
    </FormSection>
  );
}

function Calendar({ value, day, onChange, accent }: Omit<DueDatePickerProps, 'now'> & { day: string }) {
  const { start, key, isShown, picked } = useShownPick(day);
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
      modifiers={[testID('due-date-picker'), fillMaxWidth()]} />
  );
}

function Clock({ day, hour, minute, onChange, accent }: Pick<DueDatePickerProps, 'onChange' | 'accent'> & { day: string; hour: number; minute: number }) {
  const { start, key, isShown, picked } = useShownPick(hour + ':' + minute);
  const [startHour, startMinute] = start.split(':').map(Number);
  const ink = badgeInk(accent);
  return (
    <Row horizontalArrangement="center" modifiers={[fillMaxWidth(), padding(0, 8, 0, 16)]}>
      <DateTimePicker key={key} initialDate={pickerTime({ hour: startHour, minute: startMinute })} displayedComponents="hourAndMinute"
        elementColors={{
          selectorColor: accent, clockDialSelectedContentColor: ink,
          timeSelectorSelectedContainerColor: accent, timeSelectorSelectedContentColor: ink,
          periodSelectorSelectedContainerColor: accent, periodSelectorSelectedContentColor: ink,
        }}
        onDateSelected={date => {
          // It also reports the time it starts with.
          const next = date && timeOfPicker(date);
          if (!next || isShown(next.hour + ':' + next.minute)) return;
          const due = setTime(day, next.hour, next.minute);
          // Later than picked if clocks go forward over it that day.
          const set = dueParts(due);
          picked(set?.hour + ':' + set?.minute);
          onChange(due);
        }}
        modifiers={[testID('due-time-picker'), clockInScroll({ hour, minute })]} />
    </Row>
  );
}
