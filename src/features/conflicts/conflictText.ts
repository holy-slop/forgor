import { DEVICE_NAME } from '../../data/deviceName';
import { holdsOtherText, lossesText, sharesText } from '../../data/losses';
import type { StorageIssue } from '../../data/store/localStore';
import type { Conflict } from '../../data/sync/conflicts';
import { formatValue, type FormatContext } from './format';

/** What the rows of Sync Issues say and offer, for the views of both systems. */

/** iOS system orange and green (the held-row mark uses the same orange). */
export const ORANGE = '#FF9500';
export const GREEN = '#34C759';

type ObjectType = Conflict['object']['type'];

const NOUNS: Record<ObjectType, string> = {
  task: 'reminder', list: 'list', card: 'card', stack: 'column', label: 'tag', board: 'board', comment: 'comment',
};

type Container = 'list' | 'board' | 'stack';
const isContainer = (type: ObjectType): type is Container => type === 'list' || type === 'board' || type === 'stack';

/** What holds an item whose place is gone (`containerGone`): a card's column, a comment's card. */
const PLACES: Record<Exclude<ObjectType, Container>, string> = {
  task: 'list', card: 'column', comment: 'card', label: 'board',
};

/** The options that drop work, shown in red (Keep on This iPhone, `device`, drops nothing). */
const DESTRUCTIVE: ReadonlySet<string> = new Set(['accept', 'delete', 'discard', 'keepArchived']);

/**
 * readOnly has several causes: the producer says which (`detail.reason`: a board's refused create
 * or refused change too); a task's is a refused move, and so is a list's or board's whose reason
 * is `relocating` (its move to This iPhone). `holdsOther`: a list that wasn't deleted or moved, as
 * more than reminders would have gone with it. `unchecked`: a removal or move that wasn't sent, as Forgor
 * couldn't find out what else would have gone.
 */
export type ReadOnlyCause = 'unreadable' | 'createRefused' | 'move' | 'becameReadOnly' | 'holdsOther' | 'unchecked' | 'refused' | 'other';

export function readOnlyCause(conflict: Conflict): ReadOnlyCause {
  const reason = conflict.detail?.reason;
  if (conflict.detail?.holdsOther) return 'holdsOther';
  if (conflict.detail?.unchecked) return 'unchecked';
  if (reason === 'unreadable') return 'unreadable';
  if (conflict.object.type === 'task' || reason === 'relocating') return 'move';
  return reason === undefined ? 'other' : reason;
}

const NOT_DONE = { delete: 'deleted', archive: 'archived', move: 'moved' } as const;

const READ_ONLY_TEXT: Record<Exclude<ReadOnlyCause, 'holdsOther' | 'unchecked'>, (noun: string) => string> = {
  unreadable: (noun) => `This ${noun}’s saved changes can’t be read on this device, so they can’t be sent.`,
  createRefused: (noun) => `The server didn’t create this ${noun}, so it and its changes can’t be sent.`,
  move: () => 'The server didn’t accept this move.',
  becameReadOnly: (noun) => `This ${noun} became read-only, so its changes can’t be sent.`,
  refused: (noun) => `The server didn’t accept some changes in this ${noun}.`,
  other: (noun) => `The server didn’t accept changes to this ${noun} (it may be read-only or no longer yours).`,
};

const READ_ONLY_SHORT: Record<Exclude<ReadOnlyCause, 'holdsOther' | 'unchecked'>, string> = {
  unreadable: 'Saved changes can’t be read',
  createRefused: 'Not created by the server',
  move: 'Move not accepted',
  becameReadOnly: 'Became read-only',
  refused: 'Some changes not accepted',
  other: 'Changes not accepted',
};

