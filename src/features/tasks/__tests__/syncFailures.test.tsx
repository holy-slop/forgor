import { act } from 'react';
import { createRoot } from 'test-renderer';
import { HttpError } from '../../../data/errors';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { MemorySyncStore } from '../../../data/sync/store';
import { TaskListController } from '../../../data/taskListController';
import { createTodoIcs, type Task } from '../../../model';
import { TaskListScreen } from '../TaskListScreen';
import { instrument } from '../../../data/__tests__/helpers/caldav';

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
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar' }));
jest.mock('../TaskRow', () => ({ TaskRow: 'Row' }));
jest.mock('../../../ui/components/ListHeading', () => ({
  ListHeading: 'Heading',
  useTitleInBar: () => ({}),
}));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Alert' }));
jest.mock('../../../ui/components/States', () => ({ ErrorBanner: 'Banner', StatusLine: 'Status' }));
jest.mock('../../../ui/components/AddBubble', () => ({
  ...jest.requireActual('../../../ui/components/AddBubble'),
  AddBubble: 'Add',
}));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));

const url = 'memory://test/a/';
const t = (uid: string): Task => ({ uid, title: uid, completed: false, tags: [], sortOrder: 1 });

async function setup(records?: MemorySyncStore) {
  const todos = instrument(new MemoryTodoStore(url));
  todos.seed('m', createTodoIcs(t('m'), new Date()));
  todos.seed('n', createTodoIcs(t('n'), new Date()));
  const controller = new TaskListController(todos, url, { records });
  // The open list is browseable (FX6: a list missing from the inventory is unavailable).
  const account = { lists: [{ url, displayName: 'Test', readOnly: false }], tasks: [], moving: false, offline: false };
  const services: any = {
    meta: new LocalMeta(new MemoryKeyValueStore()),
    store: {
      controllerFor: () => controller,
      getSnapshot: () => account,
      subscribe: () => () => {},
    },
    // A sync pass, for this list: read, then send.
    sync: {
      run: jest.fn(async () => {
        await controller.refresh().catch(() => {});
        await controller.flush();
      }),
    },
  };
  const root = createRoot();
  await act(async () => {
    root.render(<TaskListScreen title="Test" controller={controller} services={services} />);
  });
  const get = (id: string): any =>
    root.container.queryAll((i) => i.type === id || i.props.testID === id)[0]?.props;
  const rerender = () => act(async () => {
    root.render(<TaskListScreen title="Test" controller={controller} services={services} />);
  });
  return { todos, controller, root, get, account, rerender, services };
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

  await act(async () => get('Alert').onDismiss(get('Alert').eventKey));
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

test('Retry, More → Refresh and pull-to-refresh all run a full sync pass (read, then flush)', async () => {
  const { todos, controller, root, get, services } = await setup();
  todos.failWhen = (call) => call === 'PUT m.ics' && new HttpError('Service Unavailable', 503);
  await act(async () => {
    controller.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await controller.flush();
  });
  await act(async () => get('sync-error').onRetry());
  await act(async () => get('Bar').onRefresh());
  const pull = get('task-list').modifiers.find((m: any) => m.$type === 'refreshable');
  await act(async () => pull.eventListener({ id: 1 }).catch(() => {}));
  expect(services.sync.run.mock.calls).toEqual([[{ full: true }], [{ full: true }], [{ full: true }]]);

  todos.failWhen = undefined;
  todos.calls.length = 0;
  await act(async () => get('Bar').onRefresh());
  expect(todos.calls).toEqual(['REPORT', 'PUT m.ics']);
  expect(get('sync-error')).toBeUndefined();
  await act(async () => root.unmount());
});

test('local notices queue, and dismissal acknowledges the event the alert showed', async () => {
  const { todos, controller, root, get } = await setup();
  todos.tamper(url + 'n.ics', (ics) => ics.replace('SUMMARY:n', 'SUMMARY:web'));
  await act(async () => {
    controller.dispatch({ type: 'rename', uid: 'n', title: 'Mine' });
    await controller.flush();
  });
  const conflict = get('Alert').eventKey;
  expect(get('Alert').message).toMatch(/changed on the server/);
  // Two local settings writes fail while the conflict is open.
  const preferences = get('Bar').preferences as (sort: string, showCompleted: boolean) => void;
  const failing = jest.spyOn(LocalMeta.prototype, 'setListPrefs').mockRejectedValue(new Error('disk'));
  await act(async () => {
    preferences('title', true);
    preferences('manual', true);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  failing.mockRestore();
  // The screen acknowledges by key: the conflict goes, both local notices stay queued.
  await act(async () => get('Alert').onDismiss(conflict));
  expect(controller.getSnapshot().notice).toBeUndefined();
  const first = get('Alert');
  expect(first.message).toBe('Could not save list settings on this device.');
  await act(async () => first.onDismiss(first.eventKey));
  const second = get('Alert');
  expect(second.message).toBe('Could not save list settings on this device.');
  expect(second.eventKey).not.toBe(first.eventKey);
  await act(async () => second.onDismiss(second.eventKey));
  expect(get('Alert').message).toBeUndefined();
  await act(async () => root.unmount());
});

test('a stale acknowledgment clears nothing', async () => {
  const { todos, controller, root, get } = await setup();
  todos.tamper(url + 'n.ics', (ics) => ics.replace('SUMMARY:n', 'SUMMARY:web'));
  await act(async () => {
    controller.dispatch({ type: 'rename', uid: 'n', title: 'Mine' });
    await controller.flush();
  });
  await act(async () => get('Alert').onDismiss('local:999'));
  expect(get('Alert').message).toMatch(/changed on the server/);
  await act(async () => root.unmount());
});

test('C7: offline, a failed write is the status line with the list\'s waiting changes, not a banner', async () => {
  const { todos, controller, get, account, rerender } = await setup();
  todos.failWhen = (call) => call === 'PUT m.ics' && new TypeError('Network request failed');
  await act(async () => {
    controller.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await controller.flush();
  });
  account.offline = true; // the account store notes the offline failure
  await rerender();
  expect(get('sync-error')).toBeUndefined();
  expect(get('Status')).toMatchObject({ lines: ['Offline · 1 change waiting'] });
});

test('C7: a dismissed storage error still says why sending waits', async () => {
  const records = new MemorySyncStore();
  jest.spyOn(records, 'batch').mockRejectedValue(new Error('disk'));
  const { controller, get } = await setup(records);
  await act(async () => {
    controller.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await controller.flush();
  });
  const text = "Changes couldn't be saved on this device.";
  expect(get('sync-error').message).toBe(text);
  await act(async () => get('sync-error').onDismiss());
  expect(get('sync-error')).toBeUndefined();
  expect(get('Status')).toMatchObject({ lines: [text] });
  controller.dispose();
});

test('C7: kept titles are not changes waiting (they never sync)', async () => {
  const { controller, get, account, rerender } = await setup();
  await act(async () => {
    await controller.refresh();
    controller.watchInput(() => ({ m: 'Typed' }));
    controller.setReadOnly(true, { preservePending: true });
    controller.stageInput();
  });
  expect(controller.getSnapshot()).toMatchObject({ pending: 1, kept: [expect.objectContaining({ title: 'Typed' })] });
  account.offline = true;
  await rerender();
  expect(get('Status')).toMatchObject({ lines: ['Offline'] });
});
