import { act } from 'react';
import { createRoot } from 'test-renderer';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { TaskListController } from '../../../data/taskListController';
import { createTodoIcs } from '../../../model';
import { TaskListScreen } from '../TaskListScreen';

/**
 * The keyboard hand-off through the real rows, title editors and recycled `List.ForEach` (rows
 * keyed by slot, as on the device). The native TextField is a stub whose focus and text events the
 * test sends, as UIKit would. Fake timers never run, so the 800 ms fallbacks cannot do the work.
 */

jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  const host = (name: string) => function Host(props: any) {
    return React.createElement(name, props);
  };
  return {
    List: Object.assign(host('List'), { ForEach: jest.requireActual('@expo/ui/swift-ui').List.ForEach }),
    // A stable handle, like the native view's: the ref attaches once per mount.
    TextField: function TextField({ ref, ...props }: any) {
      const [handle] = React.useState(() => ({
        blur: async () => {},
        focus: async () => {},
        setSelection: async () => {},
      }));
      React.useImperativeHandle(ref, () => handle, [handle]);
      return React.createElement('TextField', props);
    },
    useNativeState: (initial: string) => React.useState(() => ({ value: initial }))[0],
    Toolbar: 'Toolbar', ZStack: 'ZStack', Button: 'Button', Menu: 'Menu', Text: 'Text', Spacer: 'Spacer',
    HStack: 'HStack', Image: 'Image', VStack: 'VStack', BottomSheet: 'BottomSheet', Form: 'Form',
    Group: 'Group', SwipeActions: Object.assign(host('SwipeActions'), { Actions: 'Actions' }),
  };
});
jest.mock('../../../platform/openLinkNatively', () => ({ openLinkNatively: jest.fn() }));
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar' }));
jest.mock('../../../ui/components/ListHeading', () => ({ ListHeading: 'Heading', useTitleInBar: () => ({}) }));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Alert' }));
jest.mock('../../../ui/components/BottomSearchField', () => ({ BottomSearchField: 'Search' }));
jest.mock('../../../ui/components/AddBubble', () => ({
  ...jest.requireActual('../../../ui/components/AddBubble'),
  AddBubble: 'Add',
}));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

async function setup(sort: 'manual' | 'title') {
  const url = 'memory://test/a/';
  const todos = new MemoryTodoStore(url);
  const seed = (uid: string, title: string, sortOrder: number, tags: string[] = []) =>
    todos.seed(uid, createTodoIcs({ uid, title, completed: false, tags, sortOrder }, new Date()));
  seed('a', 'Alpha', 1);
  seed('b', 'Beta', 2, ['home']);
  const controller = new TaskListController(todos, url);
  const account = { lists: [{ url, displayName: 'Test', readOnly: false }], tasks: [], moving: false };
  const meta = new LocalMeta(new MemoryKeyValueStore());
  await meta.setListPrefs(url, { sort, showCompleted: false });
  const services: any = {
    meta,
    store: { controllerFor: () => controller, getSnapshot: () => account, subscribe: () => () => {} },
  };
  const root = createRoot();
  await act(async () => {
    root.render(<TaskListScreen title="Test" controller={controller} services={services} />);
  });
  const field = (uid: string): any =>
    root.container.queryAll((i) => i.type === 'TextField' && i.props.testID === 'title-input-' + uid)[0]?.props;
  const button = (id: string): any => root.container.queryAll((i) => i.props.testID === id)[0]?.props;
  const uids = () => Object.keys(controller.getSnapshot().ui.tasks);
  return { root, controller, field, button, uids };
}

// UIKit reports the two focus changes of a hand-off in either order.
test.each([
  ['manual', 'focus first'],
  ['manual', 'blur first'],
  ['title', 'focus first'],
  ['title', 'blur first'],
] as const)('Backspace on an empty new row (%s sort, %s) goes as soon as the row above takes focus', async (sort, order) => {
  const { root, controller, field, button, uids } = await setup(sort);
  const handOff = async (from: string, to: string) => {
    if (order === 'blur first') await act(async () => field(from)?.onFocusChange(false));
    await act(async () => field(to).onFocusChange(true));
    if (order === 'focus first') await act(async () => field(from)?.onFocusChange(false));
  };
  // Tap the last row's title: its editor mounts and takes focus.
  await act(async () => button('title-b').onPress());
  await act(async () => field('b').onFocusChange(true));
  // Return: a blank row opens below and takes focus.
  await act(async () => field('b').onTextChange('Beta\n'));
  const blank = controller.getSnapshot().ui.editingUid!;
  expect(blank).not.toBe('b');
  await handOff('b', blank);
  expect(field('b')).toBeUndefined();
  await act(async () => controller.flush());
  // Type, delete it again, then Backspace on the empty row.
  for (const value of ['\u200ba', '\u200baa', '\u200ba', '\u200b']) {
    await act(async () => field(blank).onTextChange(value));
  }
  await act(async () => field(blank).onTextChange(''));
  expect(controller.getSnapshot().ui.editingUid).toBe('b');
  expect(field(blank)).toBeDefined(); // still first responder until the row above takes over
  await handOff(blank, 'b');
  // No timer has run: the hand-off itself removed the blank row.
  expect(uids().sort()).toEqual(['a', 'b']);
  expect(field(blank)).toBeUndefined();
  expect(controller.getSnapshot().ui.editingUid).toBe('b');
  await act(async () => root.unmount());
});
