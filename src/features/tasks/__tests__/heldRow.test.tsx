import { act } from 'react';
import { createRoot } from 'test-renderer';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { ConflictCenter, conflictId } from '../../../data/sync/conflicts';
import { MemorySyncStore } from '../../../data/sync/store';
import { TaskListController } from '../../../data/taskListController';
import { createTodoIcs, type Task } from '../../../model';
import { TaskListScreen } from '../TaskListScreen';

/** F1 review: a task row's warning mark follows the hold: it shows when the hold starts and goes when it ends. */

jest.mock('@expo/ui/swift-ui', () => ({
  List: Object.assign((props: any) => jest.requireActual('react').createElement('List', props), {
    ForEach: ({ data, children }: any) =>
      data.map((item: any) => jest.requireActual('react').cloneElement(children({ item }), { key: item.uid })),
  }),
  Toolbar: 'Toolbar', ZStack: 'ZStack', Button: 'Button', Menu: 'Menu', Text: 'Text', Spacer: 'Spacer',
  HStack: 'HStack', Image: 'Image', VStack: 'VStack', BottomSheet: 'BottomSheet', Form: 'Form', Group: 'Group',
}));
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar' }));
jest.mock('../TaskRow', () => ({ TaskRow: 'Row' }));
jest.mock('../../../ui/components/ListHeading', () => ({ ListHeading: 'Heading', useTitleInBar: () => ({}) }));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Alert' }));
jest.mock('../../../ui/components/States', () => ({ ErrorBanner: 'Banner', StatusLine: 'Status' }));
jest.mock('../../../ui/components/AddBubble', () => ({
  ...jest.requireActual('../../../ui/components/AddBubble'),
  AddBubble: 'Add',
}));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));

const url = 'memory://test/a/';
const t = (uid: string, title: string): Task => ({ uid, title, completed: false, tags: [], sortOrder: 1 });

test('a hold shows the mark on its row and a resolve clears it (the row re-renders both times)', async () => {
  const todos = new MemoryTodoStore(url);
  todos.seed('m', createTodoIcs(t('m', 'buy milk'), new Date('2026-12-15T11:00:00Z')));
  const center = new ConflictCenter(new MemorySyncStore());
  const controller = new TaskListController(todos, url, { records: new MemorySyncStore(), conflicts: center });
  const account = { lists: [{ url, displayName: 'Test', readOnly: false }], tasks: [], moving: false, offline: false };
  const services: any = {
    meta: new LocalMeta(new MemoryKeyValueStore()),
    store: { controllerFor: () => controller, getSnapshot: () => account, subscribe: () => () => {}, conflicts: center },
    sync: { run: jest.fn(async () => {}) },
  };
  await controller.refresh();
  const root = createRoot();
  await act(async () => root.render(<TaskListScreen title="Test" controller={controller} services={services} />));
  const row = () => root.container.queryAll((i) => i.type === 'Row' && i.props.row.uid === 'm')[0].props;
  expect(row().held).toBe(false);

  // An overlapping title edit on both sides: the task is held on a fields conflict.
  todos.tamper(`${url}m.ics`, (ics) => ics.replace(/^SUMMARY:.*$/m, 'SUMMARY:buy soy milk'));
  await act(async () => {
    controller.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
    await controller.flush();
    await controller.persisted();
  });
  expect(controller.isHeld('m')).toBe(true);
  expect(row().held).toBe(true);

  await act(async () => {
    await center.resolve(conflictId({ kind: 'list', url }, 'm', 'fields'), { kind: 'fields', choices: { title: 'cloud' } });
    await controller.flush();
    await controller.persisted();
  });
  expect(controller.isHeld('m')).toBe(false);
  expect(row().held).toBe(false);
  await act(async () => root.unmount());
});

test('an arriving row whose queued move waits on a transfer conflict has the mark', async () => {
  const todos = new MemoryTodoStore(url);
  const center = new ConflictCenter(new MemorySyncStore());
  const controller = new TaskListController(todos, url, { records: new MemorySyncStore(), conflicts: center });
  const account = {
    lists: [{ url, displayName: 'Test', readOnly: false }], moving: false, offline: false,
    tasks: [{ listUrl: url, moving: true, task: t('x', 'Moved') }, { listUrl: url, moving: true, task: t('y', 'Also moved') }],
  };
  const services: any = {
    meta: new LocalMeta(new MemoryKeyValueStore()),
    store: { controllerFor: () => controller, getSnapshot: () => account, subscribe: () => () => {}, conflicts: center },
    sync: { run: jest.fn(async () => {}) },
  };
  await controller.refresh();
  const root = createRoot();
  await act(async () => root.render(<TaskListScreen title="Test" controller={controller} services={services} />));
  const row = (uid: string) => root.container.queryAll((i) => i.type === 'Row' && i.props.moving && i.props.row.uid === uid)[0].props;
  expect(row('x').held).toBe(false);
  await act(async () => {
    await center.record({
      id: 'transfer:1|x|readOnly', owner: { kind: 'transfer', id: '1' }, kind: 'readOnly',
      object: { type: 'task', key: 'x', title: 'Moved', where: 'Other' }, options: [{ id: 'cancel', label: 'Cancel Move' }],
    });
  });
  expect(row('x').held).toBe(true);
  expect(row('y').held).toBe(false);
  await act(async () => root.unmount());
});
