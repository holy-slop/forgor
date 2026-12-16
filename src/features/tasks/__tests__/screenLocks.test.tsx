import { act } from 'react';
import { createRoot } from 'test-renderer';
import { disabled, interactiveDismissDisabled } from '@expo/ui/swift-ui/modifiers';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { TaskListController } from '../../../data/taskListController';
import { createTodoIcs } from '../../../model';
import { TaskListScreen } from '../TaskListScreen';

jest.mock('@expo/ui/swift-ui', () => ({
  List: Object.assign((props: any) => jest.requireActual('react').createElement('List', props), {
    ForEach: ({ data, children }: any) =>
      data.map((item: any) =>
        jest.requireActual('react').cloneElement(children({ item }), { key: item.uid }),
      ),
  }),
  Toolbar: 'Toolbar',
  ZStack: 'ZStack',
  Button: 'Button',
  Menu: 'Menu',
  Text: 'Text',
  Spacer: 'Spacer',
  HStack: 'HStack',
  VStack: 'VStack',
  BottomSheet: 'BottomSheet',
  Form: 'Form',
  Group: 'Group',
}));
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar', syncStatus: jest.fn() }));
jest.mock('../TaskRow', () => ({ TaskRow: 'Row' }));
jest.mock('../../../ui/components/ListHeading', () => ({
  ListHeading: 'Heading',
  useTitleInBar: () => ({}),
}));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Alert' }));
jest.mock('../../../ui/components/AddBubble', () => ({ AddBubble: 'Add' }));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));
jest.mock('../../home/Editor', () => ({ HomeEditor: 'Editor' }));
jest.mock('../details/ListPicker', () => ({ ListPicker: 'Picker' }));
jest.mock('../details/FieldText', () => ({ FieldText: 'Field' }));
jest.mock('../details/TagEditor', () => ({ TagEditor: 'Tag' }));
jest.mock('../details/DueDatePicker', () => ({ DueDatePicker: 'Date' }));

async function setup() {
  const url = 'memory://test/a/';
  const todos = new MemoryTodoStore(url);
  todos.seed(
    'a',
    createTodoIcs({ uid: 'a', title: 'A', completed: false, tags: [], sortOrder: 1 }, new Date()),
  );
  const controller = new TaskListController(todos, url);
  const kv = new MemoryKeyValueStore();
  const meta = new LocalMeta(kv);
  await meta.setSections(
    url,
    ['one', 'two'].map((id, order) => ({ id, name: id, order })),
  );
  await meta.setMembership(url, { a: 'two' });
  const account = { lists: [], moving: false };
  const moveTask = jest.fn(async () => ({ placement: 'done', moved: ['a'], remaining: [] }));
  const services: any = {
    meta,
    store: {
      controllerFor: () => controller,
      getSnapshot: () => account,
      subscribe: () => () => {},
      moveTask,
    },
  };
  const root = createRoot();
  await act(async () => {
    root.render(<TaskListScreen title="Test" controller={controller} services={services} />);
  });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const write = kv.set.bind(kv);
  const pending = jest.spyOn(kv, 'set').mockImplementationOnce(async (k, v) => {
    await wait;
    await write(k, v);
  });
  const get = (id: string): any =>
    root.container.queryAll((i) => i.type === id || i.props.testID === id)[0]?.props;
  return { get, controller, release, pending, moveTask, root };
}

test('deleting another section keeps the editor enabled and its draft intact', async () => {
  const { get, controller, release, pending, root } = await setup();
  await act(async () => {
    controller.dispatch({ type: 'startEditing', uid: 'a' });
  });
  get('Row').actions.drafts.set('a', 'typed');
  await act(async () => get('delete-one').onPress());
  expect(pending).toHaveBeenCalled();
  expect(get('Row').isEditing).toBe(true);
  expect(get('task-list').modifiers).not.toContainEqual(disabled(true));
  expect(get('delete-two')).toBeUndefined();
  get('Row').actions.drafts.set('a', 'typed more');
  await act(async () => release());
  expect(get('Row').isEditing).toBe(true);
  expect(get('Row').actions.drafts.get('a')).toBe('typed more');
  await act(async () => root.unmount());
});

