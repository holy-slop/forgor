import { openLinkNatively } from '../../../platform/openLinkNatively';
import { accessibilityLabel, accessibilityValue, buttonStyle } from '@expo/ui/swift-ui/modifiers';
import { formatDue } from '../../../ui/dateFormat';
import { TaskRow } from '../TaskRow';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { TaskListController } from '../../../data/taskListController';

jest.mock('@expo/ui/swift-ui', () => ({
  SwipeActions: 'SwipeActions',
  Button: 'Button',
  HStack: 'HStack',
  Group: 'Group',
  Text: 'Text',
  Image: 'Image',
  VStack: 'VStack',
}));
jest.mock('../../../platform/openLinkNatively', () => ({ openLinkNatively: jest.fn() }));
jest.mock('../EditableTitle', () => ({ EditableTitle: 'Field' }));
test.each([true, false])('selection has a stable name and selected trait when selected=%s', selected => {
  const select = jest.fn();
  const { type: render } = TaskRow as unknown as { type: (props: unknown) => any };
  const root = render({
    row: { uid: 'a', task: { title: 'Alpha' }, depth: 0 },
    actions: {},
    onSelect: select,
    selected,
  });
  const button = root.props.children;
  expect(button.type).toBe('Button');
  expect(button.props.testID).toBe('select-a');
  expect(button.props.modifiers).toContainEqual(accessibilityLabel('Alpha'));
  expect(JSON.stringify(button.props.modifiers).includes('isSelected')).toBe(selected);
  button.props.onPress();
  expect(select).toHaveBeenCalledWith('a');
});
test('discard only the refused draft the user saw', () => {
  const store = new MemoryTodoStore('memory://test/a/');
  const controller = new TaskListController(store, store.listUrl);
  controller.dispatch({ type: 'blurEdit', uid: 'missing', title: 'Lost' });
  const draft = controller.getSnapshot().refusedEdit!;
  controller.dispatch({ type: 'blurEdit', uid: 'missing', title: 'Newer' });
  controller.discardRefusedEdit(draft);
  expect(controller.getSnapshot().refusedEdit?.title).toBe('Newer');
  controller.discardRefusedEdit(controller.getSnapshot().refusedEdit!);
  expect(controller.getSnapshot().refusedEdit).toBeUndefined();
});

test('list title activates editing separately from metadata and names both field states', () => {
  const { type: render } = TaskRow as unknown as { type: (props: unknown) => any };
  const actions = { startEditing: jest.fn(), drafts: new Map() };
  const column = (title: string, isEditing: boolean) => render({
    row: { uid: 'a', task: { title, tags: [] }, depth: 0 },
    actions,
    isEditing,
  }).props.children[0].props.children[1].props.children;
  const [button] = column('Alpha', false);
  expect(button.type).toBe('Button');
  expect(button.props.modifiers).toEqual([buttonStyle('plain'), accessibilityLabel('Edit Alpha')]);
  button.props.onPress();
  expect(actions.startEditing).toHaveBeenCalledWith('a');
  expect(column('Alpha', true)[0].props.label).toBe('Title');
  expect(column('', true)[0].props.label).toBe('New reminder');
});

test('list edit button includes notes, due and tags but excludes the URL button', () => {
  const { type: render } = TaskRow as unknown as { type: (props: unknown) => any };
  const task = { uid: 'a', title: 'Alpha', notes: 'Note', due: '2026-12-16', tags: ['tag'], url: 'https://example.org' };
  const actions = { startEditing: jest.fn() };
  const column = render({ row: { uid: 'a', task, depth: 0 }, actions })
    .props.children[0].props.children[1];
  const [edit, , link] = column.props.children;
  const details = edit.props.children.props.children[1];
  const [note, due, tags] = details.type(details.props).props.children;
  expect(note.props.children).toBe('Note');
  expect(due.props.children[0].props.children).toBeTruthy();
  expect(tags.props.tags).toEqual(['tag']);
  expect(edit.props.modifiers).toContainEqual(accessibilityValue('Note, ' + formatDue(task.due) + ', #tag'));
  expect(link.type).toBe('Button');
  expect(link.props.testID).toBe('url-a');
  link.props.onPress();
  expect(openLinkNatively).toHaveBeenCalledWith(task.url);
  expect(actions.startEditing).not.toHaveBeenCalled();
  edit.props.onPress();
  expect(actions.startEditing).toHaveBeenCalledWith('a');
});
