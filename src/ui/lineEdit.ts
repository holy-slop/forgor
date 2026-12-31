import { useEffect, useState } from 'react';

/**
 * Return in a single-line text field without the keyboard dipping or the caret jumping. The part both
 * systems share: import it from `./returnKey`, which adds iOS's text state.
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
 *   Backspace empties the field). Of several pasted lines it keeps the first;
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
  /** Several lines were pasted: the text as it falls into them. Not in the modes that join lines. */
  lines?: string[];
  /** The value for JS, if not as reported: a Return is one "\n" at the end, whichever line break it was. */
  returned?: string;
}

/** An edit that put line breaks into a text. */
interface BrokenText {
  /** The whole text without them, as after Return. */
  joined: string;
  /** What the breaks make of it, trimmed and without the blank ones: a paste, if there are several. */
  lines: string[];
}

/**
 * What an edit from `before` to `value` broke into lines; undefined if it put no line break in. Only what it
 * put in counts: a title from elsewhere may have a line break of its own. A Return is one line, wherever in the
 * text, and so is a word with one behind it, as dictation and some keyboards send it: there the breaks at the end
 * of what was put in part nothing. Behind several lines they do: whole lines were pasted in front of the text
 * behind the caret, or over a text that ends like them. BrokenText.kt has the same rule, and knows the selection.
 */
export function brokenText(before: string, value: string): BrokenText | undefined {
  'worklet';
  const old = before.replace(/\u200B/g, '');
  const now = value.replace(/\u200B/g, '');
  const shorter = Math.min(old.length, now.length);
  let start = 0;
  while (start < shorter && old[start] === now[start]) start++;
  let end = 0;
  while (end < shorter - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  const head = now.slice(0, start);
  const tail = now.slice(now.length - end);
  const parts = now.slice(start, now.length - end).split(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/);
  if (parts.length === 1) return undefined;
  const joined = head + parts.join('') + tail;
  const count = parts.length;
  while (parts.length > 1 && parts[parts.length - 1].trim() === '') parts.pop();
  parts[0] = head + parts[0];
  if (parts.length < count && parts.filter((part) => part.trim() !== '').length > 1) parts.push(tail);
  else parts[parts.length - 1] += tail;
  return { joined, lines: parts.map((part) => part.trim()).filter((part) => part !== '') };
}

/** Pure, and a worklet, so it runs on either thread. `before`: the text before this edit, in the modes `title` and `clear`. */
export function lineEdit(value: string, mode: ReturnMode, before?: string): LineEdit {
  'worklet';
  const broken = before === undefined ? undefined : brokenText(before, value);
  if (broken && broken.lines.length > 1) return { submit: true, write: mode === 'title' ? broken.lines[0] : '', lines: broken.lines };
  if (broken || value.indexOf('\n') !== -1) {
    const returned = broken && { returned: broken.joined + '\n' };
    if (mode === 'clear') return { submit: true, write: '', ...returned };
    if (mode === 'space') return { submit: true, write: value.replace(/\n/g, ' ').trim() };
    if (mode === 'keep') return { submit: true, write: value.replace(/\n/g, '') };
    const title = (broken ? broken.joined : value).replace(/[\n\u200B]/g, '');
    return { submit: true, write: title === '' ? ZWSP : title, ...returned };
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

/** Tells JS: the raw value, whether it was a Return, and the lines if several were pasted. */
type Deliver = (value: string, submit: boolean, lines?: string[]) => void;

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
  before: TextState | undefined,
  deliver: Deliver,
): (value: string) => void {
  return (reported: string) => {
    'worklet';
    const edit = lineEdit(reported, mode, before ? before.value : undefined);
    if (edit.write !== undefined) writeText(text, selection, edit.write);
    if (before) before.value = edit.write !== undefined ? edit.write : reported;
    const value = edit.returned === undefined ? reported : edit.returned;
    // On the UI runtime (`__RUNTIME_KIND` 2) hop to JS; run as a plain JS callback, call directly.
    const runtime = (globalThis as { __RUNTIME_KIND?: number }).__RUNTIME_KIND ?? 1;
    const args: Parameters<Deliver> = edit.lines ? [value, true, edit.lines] : [value, edit.submit];
    if (scheduleOnRN && runtime !== 1) scheduleOnRN(deliver, ...args);
    else deliver(...args);
  };
}

/**
 * An `onTextChange` (Compose: `onValueChange`) for a multi-line text field bound to `text` and, in
 * Compose, `selection`. It applies `lineEdit` to the native text synchronously, then calls `onLine` on
 * the JS thread with the raw value the field reported and whether it was a Return. `onLine` must not
 * write the text the worklet already wrote.
 *
 * With `before`, another state of the same initial value, several pasted lines come as `lines`. The field
 * reports only its new text, so the worklet keeps the old one there to tell a paste from a Return. Whoever else
 * writes `text` must write `before` as well.
 *
 * The returned worklet is created once, so `@expo/ui` serializes it once: the states and `mode` are
 * read on the first render (like `useNativeState`'s initial value), and it always calls the
 * latest `onLine`.
 */
export function useReturnKey(
  text: TextState,
  mode: ReturnMode,
  onLine: Deliver,
  selection?: SelectionState,
  before?: TextState,
): (value: string) => void {
  const [key] = useState(() => createReturnKey(text, selection, mode, before, onLine));
  useEffect(() => key.handle(onLine));
  return key.worklet;
}

/** Module-level factory (React Compiler lint): the worklet plus a setter for its JS handler. */
function createReturnKey(
  text: TextState,
  selection: SelectionState | undefined,
  mode: ReturnMode,
  before: TextState | undefined,
  onLine: Deliver,
) {
  let handler = onLine;
  return {
    worklet: returnKeyWorklet(text, selection, mode, before, (...args) => handler(...args)),
    handle(next: typeof onLine) {
      handler = next;
    },
  };
}
