/*
 * What Material's date and time pickers take and give, as `@expo/ui`'s Compose pickers pass it on.
 *
 * The calendar knows no time zone: it names a day by that day's midnight in UTC. Read with the local clock
 * that is the day before anywhere west of UTC, so only UTC's own fields count. The clock, however, works with
 * a moment in the device's zone.
 */

/** A calendar day (`YYYY-MM-DD`) as the `initialDate` of a calendar. */
export const pickerDay = (day: string): string => day + 'T00:00:00.000Z';

/** The calendar day (`YYYY-MM-DD`) that a calendar reports. */
export const dayOfPicker = (picked: Date): string => picked.toISOString().slice(0, 10);

/**
 * A time of day as the `initialDate` of a clock. The day is always the same one, on which no zone changes its
 * clocks: for a time that the shown day doesn't have, `@expo/ui`'s clock would crash.
 */
export const pickerTime = ({ hour, minute }: { hour: number; minute: number }): string =>
  new Date(2001, 0, 15, hour, minute).toISOString();

/** The time of day that a clock reports. */
export const timeOfPicker = (picked: Date): { hour: number; minute: number } =>
  ({ hour: picked.getHours(), minute: picked.getMinutes() });
