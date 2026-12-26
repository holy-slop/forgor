import { Button, HStack, Image, Menu, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, font, foregroundStyle, lineLimit } from '@expo/ui/swift-ui/modifiers';

import type { StorageIssue } from '../../data/store/localStore';
import type { Conflict } from '../../data/sync/conflicts';
import { copyText } from '../../platform/clipboard';
import { rowChrome, secondaryText } from '../../ui/theme';
import { resolutionOf, type ConflictDraft } from './draft';
import { formatValue, type FormatContext } from './format';

const small = font({ textStyle: 'footnote' });
/** iOS system orange and green (the held-row mark uses the same orange). */
const ORANGE = '#FF9500';
const GREEN = '#34C759';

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
 * is `relocating` (its move to This iPhone).
 */
export type ReadOnlyCause = 'unreadable' | 'createRefused' | 'move' | 'becameReadOnly' | 'refused' | 'other';

export function readOnlyCause(conflict: Conflict): ReadOnlyCause {
  const reason = conflict.detail?.reason;
  if (reason === 'unreadable') return 'unreadable';
  if (conflict.object.type === 'task' || reason === 'relocating') return 'move';
  return reason === undefined ? 'other' : reason;
}

const READ_ONLY_TEXT: Record<ReadOnlyCause, (noun: string) => string> = {
  unreadable: (noun) => `This ${noun}’s saved changes can’t be read on this device, so they can’t be sent.`,
  createRefused: (noun) => `The server didn’t create this ${noun}, so it and its changes can’t be sent.`,
  move: () => 'The server didn’t accept this move.',
  becameReadOnly: (noun) => `This ${noun} became read-only, so its changes can’t be sent.`,
  refused: (noun) => `The server didn’t accept some changes in this ${noun}.`,
  other: (noun) => `The server didn’t accept changes to this ${noun} (it may be read-only or no longer yours).`,
};

const READ_ONLY_SHORT: Record<ReadOnlyCause, string> = {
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
      return conflict.detail?.reason === 'relocating'
        ? `You moved this ${noun} to This iPhone, but things in it were added or changed in the cloud.`
        : `You deleted this ${noun} here, but things in it were added or changed in the cloud.`;
    case 'readOnly':
      return READ_ONLY_TEXT[readOnlyCause(conflict)](noun);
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
      return conflict.detail?.reason === 'relocating' ? 'Moved to This iPhone, changed in the cloud' : 'Deleted here, changed in the cloud';
    case 'moveClash':
      return 'Moved here and in the cloud';
    case 'containerGone':
      return isContainer(type) ? 'Deleted in the cloud' : `Its ${PLACES[type]} was deleted in the cloud`;
    case 'readOnly':
      return READ_ONLY_SHORT[readOnlyCause(conflict)];
  }
}

/** "A", "A and B", "A, B and C". */
function names(list: readonly string[]): string {
  const shown = list.map((name) => name || 'Untitled');
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown.join('');
}

