import { act } from 'react';
import { createRoot } from 'test-renderer';
import { HttpError } from '../../../data/errors';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { TaskListController } from '../../../data/taskListController';
import { createTodoIcs, type Task } from '../../../model';
import { TaskListScreen } from '../TaskListScreen';

/** FX3: sync failures are banners (state), one-off notices are alerts shown one after another. */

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
  Image: 'Image',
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
jest.mock('../../../ui/components/States', () => ({ ErrorBanner: 'Banner' }));
jest.mock('../../../ui/components/AddBubble', () => ({
  ...jest.requireActual('../../../ui/components/AddBubble'),
  AddBubble: 'Add',
}));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));

const url = 'memory://test/a/';
const t = (uid: string): Task => ({ uid, title: uid, completed: false, tags: [], sortOrder: 1 });

async function setup() {
  const todos = new MemoryTodoStore(url);
  todos.seed('m', createTodoIcs(t('m'), new Date()));
  todos.seed('n', createTodoIcs(t('n'), new Date()));
  const controller = new TaskListController(todos, url);
  const account = { lists: [], moving: false };
  const services: any = {
    meta: new LocalMeta(new MemoryKeyValueStore()),
    store: {
      controllerFor: () => controller,
      getSnapshot: () => account,
      subscribe: () => () => {},
    },
  };
  const root = createRoot();
  await act(async () => {
    root.render(<TaskListScreen title="Test" controller={controller} services={services} />);
  });
  const get = (id: string): any =>
    root.container.queryAll((i) => i.type === id || i.props.testID === id)[0]?.props;
  return { todos, controller, root, get };
}

test('a failing write is a dismissible banner, and a conflict notice is still presented', async () => {
  const { todos, controller, root, get } = await setup();
  todos.failWhen = (call) => call === 'PUT m.ics' && new HttpError('Service Unavailable', 503);
  todos.tamper(url + 'n.ics', (ics) => ics.replace('SUMMARY:n', 'SUMMARY:web'));
  await act(async () => {
    controller.dispatch({ type: 'rename', uid: 'n', title: 'Mine' });
    controller.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await controller.flush();
  });
  expect(get('sync-error').message).toMatch(/HTTP 503/);
  expect(get('Alert')).toMatchObject({ title: 'Note', message: expect.stringMatching(/changed on the server/) });

  await act(async () => get('Alert').onDismiss());
  expect(get('Alert').message).toBeUndefined();
  expect(get('sync-error')).toBeDefined();

  await act(async () => get('sync-error').onDismiss());
  expect(get('sync-error')).toBeUndefined();
  expect(controller.getSnapshot().pending).toBe(1); // the edit is kept
  await act(async () => root.unmount());
});

test('a refused write gets its own banner with Revert', async () => {
  const { todos, controller, root, get } = await setup();
  todos.failWhen = (call) => call === 'PUT m.ics' && new HttpError('Unsupported Media Type', 415);
  await act(async () => {
    controller.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await controller.flush();
  });
  const banner = get('refused-m');
  expect(banner.message).toBe('Couldn\'t save "Milk": the server refused it.');
  expect(banner.action).toMatchObject({ label: 'Revert', accessibilityLabel: 'Revert to server version' });
  await act(async () => {
    banner.action.onPress();
    await controller.flush();
  });
  expect(get('refused-m')).toBeUndefined();
  expect(controller.getSnapshot().ui.tasks.m.title).toBe('m');
  await act(async () => root.unmount());
});

test('Retry, More → Refresh and pull-to-refresh all flush, then read', async () => {
  const { todos, controller, root, get } = await setup();
  todos.failWhen = (call) => call === 'PUT m.ics' && new HttpError('Service Unavailable', 503);
  await act(async () => {
    controller.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await controller.flush();
  });
  const sync = jest.spyOn(controller, 'sync');
  await act(async () => get('sync-error').onRetry());
  await act(async () => get('Bar').onRefresh());
  const pull = get('task-list').modifiers.find((m: any) => m.$type === 'refreshable');
  await act(async () => pull.eventListener({ id: 1 }).catch(() => {}));
  expect(sync).toHaveBeenCalledTimes(3);

  todos.failWhen = undefined;
  todos.calls.length = 0;
  await act(async () => get('Bar').onRefresh());
  expect(todos.calls).toEqual(['PUT m.ics', 'REPORT']);
  expect(get('sync-error')).toBeUndefined();
  await act(async () => root.unmount());
});