test('native dismissal during deferred cleanup cannot release the screen move lock', async () => {
  const { get, release, pending, moveTask, root } = await setup();
  await act(async () => get('Bar').select(true));
  await act(async () => get('Bar').all());
  await act(async () => get('Bar').open({ kind: 'move' }));
  await act(async () => get('Picker').onChange('target'));
  await act(async () => get('panel-done').onPress());
  expect(pending).toHaveBeenCalled();
  expect(get('BottomSheet').children.props.modifiers).toContainEqual(interactiveDismissDisabled(true));
  await act(async () => {
    get('BottomSheet').onIsPresentedChange(false);
    get('BottomSheet').onDismiss();
  });
  expect(get('Bar').locked).toBe(true);
  expect(get('Bar').pendingMove).toBe(true);
  await act(async () => get('Bar').open({ kind: 'move' }));
  expect(get('Picker')).toBeUndefined();
  await act(async () => release());
  expect(get('Bar').locked).toBe(false);
  expect(get('move-results').label).toBe('Move Results');
  expect(moveTask).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test('Return during deletion keeps the new editor in the same ForEach', async () => {
  const { get, controller, release, root } = await setup();
  await act(async () => {
    controller.dispatch({ type: 'startEditing', uid: 'a' });
  });
  await act(async () => get('delete-one').onPress());
  await act(async () => get('Row').actions.submitTitle('a', 'typed'));
  const uid = controller.getSnapshot().ui.editingUid!;
  const editor = () => root.container.queryAll(i => i.type === 'Row' && i.props.row.uid === uid)[0];
  expect(uid).not.toBe('a');
  const before = editor();
  expect(before.props.isEditing).toBe(true);
  await act(async () => before.props.actions.focusTitle(uid));
  await act(async () => release());
  expect(editor() === before).toBe(true);
  await act(async () => root.unmount());
});

test('deleting the active section commits the draft before regrouping', async () => {
  const { get, controller, release, root } = await setup();
  await act(async () => {
    controller.dispatch({ type: 'startEditing', uid: 'a' });
  });
  get('Row').actions.drafts.set('a', 'typed');
  await act(async () => get('delete-two').onPress());
  expect(controller.getSnapshot().ui.tasks.a.title).toBe('typed');
  expect(get('Row').isEditing).toBe(false);
  await act(async () => release());
  await act(async () => root.unmount());
});

test.each(['timeout', 'unmount'])('list drops an unfocused draft on %s', async reason => {
  jest.useFakeTimers();
  try {
    const { get, controller, root, release } = await setup();
    release();
    await act(async () => get('Add').onPress());
    const uid = controller.getSnapshot().ui.editingUid!;
    expect(uid).toBeDefined();
    await act(async () => get('Add').onPress());
    expect(controller.getSnapshot().ui.editingUid).toBe(uid);
    if (reason === 'timeout') {
      await act(async () => { jest.advanceTimersByTime(801); });
      expect(controller.getSnapshot().ui.tasks[uid]).toBeUndefined();
    }
    await act(async () => root.unmount());
    expect(controller.getSnapshot().ui.tasks[uid]).toBeUndefined();
  } finally {
    jest.useRealTimers();
  }
});

test('leaving during handoff removes even a draft without a field or current edit', async () => {
  const { get, controller, root, release } = await setup();
  release();
  await act(async () => get('Add').onPress());
  const uid = controller.getSnapshot().ui.editingUid!;
  await act(async () => get('Row').actions.startEditing('a'));
  expect(controller.getSnapshot().ui.editingUid).toBe('a');
  await act(async () => root.unmount());
  expect(controller.getSnapshot().ui.tasks[uid]).toBeUndefined();
  expect(controller.getSnapshot().ui.tasks.a.title).toBe('A');
});
