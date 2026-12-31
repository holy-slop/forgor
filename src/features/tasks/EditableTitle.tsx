import { Button, TextField, type TextFieldRef, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  controlSize,
  frame,
  onAppear,
  textFieldStyle,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { memo, useCallback, useRef, useState } from 'react';

import { formatDue } from '../../ui/dateFormat';
import { useEditingActivity } from '../../ui/editingActivity';
import { useReturnKey, ZWSP } from '../../ui/returnKey';
import { parseDatePhrase } from './parseDatePhrase';
import type { NativeField, TitleEditing } from './useKeyboardHandoff';

export interface EditableTitleProps extends Partial<Pick<TitleEditing, 'blocked' | 'registerField'>> {
  label?: string;
  onDue?: (uid: string, title: string, due: string) => boolean;
  uid: string;
  initialTitle: string;
  /** Latest typed text per uid, kept in JS so a commit never depends on view lifetime. */
  drafts: Map<string, string>;
  onSubmitTitle: (uid: string, title: string) => void;
  onBlurTitle: TitleEditing['blurTitle'];
  /** Called when this field actually became first responder. */
  onFocusTitle: TitleEditing['focusTitle'];
  /** Backspace in an empty field (discards a new draft and edits the previous one). */
  onBackspaceEmpty: (uid: string) => void;
}

/**
 * `ZWSP`, a zero-width space, is kept in an otherwise empty field:
 * - an empty vertical-axis field has no first text baseline, so in the baseline-aligned row its
 *   caret sat one line too low until the first keystroke;
 * - Backspace in an empty UITextView sends no change event, so "delete the empty row" could not be
 *   detected. With the placeholder character, that Backspace deletes it, which we can see.
 * It never leaves this component: every value reported upwards is stripped.
 * Autocapitalisation is off (product decision), so the character before the caret changes nothing.
 * The `title` mode of `useReturnKey` puts it back on the UI thread whenever the field empties.
 */
const clean = (value: string) => value.replace(/[\n\u200B]/g, '');

/**
 * The in-place editor. Mounted (keyed by uid) only for the row being edited (and a retiring one),
 * so every other row stays a cheap `Text` view.
 *
 * Keyboard-dip workaround (pure Expo UI): a single-line SwiftUI TextField resigns first
 * responder on Return, and the next row's field can only take focus after a JS round trip,
 * so the keyboard starts to hide in between. A vertical-axis field inserts "\n" on Return
 * instead of resigning; an `onTextChange` worklet (`useReturnKey`) strips it on the UI thread
 * before it is drawn, and JS treats it as submit. The screen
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
  // A focused title is being edited: the conflict editor doesn't open over it.
  const [focused, setFocused] = useState(false);
  useEditingActivity(focused);
  const chip = suggestion ? 'Set due: ' + formatDue(suggestion.due) : '';
  const submitted = useRef(false);
  const removed = useRef(false);
  const field = useRef<TextFieldRef>(null);
  // Runs on the UI thread (see `useReturnKey`): the "\n" of Return is stripped and the zero-width
  // space put back in the same native update, so neither is ever drawn. Here we only decide.
  const onTextChange = useReturnKey(text, 'title', (value, submit) => {
    if (blocked?.() || removed.current) return;
    const title = clean(value);
    if (submit) {
      drafts.set(uid, title);
      if (!submitted.current) {
        submitted.current = true;
        onSubmitTitle(uid, title);
      }
      return;
    }
    submitted.current = false;
    const wasEmpty = drafts.get(uid) === '' || (initialTitle === '' && !drafts.has(uid));
    if (value === '' && wasEmpty) {
      // Only the placeholder character was there: Backspace on an empty row. The worklet already
      // put the character back, so the caret stays on its line while the screen hands focus to
      // the previous row and removes this one.
      removed.current = true;
      drafts.set(uid, '');
      onBackspaceEmpty(uid);
      return;
    }
    drafts.set(uid, title);
    if (onDue) {
      const match = parseDatePhrase(title, new Date(), Intl.DateTimeFormat().resolvedOptions().locale);
      setSuggestion(match ? { ...match, input: title } : undefined);
    }
  });

  const readNative = useCallback(() => {
    try {
      return clean(text.value);
    } catch {
      return undefined;
    }
  }, [text]);
  const handle = useRef<NativeField | undefined>(undefined);
  // A row far down is mounted long before the lazy List shows it. Its field registers only once it
  // is there, because a registered field that gets no focus ends the new row's edit (the deadline).
  const appeared = useRef(false);
  function appear() {
    if (appeared.current || !handle.current) return;
    appeared.current = true;
    registerField?.(uid, handle.current);
  }
  const attach = useCallback(
    (native: TextFieldRef | null) => {
      field.current = native;
      if (!native) {
        if (handle.current) registerField?.(uid, null, handle.current);
        // Keep the handle for a final blur delivered after detach.
        return;
      }
      handle.current = { blur: () => native.blur(), current: readNative };
      if (appeared.current) registerField?.(uid, handle.current);
    },
    [registerField, uid, readNative],
  );

  const current = () => readNative() ?? drafts.get(uid) ?? initialTitle;

  return (
    <>
      <TextField
        ref={attach}
        testID={`title-input-${uid}`}
        text={text}
        axis="vertical"
        // A blank (not empty) placeholder gives the field a text line even when it is truly empty:
        // for the moment between Backspace removing the zero-width space and the row going away,
        // the caret stays on its line instead of dropping one.
        placeholder=" "
        onTextChange={onTextChange}
        onFocusChange={(focused) => {
          setFocused(focused);
          if (registerField && (!handle.current || (focused && !field.current))) return;
          if (focused) appear();
          if (blocked?.()) {
            if (focused) field.current?.blur().catch(() => {});
            return;
          }
          if (removed.current) {
            if (!focused) onBlurTitle(uid, '', handle.current);
            return;
          }
          if (focused) {
            // Cursor at the end (otherwise CI typing landed after the first character). The native
            // side clamps to the text length (counted in Characters), so this is "the end". Already
            // set before focus (see `onAppear`); repeated in case UIKit moved it while focusing.
            const end = text.value.length;
            field.current?.setSelection(end, end).catch(() => {});
            onFocusTitle(uid, handle.current);
          } else onBlurTitle(uid, readNative() ?? drafts.get(uid) ?? '', handle.current);
        }}
        modifiers={[
          // Focus from here, not with `autoFocus`: `@expo/ui` applies a selection only when it
          // changes after the field's first render, and `autoFocus` focuses during that render, so
          // the caret first showed at the start and jumped to the end a JS round trip later. The
          // selection is sent first; both calls run on the main queue in this order.
          onAppear(() => {
            const native = field.current;
            appear();
            if (!native || blocked?.() || removed.current) return;
            const end = text.value.length;
            native.setSelection(end, end).catch(() => {});
            native.focus().catch(() => {});
          }),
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
