/**
 * What deleting a list or board on the server would take along that the user doesn't see in Forgor:
 * how the screens and Sync Issues say it (docs/conflicts.md #55, #56).
 */

/**
 * Why a list wasn't deleted, or moved to this device: it holds more than reminders (#56). `shared`: it
 * is someone else's, and deleting it would only take it from the user.
 */
export function holdsOtherText(what: 'delete' | 'move', shared = false): string {
  const verb = what === 'delete' ? 'Deleting' : 'Moving';
  return shared
    ? `This list is shared with you and also holds events or journal entries. ${verb} it would remove them for you too, so it stays where it is.`
    : `This list also holds events or journal entries. ${verb} it would delete them too, so it stays where it is.`;
}

/** Kinds of losses, in the order they are named, with one and several of them. */
const LOSSES = {
  archived: (n: number) => (n === 1 ? '1 archived card with any comments' : `${n} archived cards with any comments`),
  attachment: (n: number) => (n === 1 ? '1 attachment' : `${n} attachments`),
  person: () => 'the assigned people',
  start: () => 'the start dates',
};

/**
 * What a board's server copy has that this device doesn't keep (the keys of `BoardsBackend.readLosses`,
 * `<kind>:<card>…`), counted: "3 archived cards with any comments, 2 attachments and the assigned people".
 */
export function lossesText(keys: readonly string[]): string {
  const parts = Object.entries(LOSSES).flatMap(([kind, text]) => {
    const count = keys.filter((key) => key.startsWith(kind + ':')).length;
    return count ? [text(count)] : [];
  });
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts.join('');
}

/** The question before a board's move, while the server can't say what is on it. */
export const LOSSES_UNKNOWN = 'Forgor can’t check right now what else is on it: archived cards, attachments, assigned people and start dates would be deleted too. It moves once that is checked, and you’re asked first if there are any.';
