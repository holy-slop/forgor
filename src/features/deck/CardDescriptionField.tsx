/**
 * A Deck card description edited like a Reminders note.
 *
 * - Not editing: the text renders read-only as rich text (`DescriptionEditor`, links open
 *   natively). Tapping anywhere that is not a link starts editing. An empty description is the
 *   placeholder field itself.
 * - Editing: the raw Markdown in a native multi-line field with the keyboard up. Return is a
 *   newline. Every change goes to `onChange`; leaving the field goes back to the read-only view.
 *
 * The field holds no save logic: the caller owns the draft and decides when to write it.
 */
import { VStack } from '@expo/ui/swift-ui';
import { buttonStyle } from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import { rowChrome } from '../../ui/theme';
import { DescriptionEditor, MarkdownDescriptionField } from './editor';

export function CardDescriptionField({ markdown, draft, onChange, docKey, onBlur }: {
  /** The card's server text. */
  markdown: string;
  /** The current value (the sheet's draft). */
  draft: string;
  onChange(markdown: string): void;
  docKey: string;
  /** The field lost focus. */
  onBlur?(): void;
}) {
  const [editing, setEditing] = useState(false);

  function edit() {
    setEditing(true);
  }

  // The empty placeholder field and the editing field are one element, so focusing the
  // placeholder keeps the same native field (and the keyboard).
  const content = editing || !draft ? (
    <MarkdownDescriptionField markdown={markdown} draft={draft} docKey={docKey} autoFocus={editing}
      placeholder="Description" onChange={onChange}
      onFocusChange={focused => {
        if (focused) return setEditing(true);
        setEditing(false);
        onBlur?.();
      }} />
  ) : (
    <DescriptionEditor key={docKey + draft} markdown={draft} docKey={docKey}
      testID="card-description-edit" onPress={edit} />
  );

  return (
    <VStack alignment="leading" spacing={10} modifiers={[...rowChrome(10), buttonStyle('borderless')]}>
      {content}
    </VStack>
  );
}
