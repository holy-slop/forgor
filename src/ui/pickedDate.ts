/*
 * What Material's calendar takes and gives, as `@expo/ui`'s Compose pickers pass it on. It knows no time zone:
 * it names a day by that day's midnight in UTC. Read with the local clock that is the day before anywhere west
 * of UTC, so only UTC's own fields count.
 */

/** A calendar day (`YYYY-MM-DD`) as the `initialDate` of a calendar. */
export const pickerDay = (day: string): string => day + 'T00:00:00.000Z';

/** The calendar day (`YYYY-MM-DD`) that a calendar reports. */
export const dayOfPicker = (picked: Date): string => picked.toISOString().slice(0, 10);
