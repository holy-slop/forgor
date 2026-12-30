import { Box, DatePickerDialog, FilledTonalIconButton, FilterChip, FlowRow, Row, Text } from '@expo/ui/jetpack-compose';
import {
  background, clip, fillMaxWidth, height, padding, semantics, Shapes, size, testID as tagged, toggleable, weight,
} from '@expo/ui/jetpack-compose/modifiers';
import { useContext, useState, type ReactNode } from 'react';

import type { Recurrence } from '../../../model';
import { useCalendarColors } from '../../../ui/calendarColors';
import { FormContext, FormRow, FormSection } from '../../../ui/components/Form';
import { Glyph } from '../../../ui/components/Glyph';
import { Menu, MenuItem } from '../../../ui/components/Menu';
import { dayNoon, formatDay } from '../../../ui/dateFormat';
import { dayOfPicker, pickerDay } from '../../../ui/pickedDate';
import { badgeInk, ROW_SIDE_INSET, TOUCH, useColors } from '../../../ui/theme';
import { endLabel, REPEAT_PRESETS, type RepeatEnd } from './repeatLogic';
import {
  customEditor, END_KINDS, endRepeat, FOREIGN_RULE, FREQUENCIES, useRepeatPicker, WEEKDAYS, type RepeatPickerProps,
} from './useRepeatPicker';

/**
 * Repeat (shown only when a date is set): the presets, Custom… (frequency, interval, weekdays for weekly) and
 * End Repeat. `value` is the task's `Recurrence`; a raw rule the UI cannot express is shown as "Custom…" and
 * kept until another choice replaces it. `due` anchors "weekly on the due weekday" and the earliest end date.
 */
export function RepeatPicker({ value, due, onChange, accent }: RepeatPickerProps) {
  const { preset, end, choose, label, foreign, custom } = useRepeatPicker({ value, due, onChange });
  return (
    <FormSection>
      <MenuRow label="Repeat" value={label} icon="repeat" testID="repeat-picker">
        {REPEAT_PRESETS.map(p => (
          <MenuItem key={p.preset} testID={`repeat-option-${p.preset}`} label={p.label} selected={p.preset === preset} onPress={() => choose(p.preset)} />
        ))}
      </MenuRow>
      {foreign ? <Note>{FOREIGN_RULE}</Note> : null}
      {custom ? <CustomEditor rule={custom} due={due} accent={accent} onChange={onChange} /> : null}
      {end && value ? <EndRepeat value={value} end={end} due={due} accent={accent} onChange={onChange} /> : null}
    </FormSection>
  );
}

function Note({ children }: { children: string }) {
  const { onSurfaceVariant } = useColors();
  return (
    <Text color={onSurfaceVariant} style={{ typography: 'bodySmall' }} modifiers={[padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 12)]}>{children}</Text>
  );
}

/** A row that opens a menu, like the Date and Time rows. */
function MenuRow({ label, value, icon, testID, children }: {
  label: string; value: string | undefined; icon: string; testID: string; children: ReactNode;
}) {
  const { onSurfaceVariant } = useColors();
  return (
    <Menu trigger={open => (
      <FormRow label={label} value={value ?? ''} testID={testID} onPress={open} leading={<Glyph name={icon} />}
        trailing={<Glyph name="chevron.up.chevron.down" size={18} tint={onSurfaceVariant} />} />
    )}>
      {children}
    </Menu>
  );
}

