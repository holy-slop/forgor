import { act, useState } from 'react';
import { createRoot } from 'test-renderer';

import type { EntryFieldProps, EntryFieldRef } from '../../../../modules/native-drag';
import { TagCombobox } from '../TagCombobox';

jest.mock('../../../../modules/native-drag');
jest.mock('@expo/ui/swift-ui', () => new Proxy({}, { get: (_, name: string) => name }));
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
  const input = () => find('tag-field') as Required<EntryFieldProps> & { handle: jest.Mocked<EntryFieldRef> };
  // What the native field does: every edit is reported, and Return submits the trimmed text.
  const type = (text: string) => act(() => input().onChangeText(text));
  const enter = (text: string) => {
    type(text);
    act(() => input().onSubmit(text.trim()));
  };
  return { view, find, input, type, enter, onChange };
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

test('the field counts the applied tags, does not autocorrect and closes on an empty Return', () => {
  const { input } = setup(['Home', 'work']);
  expect(input()).toMatchObject({ entries: 2, autocorrect: false, blurOnEmptyReturn: true, label: 'Add Tag' });
});

test('typing filters; Return applies an exact match or adds the new tag', () => {
  const { find, input, type, enter, onChange } = setup([]);
  act(() => input().onFocusChange(true));
  type('wor');
  expect(find('tag-option-0')).toBeDefined();
  expect(find('tag-option-1')).toBeUndefined();
  enter('HOME');
  expect(onChange).toHaveBeenLastCalledWith(['Home']);
  expect(find('tag-option-2')).toBeDefined(); // the field is empty: every tag is offered again
  enter('#New thing');
  expect(onChange).toHaveBeenLastCalledWith(['New-thing']);
});

test('Return on a new name goes to onCreate when given', () => {
  const onCreate = jest.fn();
  const { enter, onChange } = setup([], onCreate);
  enter(' Urgent ');
  expect(onCreate).toHaveBeenCalledWith('Urgent');
  expect(onChange).not.toHaveBeenCalled();
  enter('work');
  expect(onChange).toHaveBeenCalledWith(['work']);
  expect(onCreate).toHaveBeenCalledTimes(1);
});

test("Return on 'work' when 'Work' is known but outside the top 5 applies 'Work'", () => {
  const onCreate = jest.fn();
  const top5 = () => ['homework', 'network', 'workout', 'artwork', 'framework'];
  const { enter, onChange } = setup(['Home'], undefined, top5, [...top5(), 'Work']);
  enter(' work');
  expect(onChange).toHaveBeenCalledWith(['Home', 'Work']);
  const labels = setup([], onCreate, top5, [...top5(), 'Café']);
  labels.enter('cafe');
  expect(labels.onChange).toHaveBeenCalledWith(['Café']);
  expect(onCreate).not.toHaveBeenCalled();
});

test('Return on an already applied tag changes nothing', () => {
  const { enter, onChange } = setup(['Work', 'Café', 'Home-Office'], undefined, () => [], ['Work']);
  for (const typed of ['work', ' CAFE', '#home office']) enter(typed);
  expect(onChange).not.toHaveBeenCalled();
});

test('Return sends no late native clear that could wipe the next letter', () => {
  const { find, input, type, enter } = setup([]);
  act(() => input().onFocusChange(true));
  enter('HOME');
  type('w'); // typed before a clear() would have landed
  expect(input().handle.clear).not.toHaveBeenCalled();
  expect(find('tag-option-0')).toBeDefined(); // `typed` is 'w': "work" is offered
  expect(find('tag-option-1')).toBeUndefined();
});

test('tapping an option row clears the native field', () => {
  const { find, input, type } = setup([]);
  act(() => input().onFocusChange(true));
  type('wor');
  act(() => find('tag-option-0').onPress());
  expect(input().handle.clear).toHaveBeenCalledTimes(1);
  expect(find('tag-option-2')).toBeDefined(); // no longer filtered
});

test('tags submitted before a render are all kept', () => {
  const { input, onChange } = setup([]);
  act(() => {
    const { onSubmit } = input();
    onSubmit('a');
    onSubmit('b');
    onSubmit('A');
  });
  expect(onChange.mock.calls).toEqual([[['a']], [['a', 'b']]]);
});

test('quick entries, a tapped option and a removed pill build on each other', () => {
  function Sheet() {
    const [tags, setTags] = useState(['work']);
    return <TagCombobox testID="tag" applied={tags} onChange={setTags} options={() => ['Home']}
      color={() => '#FF0000'} placeholder="Add Tag" />;
  }
  const view = createRoot();
  act(() => view.render(<Sheet />));
  const find = (id: string) => view.container.queryAll((i) => i.props.testID === id)[0]?.props;
  act(() => find('tag-field').onFocusChange(true));
  act(() => {
    find('tag-field').onSubmit('a');
    find('tag-option-0').onPress();
    find('tag-remove-work').onPress();
    find('tag-field').onSubmit('b');
  });
  const pills = view.container.queryAll((i) => String(i.props.testID).startsWith('tag-remove-')).map((i) => i.props.testID);
  expect(pills).toEqual(['tag-remove-a', 'tag-remove-Home', 'tag-remove-b']);
  expect(find('tag-field').entries).toBe(3);
});
