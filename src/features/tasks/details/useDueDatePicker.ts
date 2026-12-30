import { useState } from 'react';

import { dueParts, dueSubtitle, QUICK_PICKS, quickPickDay, setDay, toggleTime } from './dueLogic';

export interface DueDatePickerProps {
  value: string | undefined;
  onChange: (due: string | undefined) => void;
  accent: string;
  now?: Date;
}

/** The Date and Time rows: which of their pickers are open, and what the switches and quick picks do. */
export function useDueDatePicker({ value, onChange, now }: Omit<DueDatePickerProps, 'accent'>) {
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [timeOpen, setTimeOpen] = useState(false);
  const clock = () => now ?? new Date();
  const parts = dueParts(value);
  return {
    clock, parts, subtitle: dueSubtitle(value), calendarOpen, timeOpen,
    switchDate(on: boolean) {
      setCalendarOpen(on);
      onChange(on ? quickPickDay('today', clock()) : undefined);
    },
    switchTime(on: boolean) {
      setTimeOpen(on);
      onChange(toggleTime(value, on, clock()));
    },
    toggleCalendar: () => setCalendarOpen((open) => !open),
    toggleTimePicker: () => setTimeOpen((open) => !open),
    quickPicks: QUICK_PICKS.map((pick) => ({
      ...pick,
      selected: parts?.day === quickPickDay(pick.kind, clock()),
      choose: () => onChange(setDay(value, quickPickDay(pick.kind, clock()))),
    })),
  };
}
