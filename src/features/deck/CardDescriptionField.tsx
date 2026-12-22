/**
 * A Deck card description edited like a Reminders note (spec 16, approach C).
 *
 * - Not editing: the text renders read-only as rich text (`DescriptionEditor`, links open
 *   natively). Tapping anywhere that is not a link starts editing. An empty description is the
 *   placeholder field itself.
 * - Editing: the raw Markdown in a native multi-line field with the keyboard up. Return is a
 *   newline. Every change goes to `onChange`; leaving the field goes back to the read-only view.
 *
 * The field holds no save logic: the caller owns the draft and decides when to write it. While a
 * save is pending (`recovery.pending`) it cannot be edited.
 */
import { Button, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, disabled } from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import { rowChrome } from '../../ui/theme';
import { DescriptionEditor, MarkdownDescriptionField } from './editor';

/** A description save the controller kept after it failed (or while it is still running). */
export interface DescriptionRecovery {
  pending: boolean;
  markdown: string;
  onDiscard(): void;
}

export function CardDescriptionField({ markdown, draft, onChange, docKey, onBlur, recovery }: {
  /** The card's server text. */
  markdown: string;
  /** The current value (the sheet's draft). */
  draft: string;
  onChange(markdown: string): void;
  docKey: string;
  /** The field lost focus. */
  onBlur?(): void;
  /** Shows "Resume Draft" / "Discard Draft" for a failed save. */
  recovery?: DescriptionRecovery;
}) {
  const [editing, setEditing] = useState(false);
  // A native field takes its text only when it mounts: Resume mounts a new one with the draft.
  const [resumed, setResumed] = useState(0);

  function edit() {
    if (!recovery?.pending) setEditing(true);
  }

  function resume() {
    if (!recovery) return;
    onChange(recovery.markdown);
    setResumed(count => count + 1);
    setEditing(true);
  }

  const notice = editing || !recovery ? null : recovery.pending ? <Text>Saving description…</Text> : (
    <VStack alignment="leading" spacing={10} modifiers={[buttonStyle('borderless')]}>
      <Text>Couldn’t save description. Your draft is available.</Text>
      <Button label="Resume Draft" testID="resume-description" onPress={resume}
        modifiers={[accessibilityLabel('Resume description draft')]} />
      <Button label="Discard Draft" role="destructive" testID="discard-description-draft"
        onPress={recovery.onDiscard} modifiers={[accessibilityLabel('Discard description draft')]} />
    </VStack>
  );

  // The empty placeholder field and the editing field are one element, so focusing the
  // placeholder keeps the same native field (and the keyboard).
  const content = editing || !draft ? (
    <MarkdownDescriptionField key={resumed} markdown={markdown} draft={draft} docKey={docKey} autoFocus={editing}
      placeholder="Description" onChange={onChange}
      onFocusChange={focused => {
        if (focused) return setEditing(true);
        setEditing(false);
        onBlur?.();
      }} />
  ) : (
    <DescriptionEditor key={docKey + draft} markdown={draft} docKey={docKey} editable={false} layout="inline"
      testID="card-description-edit" onPress={edit} />
  );

  // While a save runs nothing can be typed (it could not be saved and would be lost).
  return (
    <VStack alignment="leading" spacing={10}
      modifiers={[...rowChrome(10), buttonStyle('borderless'), disabled(!!recovery?.pending)]}>
      {notice}
      {content}
    </VStack>
  );
}
