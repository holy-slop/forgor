import { Button, HStack, Picker, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, font, foregroundStyle, lineLimit, pickerStyle, tag,
} from '@expo/ui/swift-ui/modifiers';

import type { Conflict } from '../../data/sync/conflicts';
import type { FieldConflict } from '../../model/merge';
import { copyText } from '../../platform/clipboard';
import { secondaryText } from '../../ui/theme';
import type { ConflictDraft, FieldDraft } from './draft';
import { formatValue, type FormatContext } from './format';
import { TextMergeRows } from './TextMergeRows';

const small = font({ textStyle: 'footnote' });

const NOUNS: Record<Conflict['object']['type'], string> = {
  task: 'reminder', list: 'list', card: 'card', stack: 'column', label: 'tag', board: 'board', comment: 'comment',
};

/** What happened, in one line, above the choices. */
export function conflictText(conflict: Conflict): string {
  const noun = NOUNS[conflict.object.type];
  switch (conflict.kind) {
    case 'fields':
      return `This ${noun} was changed here and in the cloud. Choose what to keep.`;
    case 'editedDeleted':
      return `You changed this ${noun} here, but it was deleted or archived in the cloud.`;
    case 'deletedEdited':
      return `You deleted this ${noun} here, but it was changed in the cloud.`;
    case 'orphan':
      return `This ${noun} was added here under a reminder that was deleted in the cloud.`;
    case 'moveClash':
      return `This ${noun} was moved here and in the cloud to different places.`;
    case 'containerGone':
      return conflict.object.type === 'list' || conflict.object.type === 'board' || conflict.object.type === 'stack'
        ? `This ${noun} was deleted in the cloud, but it has changes that weren’t sent.`
        : `Where this ${noun} was is gone from the cloud, so its changes can’t be sent.`;
    case 'containerDeleteChanged':
      return `You deleted this ${noun} here, but things in it were added or changed in the cloud.`;
    case 'labelGone':
      return 'A tag on this card was deleted in the cloud.';
    case 'readOnly':
      return readOnlyText(conflict, noun);
  }
}

/** readOnly has several causes: the producer says which (`detail.reason`), the owner tells boards apart. */
function readOnlyText(conflict: Conflict, noun: string): string {
  const reason = conflict.detail?.reason;
  if (reason === 'unreadable') return `This ${noun}’s saved changes can’t be read on this device, so they can’t be sent.`;
  if (conflict.object.type === 'board') {
    return conflict.owner.kind === 'boards'
      ? 'The server didn’t create this board, so it and its changes can’t be sent.'
      : 'You can no longer change this board, so its changes can’t be sent.';
  }
  if (conflict.object.type === 'task') return 'The server didn’t accept this move.';
  switch (reason) {
    case 'createRefused':
      return `The server didn’t create this ${noun}, so it and its changes can’t be sent.`;
    case 'becameReadOnly':
      return `This ${noun} became read-only, so its changes can’t be sent.`;
    case 'refused':
      return `The server didn’t accept some changes in this ${noun}.`;
    default:
      return `The server didn’t accept changes to this ${noun} (it may be read-only or no longer yours).`;
  }
}

function ScalarRow({ conflictId, field, draft, onDraft, format }: {
  conflictId: string;
  field: FieldConflict;
  draft: FieldDraft | undefined;
  onDraft(next: FieldDraft): void;
  format: FormatContext;
}) {
  return (
    <VStack alignment="leading" spacing={4}>
      <Text modifiers={[font({ textStyle: 'headline' })]}>{field.label}</Text>
      <Text modifiers={[small]}>{'Mine: ' + formatValue(field.field, field.mine, format)}</Text>
      <Text modifiers={[small]}>{'Cloud: ' + formatValue(field.field, field.cloud, format)}</Text>
      <Picker<'mine' | 'cloud' | null> testID={`conflict-choice-${conflictId}-${field.field}`} selection={draft?.choice ?? null}
        onSelectionChange={(choice) => { if (choice) onDraft({ ...draft, choice }); }}
        modifiers={[pickerStyle('segmented'), accessibilityLabel(field.label)]}>
        <Text modifiers={[tag('mine')]}>Mine</Text>
        <Text modifiers={[tag('cloud')]}>Cloud</Text>
      </Picker>
    </VStack>
  );
}

/**
 * One conflict in the editor: its title and where it lives, what happened, then the choices:
 * Mine / Cloud per scalar field, the text merge per text field, or the named options with the
 * affected items and the texts to Copy (Copy never resolves anything).
 */
export function ConflictSection({ conflict, draft, onDraft, error, format = {} }: {
  conflict: Conflict;
  draft: ConflictDraft;
  onDraft(next: ConflictDraft): void;
  /** Why applying it failed last time. */
  error?: string;
  format?: FormatContext;
}) {
  const { id, object, detail } = conflict;
  const setField = (name: string, next: FieldDraft) => onDraft({ ...draft, fields: { ...draft.fields, [name]: next } });
  return (
    <Section header={
      // The id sits on the header, not the section: an outer id would cover the controls' own.
      <VStack alignment="leading" spacing={2} testID={`conflict-section-${id}`}>
        <Text modifiers={[font({ textStyle: 'headline' }), foregroundStyle('primary')]}>{object.title || 'Untitled'}</Text>
        {object.where ? <Text modifiers={[small, secondaryText]}>{object.where}</Text> : null}
      </VStack>
    }>
      <Text modifiers={[small, secondaryText]}>{conflictText(conflict)}</Text>
      {conflict.kind === 'fields'
        ? (conflict.fields ?? []).map((field) => field.type === 'text' ? (
          <TextMergeRows key={field.field} conflictId={id} field={field} draft={draft.fields[field.field]}
            onDraft={(next) => setField(field.field, next)} />
        ) : (
          <ScalarRow key={field.field} conflictId={id} field={field} draft={draft.fields[field.field]} format={format}
            onDraft={(next) => setField(field.field, next)} />
        ))
        : (
          <Picker<string | null> testID={`conflict-option-${id}`} label="Choose" selection={draft.option ?? null}
            onSelectionChange={(option) => { if (option) onDraft({ ...draft, option }); }}
            modifiers={[pickerStyle('inline'), accessibilityLabel('Choose for ' + (object.title || 'this item'))]}>
            {(conflict.options ?? []).map((option) => (
              <Text key={option.id} modifiers={[tag(option.id)]}>{option.label}</Text>
            ))}
          </Picker>
        )}
      {detail?.affected?.length ? (
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[small, secondaryText]}>Affected</Text>
          {detail.affected.map((name, i) => <Text key={i} modifiers={[small]}>{name || 'Untitled'}</Text>)}
        </VStack>
      ) : null}
      {(detail?.texts ?? []).map((text, i) => (
        <HStack key={i} spacing={12}>
          <Text modifiers={[small, lineLimit(3)]}>{text}</Text>
          <Spacer />
          <Button label="Copy" testID={`conflict-copy-${id}-${i}`} onPress={() => void copyText(text)}
            modifiers={[buttonStyle('borderless'), accessibilityLabel('Copy ' + text)]} />
        </HStack>
      ))}
      {error ? <Text modifiers={[small, foregroundStyle('red')]}>{error}</Text> : null}
    </Section>
  );
}
