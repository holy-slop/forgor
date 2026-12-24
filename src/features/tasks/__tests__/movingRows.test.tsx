import { act } from 'react';
import { createRoot } from 'test-renderer';
import { A, B, setup } from '../../../data/__tests__/helpers/account';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { ManualConnectivity } from '../../../data/sync/connectivity';
import { MemorySyncStore } from '../../../data/sync/store';
import { TaskListScreen } from '../TaskListScreen';

/** C6: a subtree a queued move takes away leaves its list screen and shows, dimmed, at the end of the target's. */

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
jest.mock('../../../ui/components/AddBubble', () => ({
  ...jest.requireActual('../../../ui/components/AddBubble'),
  AddBubble: 'Add',
}));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));

async function queued() {
  const network = new ManualConnectivity(true);
  const s = setup({ options: { records: new MemorySyncStore(), connectivity: network } });
  await s.store.refresh();
  network.set(false);
  expect((await s.store.moveTask(A, 'trip', B)).placement).toBe('queued');
  const services: any = { store: s.store, meta: new LocalMeta(new MemoryKeyValueStore()) };
  const root = createRoot();
  const render = async (url: string) => {
    await act(async () => {
      root.render(<TaskListScreen key={url} title="List" controller={s.store.controllerFor(url)} services={services} />);
    });
    return root.container
      .queryAll((i) => (i.type as unknown) === 'Row')
      .map((i) => `${i.props.row.task.title}${i.props.moving ? ' (moving)' : ''}@${i.props.row.depth}`);
  };
  return { render, root };
}

test('the source list screen no longer shows the moving subtree', async () => {
  const { render, root } = await queued();
  expect(await render(A)).toEqual(['Milk@0']);
  await act(async () => root.unmount());
});

test('the target list screen shows it at the end, dimmed and nested', async () => {
  const { render, root } = await queued();
  // Completed subtasks stay hidden while the list hides completed reminders.
  expect(await render(B)).toEqual([
    'Report@0',
    'Mail@0',
    'Plan trip (moving)@0',
    'Book hotel (moving)@1',
    'Compare prices (moving)@2',
  ]);
  await act(async () => root.unmount());
});
