import { Button, TextField, type TextFieldRef, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  controlSize,
  frame,
  textFieldStyle,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { memo, useCallback, useRef, useState } from 'react';

import { parseDatePhrase } from './parseDatePhrase';
import { formatDue } from './TaskRowDetails';
import type { TitleEditing } from './useKeyboardHandoff';

export interface EditableTitleProps extends Partial<Pick<TitleEditing, 'blocked' | 'registerField'>> {
  label?: string;
  onDue?: (uid: string, title: string, due: string) => boolean;
  uid: string;
  initialTitle: string;
  /** Latest typed text per uid, kept in JS so a commit never depends on view lifetime. */
  drafts: Map<string, string>;
  onSubmitTitle: (uid: string, title: string) => void;
  onBlurTitle: (uid: string, title: string) => void;
  /** Called when this field actually became first responder. */
  onFocusTitle: (uid: string) => void;
  /** Backspace in an empty field (Reminders deletes the row and edits the previous one). */
  onBackspaceEmpty: (uid: string) => void;
}

/**
 * Zero-width space kept in an otherwise empty field:
 * - an empty vertical-axis field has no first text baseline, so in the baseline-aligned row its
 *   caret sat one line too low until the first keystroke;
 * - Backspace in an empty UITextView sends no change event, so "delete the empty row" could not be
 *   detected. With the placeholder character, that Backspace deletes it, which we can see.
 * It never leaves this component: every value reported upwards is stripped.
 * Autocapitalisation is off (product decision), so the character before the caret changes nothing.
 */
const ZWSP = '​';
const clean = (value: string) => value.replace(/[\n​]/g, '');

/**
 * The in-place editor. Mounted (keyed by uid) only for the row being edited (and a retiring one),
 * so every other row stays a cheap `Text` view.
 *
 * Keyboard-dip workaround (pure Expo UI): a single-line SwiftUI TextField resigns first
 * responder on Return, and the next row's field can only take focus after a JS round trip,
 * so the keyboard starts to hide in between. A vertical-axis field inserts "\n" on Return
 * instead of resigning; we strip it in `onTextChange` and treat it as submit. The screen
 * keeps this field mounted (still focused) until the new row's field reports focus, so
 * UIKit hands first responder over directly and the keyboard stays up.
 */
export const EditableTitle = memo(function EditableTitle({
  label,
  onDue,
  uid,
  blocked,
  registerField,
  initialTitle,
  drafts,
  onSubmitTitle,
  onBlurTitle,
  onFocusTitle,
  onBackspaceEmpty,
}: EditableTitleProps) {
  const text = useNativeState(initialTitle === '' ? ZWSP : initialTitle);
  const [suggestion, setSuggestion] = useState<{ input: string; title: string; due: string }>();
  const chip = suggestion ? 'Set due: ' + formatDue(suggestion.due) : '';
  const submitted = useRef(false);
  const removed = useRef(false);
  const field = useRef<TextFieldRef>(null);

  const attach = useCallback(
    (native: TextFieldRef | null) => {
      field.current = native;
      registerField?.(uid, native);
    },
    [registerField, uid],
  );

  // `text.value` is the native-side truth; `drafts` is the JS mirror used after unmount.
  const current = () => {
    try {
      return clean(text.value);
    } catch {
      return drafts.get(uid) ?? initialTitle;
    }
  };

  return (
    <>
      <TextField
        ref={attach}
        testID={`title-input-${uid}`}
        text={text}
        axis="vertical"
        autoFocus
        // A blank (not empty) placeholder gives the field a text line even when it is truly empty:
        // for the moment between Backspace removing the zero-width space and the row going away,
        // the caret stays on its line instead of dropping one.
        placeholder=" "
        onTextChange={(value) => {
          if (blocked?.() || removed.current) return;
          if (value.includes('\n')) {
            const title = clean(value);
            text.value = title === '' ? ZWSP : title;
            drafts.set(uid, title);
            if (!submitted.current) {
              submitted.current = true;
              onSubmitTitle(uid, title);
            }
            return;
          }
          submitted.current = false;
          const wasEmpty = drafts.get(uid) === '' || (initialTitle === '' && !drafts.has(uid));
          if (value === '') {
            if (wasEmpty) {
              // Only the placeholder character was there: Backspace on an empty row. Put the
              // placeholder back at once so the caret stays on its line (an empty field drops it
              // a line) while the screen hands focus to the previous row and removes this one.
              removed.current = true;
              text.value = ZWSP;
              drafts.set(uid, '');
              onBackspaceEmpty(uid);
              return;
            }
            // The last real character was deleted: put the placeholder back for the next Backspace.
            text.value = ZWSP;
          }
          drafts.set(uid, clean(value));
          if (onDue) {
            const input = clean(value);
            const match = parseDatePhrase(input, new Date(), Intl.DateTimeFormat().resolvedOptions().locale);
            setSuggestion(match ? { ...match, input } : undefined);
          }
        }}
        onFocusChange={(focused) => {
          if (blocked?.()) {
            if (focused) field.current?.blur().catch(() => {});
            return;
          }
          if (removed.current) {
            if (!focused) onBlurTitle(uid, ''); // a blank title deletes the row
            return;
          }
          if (focused) {
            // Cursor at the end (otherwise CI typing landed after the first character). The native
            // side clamps to the text length (counted in Characters), so this is "the end".
            const end = text.value.length;
            field.current?.setSelection(end, end).catch(() => {});
            onFocusTitle(uid);
          } else onBlurTitle(uid, current());
        }}
        modifiers={[
          ...(label ? [accessibilityLabel(label)] : []),
          textFieldStyle('plain'),
          textInputAutocapitalization('never'),
          frame({ maxWidth: Infinity, alignment: 'leading' }),
        ]}
      />
      {onDue && suggestion?.title ? (
        <Button
          label={chip}
          testID={'suggest-due-' + uid}
          modifiers={[buttonStyle('bordered'), controlSize('small'), accessibilityLabel(chip)]}
          onPress={() => {
            if (
              blocked?.() ||
              submitted.current ||
              removed.current ||
              current() !== suggestion.input ||
              drafts.get(uid) !== suggestion.input
            )
              return;
            if (!onDue(uid, suggestion.title, suggestion.due)) return;
            drafts.set(uid, suggestion.title);
            text.value = suggestion.title;
            setSuggestion(undefined);
          }}
        />
      ) : null}
    </>
  );
});
