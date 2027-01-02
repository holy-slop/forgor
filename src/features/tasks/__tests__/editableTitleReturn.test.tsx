import { act } from 'react';
import { createRoot } from 'test-renderer';
import { ZWSP } from '../../../ui/returnKey';
import { EditableTitle } from '../EditableTitle';

/**
 * Return and Backspace must not make the caret jitter: the field's `onTextChange` is a worklet
 * (`useReturnKey`), so `@expo/ui` runs it on the UI thread inside the native text update, and the
 * "\n" / empty text is rewritten before it is drawn. The JS callbacks see the native text already
 * fixed. (In Jest the worklet runs on the JS thread, synchronously, which is what this checks.)
 */

jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  return {
    Button: 'Button',
    useNativeState: (initial: string) => React.useState(() => ({ value: initial }))[0],
    TextField: function TextField({ ref, ...props }: any) {
      const [handle] = React.useState(() => ({
        blur: async () => {},
        focus: async () => {},
        setSelection: async () => {},
      }));
      React.useImperativeHandle(ref, () => handle, [handle]);
      return React.createElement('TextField', props);
    },
  };
});

async function setup(initialTitle: string) {
  const seen: string[] = [];
  let native: { value: string } | undefined;
  const root = createRoot();
  await act(async () => {
    root.render(
      <EditableTitle
        uid="a"
        initialTitle={initialTitle}
        drafts={new Map()}
        registerField={() => {}}
        onSubmitTitle={(uid, title) => seen.push(`submit ${title} | native ${JSON.stringify(native!.value)}`)}
        onBlurTitle={() => {}}
        onFocusTitle={() => {}}
        onBackspaceEmpty={() => seen.push(`backspace | native ${JSON.stringify(native!.value)}`)}
      />,
    );
  });
  const field = (): any => root.container.queryAll((i) => i.type === 'TextField')[0]!.props;
  native = field().text;
  // What the native side does before it calls `onTextChange`: the user's edit is in the state.
  const type = (value: string) =>
    act(async () => {
      native!.value = value;
      field().onTextChange(value);
    });
  return { root, field, native: native!, type, seen };
}

test('the title field reports text changes through a worklet', async () => {
  const { root, field } = await setup('Alpha');
  expect(field().onTextChange.__workletHash).toBeTruthy();
  await act(async () => root.unmount());
});

test('Return strips the newline from the native text before the row submits', async () => {
  const { root, native, type, seen } = await setup('Alpha');
  await type('Alpha\n');
  expect(native.value).toBe('Alpha');
  expect(seen).toEqual(['submit Alpha | native "Alpha"']);
  await act(async () => root.unmount());
});

test('Return on an empty row keeps the placeholder character and submits an empty title', async () => {
  const { root, native, type, seen } = await setup('');
  await type(ZWSP + '\n');
  expect(native.value).toBe(ZWSP);
  expect(seen).toEqual([`submit  | native "${ZWSP}"`]);
  await act(async () => root.unmount());
});

test('deleting the last character puts the placeholder back without removing the row', async () => {
  const { root, native, type, seen } = await setup('A');
  await type('');
  expect(native.value).toBe(ZWSP);
  expect(seen).toEqual([]);
  // The next Backspace deletes the placeholder: the row goes.
  await type('');
  expect(native.value).toBe(ZWSP);
  expect(seen).toEqual([`backspace | native "${ZWSP}"`]);
  await act(async () => root.unmount());
});

test('Backspace on an empty row removes it with the placeholder already back', async () => {
  const { root, native, type, seen } = await setup('');
  await type('');
  expect(native.value).toBe(ZWSP);
  expect(seen).toEqual([`backspace | native "${ZWSP}"`]);
  await act(async () => root.unmount());
});

/**
 * The caret after the placeholder has come back. SwiftUI leaves it at 0, where UIKit's Backspace does nothing and no
 * event comes (measured on iOS 26.5 and 27, docs/expo-ui.md). Jest has no caret, so this only checks what is asked of the field.
 */
