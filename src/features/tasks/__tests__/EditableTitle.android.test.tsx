import { act } from 'react';
import { createRoot } from 'test-renderer';

import { editingActivity } from '../../../ui/editingActivity';
import { ZWSP } from '../../../ui/returnKey';
import { EditableTitle } from '../EditableTitle';
import type { EditableTitleProps } from '../useEditableTitle';

// The Compose field, and the state it shares with JavaScript.
jest.mock('@expo/ui/jetpack-compose', () => {
  const React = jest.requireActual('react');
  function BasicTextField({ ref, ...props }: any) {
    const [handle] = React.useState(() => ({
      blur: jest.fn(async () => {}),
      focus: jest.fn(async () => {}),
      setSelection: jest.fn(async () => {}),
    }));
    React.useImperativeHandle(ref, () => handle, [handle]);
    return React.createElement('BasicTextField', { ...props, handle });
  }
  function SuggestionChip({ children, ...props }: any) {
    return React.createElement('SuggestionChip', props, children);
  }
  SuggestionChip.Label = ({ children }: any) => children;
  return {
    BasicTextField,
    SuggestionChip,
    Text: 'Text',
    useNativeState: (initial: unknown) => React.useState(() => ({ value: initial }))[0],
  };
});

async function setup(initialTitle: string, props: Partial<EditableTitleProps> = {}) {
  const calls = {
    onSubmitTitle: jest.fn(), onBlurTitle: jest.fn(), onFocusTitle: jest.fn(), onBackspaceEmpty: jest.fn(),
  };
  const drafts = new Map<string, string>();
  const root = createRoot();
  await act(async () => root.render(
    <EditableTitle uid="a" initialTitle={initialTitle} drafts={drafts} registerField={() => {}} {...calls} {...props} />,
  ));
  const find = (type: string): any => root.container.queryAll(i => i.type === type)[0]?.props;
  const field = () => find('BasicTextField');
  return {
    ...calls, drafts, root, field,
    chip: () => find('SuggestionChip'),
    focus: (focused: boolean) => act(async () => field().onFocusChanged(focused)),
    /** What Compose does with an edit: the state first, with the caret behind the last letter, then the callback. */
    type: (value: string) => act(async () => {
      field().value.value = value;
      field().selection.value = { start: value.length, end: value.length };
      field().onValueChange(value);
    }),
  };
}

const testIDOf = (props: any) => props.modifiers.find((m: any) => m.$type === 'testID')?.testID;

test('it takes focus with the caret already at the end, and never capitalises', async () => {
  const { field, root } = await setup('Alpha');
  expect(testIDOf(field())).toBe('title-input-a');
  expect(field()).toMatchObject({ autoFocus: true, keyboardOptions: { capitalization: 'none' } });
  expect(field().singleLine).toBeFalsy();
  expect(field().selection.value).toEqual({ start: 5, end: 5 });
  await act(async () => root.unmount());
});

test('a new row has its caret behind the placeholder character, where Backspace deletes it', async () => {
  const { field, root } = await setup('');
  expect(field().value.value).toBe(ZWSP);
  expect(field().selection.value).toEqual({ start: 1, end: 1 });
  await act(async () => root.unmount());
});

test('a blocked editor does not take focus', async () => {
  const { field, root } = await setup('Alpha', { blocked: () => true });
  expect(field().autoFocus).toBe(false);
  await act(async () => root.unmount());
});

test('it asks for focus only once: a field composed again must not take it from another row', async () => {
  const { field, focus, root } = await setup('Alpha');
  await focus(true);
  expect(field().autoFocus).toBe(false);
  await act(async () => root.unmount());
});

test('the unfocused state Compose reports before the first focus is no blur', async () => {
  const { focus, onBlurTitle, onFocusTitle, root } = await setup('Alpha');
  await focus(false);
  expect(onBlurTitle).not.toHaveBeenCalled();
  await focus(true);
  expect(onFocusTitle).toHaveBeenCalledTimes(1);
  expect(editingActivity.getSnapshot()).toBe(1);
  await focus(false);
  expect(onBlurTitle).toHaveBeenCalledTimes(1);
  expect(onBlurTitle).toHaveBeenCalledWith('a', 'Alpha', expect.anything());
  expect(editingActivity.getSnapshot()).toBe(0);
  await act(async () => root.unmount());
});

test('gaining focus leaves the caret alone: a letter typed meanwhile would end up behind it', async () => {
  const { field, focus, root } = await setup('Alpha');
  await focus(true);
  expect(field().handle.setSelection).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test('Return submits the title once, without the newline', async () => {
  const { field, type, onSubmitTitle, root } = await setup('');
  expect(field().onValueChange.__workletHash).toBeTruthy();
  await type('Milk');
  await type('Milk\n');
  await type('Milk\n');
  expect(onSubmitTitle.mock.calls).toEqual([['a', 'Milk']]);
  expect(field().value.value).toBe('Milk');
  await act(async () => root.unmount());
});

test('the keyboard\'s own Return key submits once and leaves the native text alone: writing it restarts the keyboard', async () => {
  const { field, type, onSubmitTitle, root } = await setup('');
  expect(field().keyboardOptions.imeAction).toBe('go');
  await type('Milk');
  const { value, selection } = field();
  Object.freeze(value);
  Object.freeze(selection);
  await act(async () => field().keyboardActions.onGo('Milk'));
  await act(async () => field().keyboardActions.onGo('Milk'));
  expect(onSubmitTitle.mock.calls).toEqual([['a', 'Milk']]);
  await act(async () => root.unmount());
});

test('the Return key on a blank row submits an empty title', async () => {
  const { field, onSubmitTitle, root } = await setup('');
  await act(async () => field().keyboardActions.onGo(ZWSP));
  expect(onSubmitTitle.mock.calls).toEqual([['a', '']]);
  await act(async () => root.unmount());
});

test('Backspace on an empty row reports it once', async () => {
  const { field, type, onBackspaceEmpty, root } = await setup('');
  await type('');
  await type('');
  expect(onBackspaceEmpty.mock.calls).toEqual([['a']]);
  expect(field().value.value).toBe(ZWSP);
  await act(async () => root.unmount());
});

test('deleting the last letter keeps the row, with the caret behind the placeholder for the next Backspace', async () => {
  const { field, type, onBackspaceEmpty, root } = await setup('M');
  await type('');
  expect(onBackspaceEmpty).not.toHaveBeenCalled();
  expect(field().value.value).toBe(ZWSP);
  expect(field().selection.value).toEqual({ start: 1, end: 1 });
  await type('');
  expect(onBackspaceEmpty).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test('accepting a date suggestion takes the phrase out of the title', async () => {
  const onDue = jest.fn((_uid: string, _title: string, _due: string) => true);
  const { field, type, chip, drafts, root } = await setup('', { onDue });
  expect(chip()).toBeUndefined();
  await type('Call Ben tomorrow');
  expect(testIDOf(chip())).toBe('suggest-due-a');
  await act(async () => chip().onClick());
  expect(onDue).toHaveBeenCalledWith('a', 'Call Ben', expect.any(String));
  expect(field().value.value).toBe('Call Ben');
  expect(drafts.get('a')).toBe('Call Ben');
  expect(chip()).toBeUndefined();
  await act(async () => root.unmount());
});
