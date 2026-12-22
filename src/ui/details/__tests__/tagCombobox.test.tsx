import { act } from 'react';
import { createRoot } from 'test-renderer';

import { TagCombobox } from '../TagCombobox';

const mockField = { clear: jest.fn(async () => {}), blur: jest.fn(async () => {}) };
jest.mock('@expo/ui/swift-ui', () => {
  const { createElement, useImperativeHandle } = jest.requireActual('react');
  return new Proxy({}, {
    get: (_, name: string) => name === 'useNativeState' ? () => ({})
      : name === 'TextField' ? ({ ref, ...props }: { ref: unknown }) => {
        useImperativeHandle(ref, () => mockField);
        return createElement('TextField', props);
      }
      : name,
  });
});
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, name: string) => name === 'shapes' ? { rectangle: () => 'rectangle' }
    : (value: unknown) => ({ name, value }),
}));

const known = ['Home', 'Client, Inc', 'work'];
function setup(
  applied: string[],
  onCreate?: (name: string) => void,
  options = (typed: string) =>
    known.filter((t) => !applied.includes(t) && t.toLowerCase().includes(typed.trim().toLowerCase())),
  all?: string[],
) {
  const onChange = jest.fn();
  const view = createRoot();
  act(() => view.render(
    <TagCombobox testID="tag" applied={applied} onChange={onChange} options={options} known={all}
      color={() => '#FF0000'} placeholder="Add Tag" onCreate={onCreate} />,
  ));
  const find = (id: string) => view.container.queryAll((i) => i.props.testID === id)[0]?.props;
  const input = () => find('tag-field');
  const type = (text: string) => act(() => input().onTextChange(text));
  return { view, find, input, type, onChange };
}

test('options show only while the field is focused, as full-width pill buttons', () => {
  const { find, input, onChange } = setup(['work']);
  expect(input().placeholder).toBe('Add Tag');
  expect(find('tag-option-0')).toBeUndefined();
  act(() => input().onFocusChange(true));
  expect(find('tag-option-0')).toBeDefined();
  expect(find('tag-option-1')).toBeDefined();
  expect(find('tag-option-2')).toBeUndefined();
  find('tag-option-1').onPress();
  expect(onChange).toHaveBeenCalledWith(['work', 'Client, Inc']); // exact category kept
  act(() => input().onFocusChange(false));
  expect(find('tag-option-0')).toBeUndefined();
});

test('tapping an applied pill removes it', () => {
  const { find, onChange } = setup(['Home', 'work']);
  find('tag-remove-work').onPress();
  expect(onChange).toHaveBeenCalledWith(['Home']);
});

test('typing filters; Return applies an exact match or adds the new tag', () => {
  const { find, input, type, onChange } = setup([]);
  act(() => input().onFocusChange(true));
  type('wor');
  expect(find('tag-option-0')).toBeDefined();
  expect(find('tag-option-1')).toBeUndefined();
  type('HOME\n');
  expect(onChange).toHaveBeenLastCalledWith(['Home']);
  expect(mockField.clear).toHaveBeenCalled();
  type('#New thing\n');
  expect(onChange).toHaveBeenLastCalledWith(['New-thing']);
  onChange.mockClear();
  type('\n');
  expect(onChange).not.toHaveBeenCalled();
});

test('Return on a new name goes to onCreate when given', () => {
  const onCreate = jest.fn();
  const { type, onChange } = setup([], onCreate);
  type(' Urgent \n');
  expect(onCreate).toHaveBeenCalledWith('Urgent');
  expect(onChange).not.toHaveBeenCalled();
  type('work\n');
  expect(onChange).toHaveBeenCalledWith(['work']);
  expect(onCreate).toHaveBeenCalledTimes(1);
});

test("Return on 'work' when 'Work' is known but outside the top 5 applies 'Work'", () => {
  const onCreate = jest.fn();
  const top5 = () => ['homework', 'network', 'workout', 'artwork', 'framework'];
  const { type, onChange } = setup(['Home'], undefined, top5, [...top5(), 'Work']);
  type(' work\n');
  expect(onChange).toHaveBeenCalledWith(['Home', 'Work']);
  const labels = setup([], onCreate, top5, [...top5(), 'Café']);
  labels.type('cafe\n');
  expect(labels.onChange).toHaveBeenCalledWith(['Café']);
  expect(onCreate).not.toHaveBeenCalled();
});

test('Return on an already applied tag only clears the field', () => {
  const { type, onChange } = setup(['Work', 'Café', 'Home-Office'], undefined, () => [], ['Work']);
  for (const typed of ['work\n', ' CAFE\n', '#home office\n']) {
    mockField.clear.mockClear();
    type(typed);
    expect(mockField.clear).toHaveBeenCalled();
  }
  expect(onChange).not.toHaveBeenCalled();
});

test('Return empties the native field in the worklet itself, before JS handles the tag', () => {
  const { input, onChange } = setup([]);
  expect(input().onTextChange.__workletHash).toBeTruthy();
  const text = input().text;
  let native: unknown;
  onChange.mockImplementation(() => { native = text.value; });
  text.value = 'HOME\n';
  act(() => input().onTextChange('HOME\n'));
  expect(onChange).toHaveBeenCalledWith(['Home']);
  expect(native).toBe('');
});
