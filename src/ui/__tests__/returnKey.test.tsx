import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';

import { brokenText, lineEdit, useReturnKey, ZWSP, type ReturnMode } from '../returnKey';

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

/** Pasted into "Al|pha" at the bar, or into an empty field, and typed. */
test.each<[what: string, before: string, value: string, lines: string[] | undefined]>([
  ['two lines at the end', 'Alpha', 'Alpha one\ntwo', ['Alpha one', 'two']],
  ['in the middle, and what is behind the caret', 'Alpha', 'Alone\ntwo\nthreepha', ['Alone', 'two', 'threepha']],
  ['over a selection', 'Alpha', 'Aone\ntwoa', ['Aone', 'twoa']],
  ['into an empty title', ZWSP, ZWSP + 'one\ntwo', ['one', 'two']],
  ['blank lines and spaces', '', '\n  one \n\n \t\n two\n\n', ['one', 'two']],
  ['marks and numbers', '', '- one\n* two\n\u2022 three\n[ ] four\n5. five', ['- one', '* two', '\u2022 three', '[ ] four', '5. five']],
  ['CRLF', '', 'one\r\ntwo\r\n', ['one', 'two']],
  ['Unicode line separators', '', 'one\u2028two\u2029three\u0085four\rfive\vsix\fseven', ['one', 'two', 'three', 'four', 'five', 'six', 'seven']],
  ['the same line twice', 'one', 'one\none', ['one', 'one']],
  ['an emoji on both sides', '\u{1F389}', '\u{1F389}\n\u{1F388}', ['\u{1F389}', '\u{1F388}']],
  // What is behind stays a line of its own: whole lines were pasted in front of it, or over the same text.
  ['whole lines in front', 'Eggs', 'Milk\nBread\nEggs', ['Milk', 'Bread', 'Eggs']],
  ['whole lines in front, CRLF and a blank line', 'Eggs', 'Milk\r\n\r\nBread\r\n\r\nEggs', ['Milk', 'Bread', 'Eggs']],
  ['whole lines in the middle', 'Alpha', 'Alone\ntwo\npha', ['Alone', 'two', 'pha']],
  ['from the middle on', 'Alpha', 'Al\none\npha', ['Al', 'one', 'pha']],
  ['whole lines at the end', 'Alpha', 'Alpha\none\ntwo\n', ['Alpha', 'one', 'two']],
  ['an indented last line that is the old title', 'Beta', 'Milk\nBread\n  Beta', ['Milk', 'Bread', 'Beta']],
  // Not a paste of several lines.
  ['one line', '', 'one', undefined],
  ['Return at the end', 'Alpha', 'Alpha\n', ['Alpha']],
  ['Return in the middle', 'Alpha', 'Al\npha', ['Alpha']],
  ['Return on a selection', 'Alpha', 'A\na', ['Aa']],
  ['Return in an empty title', ZWSP, ZWSP + '\n', []],
  ['a word with its Return', 'Alpha', 'Alpha word\n', ['Alpha word']],
  ['a word with its Return in the middle', 'Alpha', 'Al word\npha', ['Al wordpha']],
  ['a line with a line break', '', 'one\r\n', ['one']],
  ['a word with its Return in front', 'Eggs', 'Milk\nEggs', ['MilkEggs']],
  ['Return twice in the middle', 'Alpha', 'Al\n\npha', ['Alpha']],
  ['a letter in a title that has a line break already', 'one\ntwo', 'one\ntwox', undefined],
])('brokenText: %s', (_what, before, value, lines) => {
  expect(brokenText(before, value)?.lines).toEqual(lines);
});

test('brokenText takes 1000 lines at once', () => {
  const lines = Array.from({ length: 1000 }, (_, i) => 'Line ' + i);
  expect(brokenText('x', 'x' + lines.join('\n'))?.lines).toEqual(['xLine 0', ...lines.slice(1)]);
});

function Probe({
  text,
  mode,
  onLine,
  before,
}: {
  text: { value: string };
  mode: ReturnMode;
  onLine: (value: string, submit: boolean, lines?: string[]) => void;
  before?: { value: string };
}) {
  return createElement('Probe', { fn: useReturnKey(text as never, mode, onLine, undefined, before) });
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

describe('with the text before the edit', () => {
  const start = async (mode: ReturnMode, initial = '') => {
    const text = { value: initial };
    const before = { value: initial };
    const told: unknown[][] = [];
    const root = createRoot();
    await act(async () => root.render(<Probe text={text} before={before} mode={mode} onLine={(...args) => told.push(args)} />));
    const fn: (value: string) => void = root.container.queryAll((i) => i.type === 'Probe')[0]!.props.fn;
    // The field reports only its new text, which is in the state by then.
    const edit = (value: string) => { text.value = value; fn(value); };
    return { text, told, edit, root };
  };

  test('several pasted lines leave the first in a title, and JS gets them all', async () => {
    const { text, told, edit, root } = await start('title', ZWSP);
    edit(ZWSP + 'a');
    edit(ZWSP + 'a one\ntwo\nthree');
    expect(text.value).toBe('a one');
    expect(told[1]).toEqual([ZWSP + 'a one\ntwo\nthree', true, ['a one', 'two', 'three']]);
    // The next Return is one again.
    edit('a on\ne');
    expect(text.value).toBe('a one');
    expect(told[2]).toEqual(['a one\n', true]);
    await act(async () => root.unmount());
  });

  test('and empty the field that adds things', async () => {
    const { text, told, edit, root } = await start('clear');
    edit('one\r\ntwo');
    expect(text.value).toBe('');
    expect(told).toEqual([['one\r\ntwo', true, ['one', 'two']]]);
    edit('x\n');
    expect(told[1]).toEqual(['x\n', true]);
    await act(async () => root.unmount());
  });

  test('one line with another line break is a Return', async () => {
    const { text, told, edit, root } = await start('title', ZWSP);
    edit(ZWSP + 'one\u2028');
    expect(text.value).toBe('one');
    expect(told).toEqual([['one\n', true]]);
    await act(async () => root.unmount());
  });
});
