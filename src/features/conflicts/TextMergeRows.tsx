import { Picker, Text, TextField, useNativeState, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, font, lineLimit, pickerStyle, tag, textFieldStyle, textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { useRef } from 'react';

import type { FieldConflict } from '../../model/merge';
import { secondaryText } from '../../ui/theme';
import { chooseHunk, editText, generatedText, hunksOf, mergedText, type FieldDraft, type HunkChoice } from './draft';

const small = font({ textStyle: 'footnote' });
const shown = (text: string) => (text ? text : '(empty)');

/**
 * A text field's merge (docs/architecture.md, "Conflicts"): the auto-merged text with its open
 * changes marked, then one row per conflicting change (original, mine, cloud and a Mine / Cloud /
 * Both picker), then the resulting text, editable. A hunk choice regenerates the text unless it was
 * edited by hand. Mount it under a key that changes with the conflict (`draftKey`): the field
 * starts from the draft it mounts with.
 */
export function TextMergeRows({ conflictId, field, draft, onDraft }: {
  conflictId: string;
  field: FieldConflict;
  draft: FieldDraft | undefined;
  onDraft(next: FieldDraft): void;
}) {
  const text = useNativeState(mergedText(field, draft));
  // The draft as this field's handlers last left it: a text event can arrive before the render of
  // a hunk choice, and must not read the regenerated text as a hand edit.
  const latest = useRef(draft);
  const update = (next: FieldDraft) => {
    latest.current = next;
    onDraft(next);
  };
  const hunks = hunksOf(field);
  let n = 0;
  const preview = hunks.map((h) => (h.kind === 'ok' ? h.text : `[${++n}]`)).join('');
  const conflicts = hunks.flatMap((h) => (h.kind === 'conflict' ? [h] : []));
  const id = `${conflictId}-${field.field}`;
  return (
    <>
      <VStack alignment="leading" spacing={4}>
        <Text modifiers={[font({ textStyle: 'headline' })]}>{field.label}</Text>
        <Text modifiers={[small, secondaryText, lineLimit(6)]}>{'Merged: ' + preview}</Text>
      </VStack>
      {conflicts.map((hunk, i) => (
        <VStack key={i} alignment="leading" spacing={4}>
          <Text modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' })]}>{`Change [${i + 1}]`}</Text>
          <Text modifiers={[small, secondaryText]}>{'Original: ' + shown(hunk.base)}</Text>
          <Text modifiers={[small]}>{'Mine: ' + shown(hunk.mine)}</Text>
          <Text modifiers={[small]}>{'Cloud: ' + shown(hunk.cloud)}</Text>
          <Picker<HunkChoice | null> testID={`conflict-hunk-${id}-${i}`} selection={draft?.hunks?.[i] ?? null}
            onSelectionChange={(choice) => {
              if (!choice) return;
              const next = chooseHunk(field, latest.current, i, choice);
              update(next);
              if (next.text === undefined) text.set(generatedText(field, next));
            }}
            modifiers={[pickerStyle('segmented'), accessibilityLabel(`${field.label}, change ${i + 1}`)]}>
            <Text modifiers={[tag('mine')]}>Mine</Text>
            <Text modifiers={[tag('cloud')]}>Cloud</Text>
            <Text modifiers={[tag('both')]}>Both</Text>
          </Picker>
        </VStack>
      ))}
      <VStack alignment="leading" spacing={4}>
        <Text modifiers={[small, secondaryText]}>Result</Text>
        <TextField testID={`conflict-text-${id}`} text={text} axis="vertical" placeholder={field.label}
          onTextChange={(value) => update(editText(field, latest.current, value))}
          modifiers={[
            textFieldStyle('plain'),
            // Titles stay as typed, like everywhere in the app; notes and descriptions are prose.
            ...(field.unit === 'lines' ? [] : [textInputAutocapitalization('never')]),
            accessibilityLabel(field.label + ', result'),
          ]} />
      </VStack>
    </>
  );
}
