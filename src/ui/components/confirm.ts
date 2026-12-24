/** Clear Completed ages: the menu labels and the months each keeps (0 clears everything). */
export const CLEAR_AGES = [
  { label: 'All', months: 0 },
  { label: 'Older than a Month', months: 1 },
  { label: 'Older than 6 Months', months: 6 },
  { label: 'Older than a Year', months: 12 },
] as const;

/** The label for a Clear Completed age; undefined for months that are not an option. */
export function clearAgeLabel(months: number) {
  return CLEAR_AGES.find((a) => a.months === months)?.label;
}

/** "1 reminder" / "3 reminders". */
export function reminderCount(count: number) {
  return count === 1 ? '1 reminder' : `${count} reminders`;
}

/** Title of the delete confirmation for this many reminders. */
export function deleteTitle(count: number) {
  return count === 1 ? 'Delete Reminder' : 'Delete Reminders';
}

/** The question a destructive sheet asks: Delete names the subtasks it takes along, Clear does not. */
export function destructivePrompt(kind: 'delete' | 'clear', count: number) {
  if (!count) return 'No eligible completed reminders.';
  const subtasks = kind === 'delete' ? (count === 1 ? ' and its subtasks' : ' and their subtasks') : '';
  return `Permanently delete ${reminderCount(count)}${subtasks}?`;
}
