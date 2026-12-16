import { TaskRow } from '../TaskRow';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { TaskListController } from '../../../data/taskListController';

jest.mock('@expo/ui/swift-ui', () => ({
  Button: 'Button',
  HStack: 'HStack',
  Group: 'Group',
  Text: 'Text',
  Image: 'Image',
  VStack: 'VStack',
}));
jest.mock('../TaskRowDetails', () => ({ TaskRowDetails: 'Details' }));
jest.mock('../EditableTitle', () => ({ EditableTitle: 'Field' }));
test('one labelled selection button wraps both circle and title', () => {
  const select = jest.fn();
  const { type: render } = TaskRow as unknown as { type: (props: unknown) => any };
  const root = render({
    row: { uid: 'a', task: { title: 'Alpha' }, depth: 0 },
    actions: {},
    onSelect: select,
  });
  const button = root.props.children;
  expect(button.type).toBe('Button');
  expect(button.props.testID).toBe('select-a');
  expect(JSON.stringify(button.props.modifiers)).toContain('Select Alpha');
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
