/**
 * What deleting a list or board on the server would take along that the user doesn't see in Forgor:
 * how the screens and Sync Issues say it (docs/conflicts.md #55, #56).
 */

/** Why a list wasn't deleted, or moved to this device: it holds more than reminders (#56). */
export function holdsOtherText(what: 'delete' | 'move'): string {
  return `This list also holds events or journal entries. ${what === 'delete' ? 'Deleting' : 'Moving'} it would delete them too, so it stays where it is.`;
}