/** The menu's header: what happened, and the items the cloud added (e.g. new subtasks, #18). */
function headerText(conflict: Conflict): string {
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
function copyTexts(conflict: Conflict): readonly string[] {
  if (conflict.detail?.texts?.length) return conflict.detail.texts;
  const texts = (conflict.fields ?? []).filter((f) => f.type === 'text');
  return (['mine', 'cloud'] as const).flatMap((side) => texts.map((f) => String(f[side] ?? ''))).filter(Boolean);
}

interface Item {
  /** The draft's choice. */
  id: string;
  label: string;
  /** The menu's label once chosen. */
  short: string;
  destructive: boolean;
}

/** The menu's choices: Mine and Cloud with their values for `fields` (one side for all fields), else the options. */
function itemsOf(conflict: Conflict, format: FormatContext): Item[] {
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

/**
 * One conflict in the editor, as one row: a status icon (orange warning, green check once
 * chosen), the title over `where · what happened`, and on the trailing side a menu labelled
 * "Choose" or the choice (only the label opens it). The menu holds a header line, the choices
 * (destructive ones red, a check on the chosen one) and, when there are texts (`copyTexts`), Copy
 * in its own group (Copy never resolves anything). A failed apply shows under the title.
 */
export function ConflictRow({ conflict, draft, onDraft, error, format = {} }: {
  conflict: Conflict;
  draft: ConflictDraft;
  onDraft(next: ConflictDraft): void;
  /** Why applying it failed last time. */
  error?: string;
  format?: FormatContext;
}) {
  const { id, object } = conflict;
  const title = object.title || 'Untitled';
  const items = itemsOf(conflict, format);
  const chosen = resolutionOf(conflict, draft) ? items.find((item) => item.id === draft.choice) : undefined;
  const texts = copyTexts(conflict);
  return (
    <HStack spacing={12} modifiers={rowChrome(10)}>
      <Image systemName={chosen ? 'checkmark' : 'exclamationmark.triangle'} size={17} color={chosen ? GREEN : ORANGE}
        modifiers={[accessibilityLabel(chosen ? 'Chosen' : 'Needs a choice')]} />
      <VStack alignment="leading" spacing={2} testID={`conflict-section-${id}`}>
        <Text modifiers={[foregroundStyle('primary'), lineLimit(2)]}>{title}</Text>
        <Text modifiers={[small, secondaryText, lineLimit(1)]}>
          {[object.where, whatHappened(conflict)].filter(Boolean).join(' · ')}
        </Text>
        {error ? <Text modifiers={[small, foregroundStyle('red')]}>{error}</Text> : null}
      </VStack>
      <Spacer />
      <Menu testID={`conflict-option-${id}`} label={
        <HStack spacing={4}>
          <Text modifiers={[lineLimit(1)]}>{chosen?.short ?? 'Choose'}</Text>
          <Image systemName="chevron.up.chevron.down" size={12} />
        </HStack>
      } modifiers={[buttonStyle('borderless'), accessibilityLabel('Choose for ' + title)]}>
        {/* A menu shows a section's title as a header that can't be tapped. */}
        <Section title={headerText(conflict)}>
          {items.map((item) => (
            <Button key={item.id} testID={`conflict-option-${id}-${item.id}`} label={item.label}
              systemImage={item === chosen ? 'checkmark' : undefined} role={item.destructive ? 'destructive' : undefined}
              onPress={() => onDraft({ choice: item.id })} />
          ))}
        </Section>
        {texts.length ? (
          <Section>
            <Button testID={`conflict-copy-${id}`} label={texts.length > 1 ? 'Copy All Text' : 'Copy Text'} systemImage="doc.on.doc"
              onPress={() => void copyText(texts.join('\n\n'))} />
          </Section>
        ) : null}
      </Menu>
    </HStack>
  );
}

/** The storage issue's header line in its menu. */
const STORAGE_HEADER = 'Discarding deletes what couldn’t be read. It can’t be undone.';

/**
 * A storage issue in Sync Issues, laid out like a conflict row: the status icon, the issue's
 * message over what happens next. A failed save has nothing to choose (it goes once saving
 * recovers); unreadable saved items have a menu with **Discard**, applied on Done.
 */
export function StorageIssueRow({ issue, discard, onDiscard, error }: {
  issue: StorageIssue;
  /** Discard is chosen. */
  discard: boolean;
  /** Choosing Discard (unreadable items only). */
  onDiscard?: () => void;
  /** Why discarding failed last time. */
  error?: string;
}) {
  const { kind, message } = issue;
  const detail = kind === 'saving' ? 'Forgor keeps trying until they’re saved' : 'Kept as they are until you discard them';
  return (
    <HStack spacing={12} modifiers={rowChrome(10)}>
      <Image systemName={discard ? 'checkmark' : 'exclamationmark.triangle'} size={17} color={discard ? GREEN : ORANGE}
        modifiers={[accessibilityLabel(discard ? 'Chosen' : onDiscard ? 'Needs a choice' : 'Waiting')]} />
      <VStack alignment="leading" spacing={2} testID={`storage-issue-${kind}`}>
        <Text modifiers={[foregroundStyle('primary'), lineLimit(2)]}>{message}</Text>
        <Text modifiers={[small, secondaryText, lineLimit(2)]}>{detail}</Text>
        {error ? <Text modifiers={[small, foregroundStyle('red')]}>{error}</Text> : null}
      </VStack>
      <Spacer />
      {onDiscard ? (
        <Menu testID={`storage-option-${kind}`} label={
          <HStack spacing={4}>
            <Text modifiers={[lineLimit(1)]}>{discard ? 'Discard' : 'Choose'}</Text>
            <Image systemName="chevron.up.chevron.down" size={12} />
          </HStack>
        } modifiers={[buttonStyle('borderless'), accessibilityLabel('Choose for ' + message)]}>
          <Section title={STORAGE_HEADER}>
            <Button testID={`storage-option-${kind}-discard`} label="Discard" role="destructive"
              systemImage={discard ? 'checkmark' : undefined} onPress={onDiscard} />
          </Section>
        </Menu>
      ) : null}
    </HStack>
  );
}