function CustomEditor({ rule, due, accent, onChange }: Parameters<typeof customEditor>[0] & { accent: string }) {
  const { frequency: current, interval, intervalLabel, days, setFrequency, setInterval, toggleDay } = customEditor({ rule, due, onChange });
  const { disabled } = useContext(FormContext);
  const { surfaceContainerHighest, onSurface } = useColors();
  return (
    <>
      <FlowRow horizontalArrangement={{ spacedBy: 8 }} modifiers={[fillMaxWidth(), padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 0)]}>
        {FREQUENCIES.map(({ value, label }) => (
          <FilterChip key={value} selected={current === value} enabled={!disabled} onClick={() => setFrequency(value)}
            colors={{ selectedContainerColor: accent, selectedLabelColor: badgeInk(accent) }}
            modifiers={[tagged(`repeat-frequency-${value}`), semantics({ contentDescription: `Frequency: ${label}` })]}>
            <FilterChip.Label><Text>{label}</Text></FilterChip.Label>
          </FilterChip>
        ))}
      </FlowRow>
      <CountButtons testID="repeat-interval" label={intervalLabel} value={interval} max={99} onValueChange={setInterval} />
      {current === 'weekly' ? (
        <Row modifiers={[fillMaxWidth(), padding(ROW_SIDE_INSET - 4, 0, ROW_SIDE_INSET - 4, 8)]}>
          {WEEKDAYS.map(({ day, label, name }) => {
            const on = days.includes(day);
            return (
              <Box key={day} contentAlignment="center" modifiers={[
                tagged(`repeat-day-${day}`), weight(1), height(TOUCH), clip(Shapes.RoundedCorner(16)), semantics({ contentDescription: name }),
                toggleable(on, () => toggleDay(day), { role: 'checkbox', enabled: !disabled }),
              ]}>
                <Box contentAlignment="center" modifiers={[size(36, 36), clip(Shapes.Circle), background(on ? accent : surfaceContainerHighest)]}>
                  <Text color={on ? badgeInk(accent) : onSurface} style={{ typography: 'labelLarge' }}>{label}</Text>
                </Box>
              </Box>
            );
          })}
        </Row>
      ) : null}
    </>
  );
}

function EndRepeat({ value, end, due, accent, onChange }: {
  value: Recurrence; end: RepeatEnd; due: string | undefined; accent: string; onChange: RepeatPickerProps['onChange'];
}) {
  const { dueDay, pick, setDate, setCount } = endRepeat({ value, end, due, onChange });
  const [choosing, setChoosing] = useState(false);
  const calendar = useCalendarColors(accent, useColors().surfaceContainerHigh);
  return (
    <>
      {/* The rows below have the date or the number. */}
      <MenuRow label="End Repeat" value={END_KINDS.find(({ kind }) => kind === end.kind)?.label} icon="calendar.badge.checkmark" testID="end-repeat-picker">
        {END_KINDS.map(({ kind, label }) => (
          <MenuItem key={kind} testID={`end-repeat-option-${kind}`} label={label} selected={kind === end.kind} onPress={() => pick(kind)} />
        ))}
      </MenuRow>
      {end.kind === 'onDate' ? (
        <FormRow label="End Date" value={formatDay(end.date, 'shortYear')} testID="end-repeat-date" onPress={() => setChoosing(true)} />
      ) : null}
      {end.kind === 'onDate' && choosing ? (
        <DatePickerDialog initialDate={pickerDay(end.date)} selectableDates={{ start: dayNoon(dueDay) }} elementColors={calendar}
          onDismissRequest={() => setChoosing(false)}
          onDateSelected={date => { setChoosing(false); setDate(dayOfPicker(new Date(date))); }} />
      ) : null}
      {end.kind === 'after' ? (
        <CountButtons testID="end-repeat-count" label={endLabel(end)} value={end.count} max={999} onValueChange={setCount} />
      ) : null}
    </>
  );
}

function CountButtons({ testID, label, value, max, onValueChange }: {
  testID: string; label: string; value: number; max: number; onValueChange: (value: number) => void;
}) {
  const { disabled } = useContext(FormContext);
  const step = (icon: string, id: string, spoken: string, next: number, enabled: boolean) => (
    <FilledTonalIconButton enabled={enabled && !disabled} onClick={() => onValueChange(next)}
      modifiers={[tagged(`${testID}-${id}`), semantics({ contentDescription: `${spoken}, ${label}` })]}>
      <Glyph name={icon} />
    </FilledTonalIconButton>
  );
  return (
    <FormRow label={label} trailing={
      <Row horizontalArrangement={{ spacedBy: 8 }}>
        {step('minus', 'decrement', 'Decrease', value - 1, value > 1)}
        {step('plus', 'increment', 'Increase', value + 1, value < max)}
      </Row>
    } />
  );
}
