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
  // Deck lists archived cards without their people, and Forgor reads no comments of them.
  archived: (n: number) => `${counted(n, 'archived card', 'archived cards')} with any comments and assigned people`,
  attachment: (n: number) => counted(n, 'attachment', 'attachments'),
  person: () => 'the assigned people',
  start: () => 'the start dates',
};

const counted = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const joined = (parts: readonly string[], last = ' and ') => (parts.length > 1 ? parts.slice(0, -1).join(', ') + last + parts.at(-1) : parts.join(''));

/**
 * What a board's server copy has that this device doesn't keep (the keys of `BoardsBackend.readLosses`,
 * `<kind>:<card>…`), counted: "2 attachments and the assigned people". Who it is shared with is `sharesText`.
 */
export function lossesText(keys: readonly string[]): string {
  const parts = Object.entries(LOSSES).flatMap(([kind, text]) => {
    const count = keys.filter((key) => key.startsWith(kind + ':')).length;
    return count ? [text(count)] : [];
  });
  return joined(parts, keys.some((key) => key.startsWith('archived:')) ? ', and ' : ' and '); // the archived cards' text has an "and" of its own
}

/** Who else a board is shared with (the keys `share:<Deck's type>:<who>`), counted: "2 people and 1 group". */
export function sharesText(keys: readonly string[]): string {
  const types = keys.flatMap((key) => (key.startsWith('share:') ? [key.split(':')[1]] : []));
  const groups = types.filter((type) => type === '1').length;
  const teams = types.filter((type) => type === '7').length;
  const people = types.length - groups - teams;
  return joined([
    ...(people ? [counted(people, 'person', 'people')] : []),
    ...(groups ? [counted(groups, 'group', 'groups')] : []),
    ...(teams ? [counted(teams, 'team', 'teams')] : []),
  ]);
}

/** The question before a board's move, while the server can't say what is on it. */
export const LOSSES_UNKNOWN = 'Forgor can’t check right now what else is on it: archived cards, attachments, assigned people and start dates would be deleted too, and anyone it is shared with would lose it. It moves once that is checked, and you’re asked first if there are any.';