describe('the caret of an emptied title', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const press = async (type: (value: string) => Promise<void>, pause: number, value: string) => {
    jest.advanceTimersByTime(pause);
    await type(value);
  };
  /** What the field makes of a selection with the text it has (`StatefulSelectableTextField` in `@expo/ui`). */
  const taken = (text: string, { start, end }: { start: number; end: number }) => [start, end].map(at => Math.min(at, text.length));
  /** At the end of any text, and never the position the field already had: it doesn't take that one up. */
  const isBehind = (selection: { start: number; end: number }) => selection.start === selection.end && selection.end > 1000;

  test('goes behind the placeholder', async () => {
    const { root, field, type } = await setup('Al');
    const { selection } = field();
    await press(type, 1000, 'A');
    expect(selection.value).toEqual({ start: 0, end: 0 });
    await press(type, 300, '');
    expect(isBehind(selection.value)).toBe(true);
    await act(async () => root.unmount());
  });

  test('also when letters typed in front of the placeholder go again', async () => {
    const { root, field, type } = await setup('A');
    const { selection } = field();
    await press(type, 1000, '');
    await press(type, 1000, 'x' + ZWSP);
    selection.value = { start: 0, end: 0 };
    await press(type, 1000, ZWSP);
    expect(isBehind(selection.value)).toBe(true);
    await act(async () => root.unmount());
  });

  test('stays in front while the key is held, which stops it, and goes behind afterwards', async () => {
    const { root, field, type, seen } = await setup('Alp');
    const { selection } = field();
    await press(type, 1000, 'Al');
    await press(type, 500, 'A');
    await press(type, 100, '');
    expect(selection.value).toEqual({ start: 0, end: 0 });
    jest.advanceTimersByTime(499);
    expect(selection.value).toEqual({ start: 0, end: 0 });
    jest.advanceTimersByTime(1);
    expect(isBehind(selection.value)).toBe(true);
    expect(seen).toEqual([]);
    await act(async () => root.unmount());
  });

  test('is left alone once something else was typed, or the row and its states have gone', async () => {
    for (const isTyped of [true, false]) {
      const { root, field, native, type } = await setup('Alp');
      const { selection } = field();
      await press(type, 1000, 'Al');
      await press(type, 500, 'A');
      await press(type, 100, '');
      if (isTyped) await press(type, 100, 'x' + ZWSP);
      await act(async () => root.unmount());
      if (!isTyped) Object.defineProperty(native, 'value', { get() { throw new Error('released'); } });
      expect(() => jest.advanceTimersByTime(1000)).not.toThrow();
      expect(selection.value).toEqual({ start: 0, end: 0 });
    }
  });

  test('is no selection of letters that were typed before the field took it up', async () => {
    const { root, field, type } = await setup('A');
    const { selection } = field();
    await press(type, 1000, '');
    for (const text of ['x' + ZWSP, 'eggs' + ZWSP, ZWSP + 'eggs']) {
      expect(taken(text, selection.value)).toEqual([text.length, text.length]);
    }
    await act(async () => root.unmount());
  });

  test('a wait from an earlier hold only ever puts it behind the placeholder', async () => {
    const { root, field, type, seen } = await setup('Alp');
    const { selection } = field();
    await press(type, 1000, 'Al');
    await press(type, 500, 'A');
    await press(type, 100, '');
    // Typed, and emptied again at a normal pace before the 500 ms are over.
    await press(type, 50, 'x' + ZWSP);
    await press(type, 300, ZWSP);
    const first = selection.value;
    expect(isBehind(first)).toBe(true);
    jest.advanceTimersByTime(1000);
    expect(isBehind(selection.value)).toBe(true);
    // And typed again: nothing more comes.
    const last = selection.value;
    await press(type, 100, ZWSP + 'y');
    jest.advanceTimersByTime(1000);
    expect(selection.value).toBe(last);
    expect(seen).toEqual([]);
    await act(async () => root.unmount());
  });

  test('is not moved by Return in a title with text', async () => {
    const { root, field, type } = await setup('Alpha');
    await type('Al\npha');
    expect(field().selection.value).toEqual({ start: 0, end: 0 });
    await act(async () => root.unmount());
  });
});
