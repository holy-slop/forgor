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