/** What happened, in a sentence: the menu's header. */
function conflictText(conflict: Conflict): string {
  const { type } = conflict.object;
  const noun = NOUNS[type];
  switch (conflict.kind) {
    case 'fields':
      return `This ${noun} was changed here and in the cloud. Choose what to keep.`;
    case 'editedDeleted':
      return `You changed this ${noun} here, but it was deleted or archived in the cloud.`;
    case 'deletedEdited':
      return `You deleted this ${noun} here, but it was changed in the cloud.`;
    case 'moveClash':
      return `This ${noun} was moved here and in the cloud to different places.`;
    case 'containerGone':
      return isContainer(type)
        ? `This ${noun} was deleted in the cloud, but it has changes that weren’t sent.`
        : `Where this ${noun} was is gone from the cloud, so its changes can’t be sent.`;
    case 'containerDeleteChanged':
      if (conflict.detail?.reason === 'relocating') {
        const { losses = [], changed } = conflict.detail;
        const going = lossesText(losses);
        const shares = sharesText(losses);
        const parts = [
          ...(!losses.length || changed ? ['things in it were added or changed in the cloud'] : []),
          ...(going ? [`${going} would be deleted with it in the cloud`] : []),
          ...(shares ? [`it’s shared with ${shares}, who would lose it too`] : []),
        ];
        return `You moved this ${noun} to This ${DEVICE_NAME}, but ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}` : parts[0]}.`;
      }
      return `You deleted this ${noun} here, but things in it were added or changed in the cloud.`;
    case 'readOnly': {
      const cause = readOnlyCause(conflict);
      if (cause === 'unchecked') return `Forgor couldn’t check what else is ${type === 'board' ? 'on' : 'in'} this ${noun}, so it wasn’t ${NOT_DONE[conflict.detail!.unchecked!]}.`;
      return cause === 'holdsOther' ? holdsOtherText(conflict.detail!.holdsOther!, conflict.detail!.shared) : READ_ONLY_TEXT[cause](noun);
    }
  }
}

/** What happened, short: the row's subtitle after where it lives. */
function whatHappened(conflict: Conflict): string {
  const { type } = conflict.object;
  switch (conflict.kind) {
    case 'fields':
      return 'Changed here and in the cloud';
    case 'editedDeleted':
      return conflict.options?.some((o) => o.id === 'keepArchived') ? 'Archived in the cloud' : 'Deleted in the cloud';
    case 'deletedEdited':
      return 'Deleted here, changed in the cloud';
    case 'containerDeleteChanged':
      if (conflict.detail?.reason !== 'relocating') return 'Deleted here, changed in the cloud';
      return `Moved to This ${DEVICE_NAME}, ${lossesText(conflict.detail.losses ?? []) ? 'more would be deleted' : conflict.detail.losses?.length ? 'others would lose it' : 'changed in the cloud'}`;
    case 'moveClash':
      return 'Moved here and in the cloud';
    case 'containerGone':
      return isContainer(type) ? 'Deleted in the cloud' : `Its ${PLACES[type]} was deleted in the cloud`;
    case 'readOnly': {
      const cause = readOnlyCause(conflict);
      if (cause === 'holdsOther') return `Not ${conflict.detail!.holdsOther === 'move' ? 'moved' : 'deleted'}: it also holds events`;
      if (cause === 'unchecked') return `Not ${NOT_DONE[conflict.detail!.unchecked!]}: couldn’t be checked`;
      return READ_ONLY_SHORT[cause];
    }
  }
}

/** "A", "A and B", "A, B and C". */
function names(list: readonly string[]): string {
  const shown = list.map((name) => name || 'Untitled');
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown.join('');
}

/** The menu's header: what happened, and the items the cloud added (e.g. new subtasks, #18). */
export function headerText(conflict: Conflict): string {
  const affected = conflict.detail?.affected;
  return conflictText(conflict) + (affected?.length ? ` The cloud added ${names(affected)}.` : '');
}

/** Line breaks and whitespace in a preview: collapsed, line breaks marked (↵), or every one shown. */
type Spacing = 'collapse' | 'breaks' | 'all';

function oneLine(text: string, spacing: Spacing): string {
  if (spacing === 'all') return text.replace(/\r?\n/g, '↵').replace(/\t/g, '→').replace(/ /g, '·');
  return (spacing === 'breaks' ? text.replace(/\r?\n/g, '↵') : text).replace(/\s+/g, ' ').trim();
}

/** Characters of the shared start kept before the first difference. */
const CONTEXT = 12;

/**
 * Mine and the cloud's text, each on one line and cut short, but never alike when they differ:
 * whitespace shows when it is the only difference, and when the two share a long start each
 * preview begins (after "…") a little before the first difference.
 */
function previews(mine: string, cloud: string, max = 40): [string, string] {
  let a = '', b = '';
  for (const spacing of ['collapse', 'breaks', 'all'] as const) {
    [a, b] = [oneLine(mine, spacing), oneLine(cloud, spacing)];
    if (a !== b || mine === cloud) break;
  }
  let differ = 0;
  while (differ < a.length && a[differ] === b[differ]) differ++;
  let start = 0;
  if (Math.max(a.length, b.length) > max && differ > max - CONTEXT) {
    start = differ - CONTEXT;
    const space = a.indexOf(' ', start); // start at a word
    if (space >= 0 && space < differ) start = space + 1;
  }
  const cut = (text: string) => {
    const head = start ? '…' : '';
    const rest = text.slice(start);
    const room = max - head.length;
    return head + (rest.length > room ? rest.slice(0, room - 1).trimEnd() + '…' : rest);
  };
  return [cut(a), cut(b)];
}

/**
 * The texts to Copy: the conflict's own, or both sides of a held text conflict's text fields
 * (mine first), so neither is lost whichever side is chosen.
 */
export function copyTexts(conflict: Conflict): readonly string[] {
  if (conflict.detail?.texts?.length) return conflict.detail.texts;
  const texts = (conflict.fields ?? []).filter((f) => f.type === 'text');
  return (['mine', 'cloud'] as const).flatMap((side) => texts.map((f) => String(f[side] ?? ''))).filter(Boolean);
}

export interface Item {
  /** The draft's choice. */
  id: string;
  label: string;
  /** The menu's label once chosen. */
  short: string;
  destructive: boolean;
}

/** The menu's choices: Mine and Cloud with their values for `fields` (one side for all fields), else the options. */
export function itemsOf(conflict: Conflict, format: FormatContext): Item[] {
  if (conflict.kind === 'fields') {
    const values = (conflict.fields ?? []).map((f) => {
      const [mine, cloud] = [formatValue(f.field, f.mine, format), formatValue(f.field, f.cloud, format)];
      return f.type === 'text' ? previews(mine, cloud) : [mine, cloud];
    });
    const side = (index: 0 | 1) => values.map((pair) => pair[index]).join(' · ');
    return [
      { id: 'mine', label: 'Mine: ' + side(0), short: 'Mine', destructive: false },
      { id: 'cloud', label: 'Cloud: ' + side(1), short: 'Cloud', destructive: false },
    ];
  }
  return (conflict.options ?? []).map((o) => ({ id: o.id, label: o.label, short: o.label, destructive: DESTRUCTIVE.has(o.id) }));
}

/** The row's second line: where it lives and what happened. */
export function subtitleText(conflict: Conflict): string {
  return [conflict.object.where, whatHappened(conflict)].filter(Boolean).join(' · ');
}

/** The Copy item of `copyTexts`. */
export const copyLabel = (texts: readonly string[]) => texts.length > 1 ? 'Copy All Text' : 'Copy Text';

/** What happens next, under a storage issue's message. */
export const STORAGE_DETAIL: Record<StorageIssue['kind'], string> = {
  saving: 'Forgor keeps trying until they’re saved',
  unreadable: 'Kept as they are until you discard them',
  reset: 'Its sample lists and boards were set up again',
};

/** The header line of its Discard menu. */
export const STORAGE_HEADER: Record<Exclude<StorageIssue['kind'], 'saving'>, string> = {
  unreadable: 'Discarding deletes what couldn’t be read. It can’t be undone.',
  reset: 'Discarding dismisses this note.',
};
