import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';

import { lineEdit, useReturnKey, ZWSP, type ReturnMode } from '../returnKey';

/**
 * A vertical-axis TextField inserts "\n" on Return instead of resigning first responder (which
 * would dip the keyboard). `useReturnKey` builds an `onTextChange` worklet: `@expo/ui` runs it
 * synchronously on the UI thread inside the native text update (TextFieldView.swift:306-308), so
 * the newline is stripped before it is drawn. JS hears about it afterwards.
 */

describe('lineEdit', () => {
  test.each<[string, ReturnMode, ReturnType<typeof lineEdit>]>([
    // Return: strip the newline (and, for titles, the zero-width placeholder).
    ['Alpha\n', 'title', { submit: true, write: 'Alpha' }],
    [ZWSP + 'Al\npha', 'title', { submit: true, write: 'Alpha' }],
    // Return on an empty title row keeps the placeholder character, so the caret stays on its line.
    [ZWSP + '\n', 'title', { submit: true, write: ZWSP }],
    ['\n', 'title', { submit: true, write: ZWSP }],
    // Backspace removed the last character: put the placeholder back at once.
    ['', 'title', { submit: false, write: ZWSP }],
    // Typing writes nothing.
    ['Alp', 'title', { submit: false }],
    [ZWSP, 'title', { submit: false }],
    // Add-a-tag / add-a-subtask rows empty on Return.
    ['work\n', 'clear', { submit: true, write: '' }],
    ['', 'clear', { submit: false }],
    ['wo', 'clear', { submit: false }],
    ['ab\nc', 'keep', { submit: true, write: 'abc' }],
    ['', 'keep', { submit: false }],
    // Card title: a newline becomes a space, then trimmed.
    [' Card\n', 'space', { submit: true, write: 'Card' }],
    ['a\nb', 'space', { submit: true, write: 'a b' }],
  ])('%j in %s mode', (value, mode, expected) => {
    expect(lineEdit(value, mode)).toEqual(expected);
  });
});

function Probe({
  text,
  mode,
  onLine,
}: {
  text: { value: string };
  mode: ReturnMode;
  onLine: (value: string, submit: boolean) => void;
}) {
  return createElement('Probe', { fn: useReturnKey(text as never, mode, onLine) });
}

async function setup(mode: ReturnMode, initial = '') {
  const text = { value: initial };
  const seen: { value: string; submit: boolean; native: string }[] = [];
  const onLine = (value: string, submit: boolean) => seen.push({ value, submit, native: text.value });
  const root = createRoot();
  await act(async () => root.render(<Probe text={text} mode={mode} onLine={onLine} />));
  const out = {
    get fn(): (value: string) => void {
      return root.container.queryAll((i) => i.type === 'Probe')[0]!.props.fn;
    },
  };
  return { text, seen, out, root };
}

test('the callback is a worklet, so @expo/ui runs it synchronously on the UI thread', async () => {
  const { out, root } = await setup('title');
  // What `isWorkletFunction` checks (react-native-worklets/src/workletFunction.ts). Importing the
  // package needs its native module, which Jest lacks.
  expect((out.fn as unknown as { __workletHash?: number }).__workletHash).toBeTruthy();
  expect((lineEdit as unknown as { __workletHash?: number }).__workletHash).toBeTruthy();
  await act(async () => root.unmount());
});

test('Return writes the stripped text before JS hears of it, and reports the raw value', async () => {
  const { text, seen, out, root } = await setup('title', 'Alpha');
  text.value = 'Alpha\n';
  out.fn('Alpha\n');
  expect(text.value).toBe('Alpha');
  expect(seen).toEqual([{ value: 'Alpha\n', submit: true, native: 'Alpha' }]);
  await act(async () => root.unmount());
});

test('Backspace on the placeholder character puts it back before JS hears of it', async () => {
  const { text, seen, out, root } = await setup('title', ZWSP);
  text.value = '';
  out.fn('');
  expect(text.value).toBe(ZWSP);
  expect(seen).toEqual([{ value: '', submit: false, native: ZWSP }]);
  await act(async () => root.unmount());
});

test('typing leaves the native text alone', async () => {
  const { text, seen, out, root } = await setup('clear');
  text.value = 'wo';
  out.fn('wo');
  expect(text.value).toBe('wo');
  expect(seen).toEqual([{ value: 'wo', submit: false, native: 'wo' }]);
  await act(async () => root.unmount());
});

test('the worklet is stable across renders and always calls the latest handler', async () => {
  const { text, out, root } = await setup('clear');
  const first = out.fn;
  const later: string[] = [];
  await act(async () =>
    root.render(<Probe text={text} mode="clear" onLine={(value) => later.push(value)} />),
  );
  expect(out.fn).toBe(first);
  out.fn('tag\n');
  expect(later).toEqual(['tag\n']);
  expect(text.value).toBe('');
  await act(async () => root.unmount());
});
