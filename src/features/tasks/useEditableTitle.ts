import { useCallback, useRef, useState } from 'react';

import { formatDue } from '../../ui/dateFormat';
import { useEditingActivity } from '../../ui/editingActivity';
import { useFieldState, useReturnKey, writeText, ZWSP } from '../../ui/returnKey';
import type { NativeField, TitleEditing } from './handoffTypes';
import { parseDatePhrase } from './parseDatePhrase';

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

/** What both systems' text fields offer through their `ref`. */
interface FieldRef {
  focus(): Promise<void>;
  blur(): Promise<void>;
  setSelection(start: number, end: number): Promise<void>;
}

/**
 * `ZWSP`, a zero-width space, is kept in an otherwise empty field:
 * - an empty vertical-axis field has no first text baseline, so in the baseline-aligned row its
 *   caret sat one line too low until the first keystroke;
 * - Backspace in an empty UITextView (and in an empty Compose field) sends no change event, so "delete
 *   the empty row" could not be detected. With the placeholder character, that Backspace deletes it,
 *   which we can see.
 * It never leaves this hook: every value reported upwards is stripped.
 * Autocapitalisation is off (product decision), so the character before the caret changes nothing.
 * The `title` mode of `useReturnKey` puts it back on the UI thread whenever the field empties.
 */
const clean = (value: string) => value.replace(/[\n\u200B]/g, '');

/** The rules of the in-place title editor, which both systems' `EditableTitle` draw. */
export function useEditableTitle({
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
  const { text, selection } = useFieldState(initialTitle === '' ? ZWSP : initialTitle);
  const [suggestion, setSuggestion] = useState<{ input: string; title: string; due: string }>();
  // A focused title is being edited: the conflict editor doesn't open over it.
  const [focused, setFocused] = useState(false);
  useEditingActivity(focused);
  const submitted = useRef(false);
  const removed = useRef(false);
  const field = useRef<FieldRef>(null);
  // Runs on the UI thread (see `useReturnKey`): the "\n" of Return is stripped and the zero-width
  // space put back in the same native update, so neither is ever drawn. Here we only decide.
  const onLine = (value: string, submit: boolean) => {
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
  };
  const onTextChange = useReturnKey(text, 'title', onLine, selection);

  const readNative = useCallback(() => {
    try {
      return clean(text.value);
    } catch {
      return undefined;
    }
  }, [text]);
  const handle = useRef<NativeField | undefined>(undefined);
  const attach = useCallback(
    (native: FieldRef | null) => {
      field.current = native;
      if (!native) {
        if (handle.current) registerField?.(uid, null, handle.current);
        // Keep the handle for a final blur delivered after detach.
        return;
      }
      handle.current = { blur: () => native.blur(), current: readNative };
      registerField?.(uid, handle.current);
    },
    [registerField, uid, readNative],
  );

  const onFocusChange = (focused: boolean) => {
    setFocused(focused);
    if (registerField && (!handle.current || (focused && !field.current))) return;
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
      // set before focus (see `focusAtEnd`); repeated in case UIKit moved it while focusing. Compose
      // doesn't move it, and there a letter typed meanwhile would end up behind the caret.
      const end = text.value.length;
      if (!selection) field.current?.setSelection(end, end).catch(() => {});
      onFocusTitle(uid, handle.current);
    } else onBlurTitle(uid, readNative() ?? drafts.get(uid) ?? '', handle.current);
  };

  /** Focuses the field with the caret at the end. The selection is sent first; both calls run in order. */
  const focusAtEnd = () => {
    const native = field.current;
    if (!native || blocked?.() || removed.current) return;
    const end = text.value.length;
    native.setSelection(end, end).catch(() => {});
    native.focus().catch(() => {});
  };

  const current = () => readNative() ?? drafts.get(uid) ?? initialTitle;
  const acceptSuggestion = () => {
    if (
      !suggestion ||
      blocked?.() ||
      submitted.current ||
      removed.current ||
      current() !== suggestion.input ||
      drafts.get(uid) !== suggestion.input
    )
      return;
    if (!onDue?.(uid, suggestion.title, suggestion.due)) return;
    drafts.set(uid, suggestion.title);
    writeText(text, selection, suggestion.title);
    setSuggestion(undefined);
  };

  return {
    text,
    selection,
    attach,
    onTextChange,
    /** Return as an action of the keyboard, which puts no "\n" into the text (Android). */
    onReturnAction: (value: string) => onLine(value, true),
    onFocusChange,
    focusAtEnd,
    /** The date phrase found in the typed title, offered as a chip. */
    suggestion: onDue && suggestion?.title
      ? { label: 'Set due: ' + formatDue(suggestion.due), accept: acceptSuggestion }
      : undefined,
  };
}
