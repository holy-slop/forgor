import { useCallback, useRef, useState } from 'react';

import { formatDue } from '../../ui/dateFormat';
import { useEditingActivity } from '../../ui/editingActivity';
import { writeText, type TextState } from '../../ui/lineEdit';
import type { EditedRow, NativeField, TitleEditing } from './handoffTypes';
import { parseDatePhrase } from './parseDatePhrase';
import type { RowsAround } from './rowsAround';

export interface EditableTitleProps extends Partial<Pick<TitleEditing, 'blocked' | 'registerField'>> {
  label?: string;
  onDue?: (uid: string, title: string, due: string) => boolean;
  uid: string;
  initialTitle: string;
  /** Android: where Backspace leads. Without it, typing right after a Backspace in an empty title is lost. */
  around?: RowsAround;
  /** Android: the user typed. Its list doesn't scroll back to the field by itself. */
  onType?: () => void;
  /** Latest typed text per uid, kept in JS so a commit never depends on view lifetime. */
  drafts: Map<string, string>;
  /** Return. The answer is the next row: without it, what is typed or pasted for it already is lost. */
  onSubmitTitle: ((uid: string, title: string, orAdd?: boolean) => EditedRow | undefined) | ((uid: string, title: string, orAdd?: boolean) => void);
  onBlurTitle: TitleEditing['blurTitle'];
  /** Called when this field actually became first responder. */
  onFocusTitle: TitleEditing['focusTitle'];
  /** Backspace in an empty field (discards a new draft and edits the previous one). The answer is as for Return. */
  onBackspaceEmpty: TitleEditing['backspaceEmpty'] | ((uid: string, to?: string, isHeld?: boolean) => void);
  /** Android: Backspace in the emptied title of a card, which isn't deleted without a question. */
  onAskDelete?: (uid: string) => void;
}

/** What a text field offers through its `ref`. */
interface FieldRef {
  /** Absent where the field takes the focus itself. */
  focus?(): Promise<void>;
  blur(): Promise<void>;
  settle?(): void;
  /** Absent where focusing leaves the caret alone. */
  setSelection?(start: number, end: number): Promise<void>;
}

/**
 * `ZWSP`, a zero-width space, is kept in an otherwise empty field:
 * - an empty vertical-axis field has no first text baseline, so in the baseline-aligned row its
 *   caret sat one line too low until the first keystroke;
 * - Backspace in an empty UITextView sends no change event, so "delete the empty row" could not be
 *   detected. With the placeholder character, that Backspace deletes it, which we can see. The Android
 *   field does the same itself (TitleLines.kt).
 * It never leaves this hook: every value reported upwards is stripped.
 * Autocapitalisation is off (product decision), so the character before the caret changes nothing.
 * The `title` mode of `useReturnKey` puts it back on the UI thread whenever the field empties.
 */
const clean = (value: string) => value.replace(/[\n\u200B]/g, '');

/**
 * The rules of the in-place title editor for one row; both systems' `EditableTitle` draw it. `text` is
 * what the native field holds. `hasFocus`: the field already has the focus, from the row before.
 *
 * `registersOnAppear`, on iOS: a row far down is mounted long before the lazy List shows it. Its field registers
 * only once it is there, because a registered field that gets no focus ends the new row's edit (the deadline).
 */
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
}: EditableTitleProps, text: TextState, { hasFocus = false, registersOnAppear = false }: { hasFocus?: boolean; registersOnAppear?: boolean } = {}) {
  const [suggestion, setSuggestion] = useState<{ input: string; title: string; due: string }>();
  // A focused title is being edited: the conflict editor doesn't open over it.
  const [focused, setFocused] = useState(hasFocus);
  useEditingActivity(focused);
  const submitted = useRef(false);
  const removed = useRef(false);
  const field = useRef<FieldRef>(null);
  const onBackspace = (isHeld?: boolean) => {
    if (blocked?.() || removed.current) return;
    removed.current = true;
    drafts.set(uid, '');
    // The answer names the row itself if it stays.
    if (onBackspaceEmpty(uid, undefined, isHeld)?.uid === uid) removed.current = false;
  };
  /**
   * iOS: several pasted lines, of which the field has the first. Each goes on to the next as Return would. The
   * new rows between get no field, and the last one's starts with its line. Android's field does this itself.
   */
  const paste = (lines: string[]) => {
    let row = uid;
    let done = 0;
    if (!blocked?.() && !removed.current) {
      submitted.current = true;
      for (; done < lines.length - 1; done++) {
        drafts.set(row, lines[done]);
        const next = onSubmitTitle(row, lines[done]);
        if (!next || next.uid === row) break;
        row = next.uid;
      }
    }
    // Where no next row came, the rest stays here, on one line.
    const rest = lines.slice(done).join(' ');
    drafts.set(row, rest);
    if (row === uid) writeText(text, undefined, rest);
  };
  // Runs on the UI thread (see `useReturnKey`): the "\n" of Return is stripped and the zero-width
  // space put back in the same native update, so neither is ever drawn. Here we only decide.
  const onLine = (value: string, submit: boolean, lines?: string[], isHeld?: boolean) => {
    if (lines) return paste(lines);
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
      onBackspace(isHeld);
      return;
    }
    drafts.set(uid, title);
    if (onDue) {
      const match = parseDatePhrase(title, new Date(), Intl.DateTimeFormat().resolvedOptions().locale);
      setSuggestion(match ? { ...match, input: title } : undefined);
    }
  };

  const readNative = useCallback(() => {
    try {
      return clean(text.value);
    } catch {
      return undefined;
    }
  }, [text]);
  const handle = useRef<NativeField | undefined>(undefined);
  const appeared = useRef(!registersOnAppear);
  function appear() {
    if (appeared.current || !handle.current) return;
    appeared.current = true;
    registerField?.(uid, handle.current);
  }
  const attach = useCallback(
    (native: FieldRef | null) => {
      field.current = native;
      if (!native) {
        if (handle.current) registerField?.(uid, null, handle.current);
        // Keep the handle for a final blur delivered after detach.
        return;
      }
      handle.current = { blur: () => native.blur(), current: readNative, ...(native.settle && { settle: native.settle }) };
      if (appeared.current) registerField?.(uid, handle.current);
    },
    [registerField, uid, readNative],
  );

  const onFocusChange = (focused: boolean) => {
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
      // set before focus (see `focusAtEnd`); repeated in case UIKit moved it while focusing.
      const end = text.value.length;
      field.current?.setSelection?.(end, end).catch(() => {});
      onFocusTitle(uid, handle.current);
    } else onBlurTitle(uid, readNative() ?? drafts.get(uid) ?? '', handle.current);
  };

  /** The field is on the screen: focuses it with the caret at the end. The selection is sent first; both calls run in order. */
  const focusAtEnd = () => {
    const native = field.current;
    appear();
    if (!native || blocked?.() || removed.current) return;
    const end = text.value.length;
    native.setSelection?.(end, end).catch(() => {});
    native.focus?.().catch(() => {});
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
    writeText(text, undefined, suggestion.title);
    setSuggestion(undefined);
  };

  return {
    attach,
    /** The field's new raw text, whether it was a Return, and the lines if several were pasted. */
    onLine,
    onFocusChange,
    focusAtEnd,
    /** The date phrase found in the typed title, offered as a chip. */
    suggestion: onDue && suggestion?.title
      ? { label: 'Set due: ' + formatDue(suggestion.due), accept: acceptSuggestion }
      : undefined,
  };
}
