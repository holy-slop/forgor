/**
 * Plain-Markdown editing of a Deck description ("Edit as Markdown"): the fallback for descriptions
 * the rich editor would damage (`chooseEditorMode(markdown) === 'markdown'`), and an option for
 * people who prefer raw Markdown. A SwiftUI `TextField` that grows vertically; place it in a `Form`
 * section or a `ScrollView`. The text is never normalized, so the dirty baseline is the original.
 */
import { TextField, type TextFieldRef, useNativeState } from '@expo/ui/swift-ui';
import { accessibilityLabel, autocorrectionDisabled, font, textInputAutocapitalization } from '@expo/ui/swift-ui/modifiers';
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';

import { decideSave, isDirty, type SaveDecision } from './dirty';

export interface MarkdownDescriptionFieldRef {
  focus(): void;
  blur(): void;
  /** Write only when `write` is true; otherwise the original stays byte for byte. */
  decideSave(): SaveDecision;
}

export interface MarkdownDescriptionFieldProps {
  /** The server text (the dirty baseline). */
  markdown: string;
  /** Identity of the document; a new key resets the field to `markdown` (or `draft`). */
  docKey: string;
  /** A draft the caller holds for this `docKey`, shown instead of `markdown`. */
  draft?: string | null;
  placeholder?: string;
  autoFocus?: boolean;
  onChange?: (markdown: string, info: { dirty: boolean }) => void;
  onDirtyChange?: (dirty: boolean) => void;
  ref?: Ref<MarkdownDescriptionFieldRef>;
}

/** Field state for one document; a new document gets a new instance (see `key` below). */
function createTracker(original: string, initial: string) {
  let text = initial;
  let dirty = isDirty(original, initial);
  return {
    get text() {
      return text;
    },
    /** Returns whether the dirty flag changed. */
    update(next: string): boolean {
      text = next;
      const was = dirty;
      dirty = isDirty(original, next);
      return was !== dirty;
    },
    get dirty() {
      return dirty;
    },
  };
}

export function MarkdownDescriptionField(props: MarkdownDescriptionFieldProps) {
  // A new document remounts the field, so its native text state starts over.
  return <Field key={props.docKey} {...props} />;
}

function Field({ markdown, draft, placeholder, autoFocus, onChange, onDirtyChange, ref }: MarkdownDescriptionFieldProps) {
  const initial = draft ?? markdown;
  const text = useNativeState(initial);
  const [tracker] = useState(() => createTracker(markdown, initial));
  const field = useRef<TextFieldRef>(null);

  const initialCallback = useRef(onDirtyChange);
  useEffect(() => {
    initialCallback.current?.(tracker.dirty);
  }, [tracker]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => void field.current?.focus(),
      blur: () => void field.current?.blur(),
      decideSave: () => decideSave(markdown, markdown, tracker.text),
    }),
    [markdown, tracker]
  );

  return (
    <TextField
      ref={field}
      testID="markdown-description"
      text={text}
      axis="vertical"
      autoFocus={autoFocus}
      placeholder={placeholder}
      onTextChange={(value) => {
        const dirtyChanged = tracker.update(value);
        onChange?.(value, { dirty: tracker.dirty });
        if (dirtyChanged) onDirtyChange?.(tracker.dirty);
      }}
      modifiers={[
        accessibilityLabel('Markdown description'),
        font({ design: 'monospaced', size: 15 }),
        // Markdown syntax must stay as typed: no autocapitalisation (product rule), no autocorrect.
        textInputAutocapitalization('never'),
        autocorrectionDisabled(true),
      ]}
    />
  );
}
