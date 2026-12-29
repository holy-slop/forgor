import { useEffect, useState } from 'react';

/**
 * Return in a single-line text field without the keyboard dipping or the caret jumping. The part both
 * systems share: import it from `./returnKey`, which adds each system's text state.
 *
 * - A horizontal SwiftUI `TextField` resigns first responder on Return (`onSubmit`), so the
 *   keyboard starts to hide. A vertical-axis field inserts "\n" instead, which keeps focus.
 * - If JS strips that "\n" in a plain `onTextChange`, the newline is drawn first (the caret drops a
 *   line, the field may grow) and jumps back a JS round trip later.
 * - `@expo/ui` runs an `onTextChange` marked `'worklet'` synchronously on the UI thread, inside
 *   the native text update (TextFieldView.swift:306-308, WorkletCallback.swift `execute`), and a
 *   `useNativeState` write from there applies at once (ExpoUIModule.swift `setValue`, main thread).
 *   So the worklet below rewrites the text before SwiftUI lays the field out again, and only then
 *   tells JS what happened.
 * - Compose does the same with a multi-line `BasicTextField` (TextFieldShared.kt, `onValueChange`), but
 *   keeps the caret as a number of its own: after the worklet put `ZWSP` into an emptied field the caret
 *   would stay in front of it, where Backspace deletes nothing. So there the worklet moves it as well.
 */

/**
 * Zero-width space kept in an otherwise empty title field, so Backspace on an empty row can be
 * seen (it deletes this character) and the caret sits on the text line. See `EditableTitle`.
 */
export const ZWSP = '\u200B';

/**
 * What the field does with Return:
 * - `title`: keep the text without the newline; an empty field keeps `ZWSP` (also put back when
 *   Backspace empties the field);
 * - `clear`: empty the field (add-a-tag, add-a-subtask rows);
 * - `keep`: keep the text without the newline;
 * - `space`: the newline becomes a space, then the text is trimmed (card title).
 */
export type ReturnMode = 'title' | 'clear' | 'keep' | 'space';

export interface LineEdit {
  /** The value held a newline: Return was pressed (or multi-line text was pasted). */
  submit: boolean;
  /** The text to put into the field now, if it must change. */
  write?: string;
}

/** Pure, and a worklet, so it runs on either thread. */
export function lineEdit(value: string, mode: ReturnMode): LineEdit {
  'worklet';
  if (value.indexOf('\n') !== -1) {
    if (mode === 'clear') return { submit: true, write: '' };
    if (mode === 'space') return { submit: true, write: value.replace(/\n/g, ' ').trim() };
    if (mode === 'keep') return { submit: true, write: value.replace(/\n/g, '') };
    const title = value.replace(/[\n\u200B]/g, '');
    return { submit: true, write: title === '' ? ZWSP : title };
  }
  if (mode === 'title' && value === '') return { submit: false, write: ZWSP };
  return { submit: false };
}

/** The `useNativeState` text a text field of either system is bound to. */
export interface TextState {
  value: string;
}

/** The caret or selection of a Compose text field, also a `useNativeState`. */
export interface SelectionState {
  value: { start: number; end: number };
}

/** Replaces the field's text and puts the caret at its end. A worklet, for either thread. */
export function writeText(state: TextState, selection: SelectionState | undefined, value: string) {
  'worklet';
  state.value = value;
  if (selection) selection.value = { start: value.length, end: value.length };
}

type ScheduleOnRN = <A extends unknown[]>(fn: (...args: A) => void, ...args: A) => void;

/**
 * `react-native-worklets` is in Expo Go, but its JS needs the native module, which Jest lacks.
 * Without it `@expo/ui` treats the worklet as a plain JS callback (TextField/index.tsx
 * `isWorkletFunction`), and the same code then runs on the JS thread.
 */
let scheduleOnRN: ScheduleOnRN | undefined;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional, see above
  scheduleOnRN = require('react-native-worklets').scheduleOnRN;
} catch {
  scheduleOnRN = undefined;
}

/** The worklet itself; module level so it captures only what it needs. */
function returnKeyWorklet(
  text: TextState,
  selection: SelectionState | undefined,
  mode: ReturnMode,
  deliver: (value: string, submit: boolean) => void,
): (value: string) => void {
  return (value: string) => {
    'worklet';
    const edit = lineEdit(value, mode);
    if (edit.write !== undefined) writeText(text, selection, edit.write);
    // On the UI runtime (`__RUNTIME_KIND` 2) hop to JS; run as a plain JS callback, call directly.
    const runtime = (globalThis as { __RUNTIME_KIND?: number }).__RUNTIME_KIND ?? 1;
    if (scheduleOnRN && runtime !== 1) scheduleOnRN(deliver, value, edit.submit);
    else deliver(value, edit.submit);
  };
}

/**
 * An `onTextChange` (Compose: `onValueChange`) for a multi-line text field bound to `text` and, in
 * Compose, `selection`. It applies `lineEdit` to the native text synchronously, then calls `onLine` on
 * the JS thread with the raw value the field reported and whether it was a Return. `onLine` must not
 * write the text the worklet already wrote.
 *
 * The returned worklet is created once, so `@expo/ui` serializes it once: the states and `mode` are
 * read on the first render (like `useNativeState`'s initial value), and it always calls the
 * latest `onLine`.
 */
export function useReturnKey(
  text: TextState,
  mode: ReturnMode,
  onLine: (value: string, submit: boolean) => void,
  selection?: SelectionState,
): (value: string) => void {
  const [key] = useState(() => createReturnKey(text, selection, mode, onLine));
  useEffect(() => key.handle(onLine));
  return key.worklet;
}

/** Module-level factory (React Compiler lint): the worklet plus a setter for its JS handler. */
function createReturnKey(
  text: TextState,
  selection: SelectionState | undefined,
  mode: ReturnMode,
  onLine: (value: string, submit: boolean) => void,
) {
  let handler = onLine;
  return {
    worklet: returnKeyWorklet(text, selection, mode, (value, submit) => handler(value, submit)),
    handle(next: typeof onLine) {
      handler = next;
    },
  };
}
