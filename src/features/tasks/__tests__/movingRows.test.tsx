import { act } from 'react';
import { createRoot } from 'test-renderer';
import { A, B, RO, setup } from '../../../data/__tests__/helpers/account';
import { STILL_MOVING } from '../../../data/movingLocks';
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
jest.mock('../../home/Editor', () => ({ HomeEditor: 'Editor' }));
jest.mock('../details/ListPicker', () => ({ ListPicker: 'Picker' }));
jest.mock('../details/FieldText', () => ({ FieldText: 'Field' }));
jest.mock('../../../ui/details/TagCombobox', () => ({ TagCombobox: 'Tag' }));
jest.mock('../details/DueDatePicker', () => ({ DueDatePicker: 'Date' }));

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
  const get = (id: string): any => root.container.queryAll((i) => (i.type as unknown) === id || i.props.testID === id)[0]?.props;
  const row = (uid: string): any => root.container.queryAll((i) => (i.type as unknown) === 'Row' && i.props.row.uid === uid)[0]?.props;
  return { render, root, get, row, store: s.store };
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

test('an edit of an arriving row (tap, check or swipe) says it is still moving', async () => {
  const { render, root, row, get, store } = await queued();
  await render(B);
  const b = store.controllerFor(B);
  await act(async () => row('trip').actions.startEditing('trip'));
  expect(b.getSnapshot().notice).toBe(STILL_MOVING);
  expect(get('Alert').message).toBe(STILL_MOVING);
  await act(async () => b.clearNotice());
  await act(async () => row('hotel').actions.toggleCompleted('hotel', true));
  expect(b.getSnapshot().notice).toBe(STILL_MOVING);
  await act(async () => b.clearNotice());
  await act(async () => row('trip').actions.remove('trip'));
  expect(b.getSnapshot().notice).toBe(STILL_MOVING);
  expect(store.controllerFor(A).getSnapshot().ui.tasks.trip.completed).toBe(false);
  await act(async () => root.unmount());
});

test('arriving rows can be selected and moved back to their list: the queued move is cancelled', async () => {
  const { render, root, row, get, store } = await queued();
  await render(B);
  await act(async () => get('Bar').select(true));
  await act(async () => row('trip').onSelect('trip'));
  expect(row('trip').selected).toBe(true);
  await act(async () => get('Bar').open({ kind: 'move' }));
  await act(async () => get('Picker').onChange(A));
  await act(async () => get('panel-done').onPress());
  expect(store.controllerFor(A).isMoving('trip')).toBe(false);
  expect(store.getSnapshot().tasks.some((t) => t.moving)).toBe(false);
  expect(store.pendingCount()).toBe(0);
  await act(async () => root.unmount());
});

test('arriving rows moved on to another list retarget the queued move', async () => {
  const { render, root, row, get, store } = await queued();
  const moveTask = jest.spyOn(store, 'moveTask');
  await render(B);
  await act(async () => get('Bar').select(true));
  await act(async () => row('trip').onSelect('trip'));
  await act(async () => get('Bar').open({ kind: 'move' }));
  await act(async () => get('Picker').onChange(RO));
  await act(async () => get('panel-done').onPress());
  expect(moveTask).toHaveBeenCalledWith(B, 'trip', RO);
  await act(async () => root.unmount());
});

test('other bulk edits of a selection with arriving rows say they are still moving', async () => {
  const { render, root, row, get, store } = await queued();
  await render(B);
  await act(async () => get('Bar').select(true));
  await act(async () => row('trip').onSelect('trip'));
  await act(async () => get('Bar').complete());
  expect(store.controllerFor(B).getSnapshot().notice).toBe(STILL_MOVING);
  expect(store.controllerFor(A).getSnapshot().ui.tasks.trip.completed).toBe(false);
  await act(async () => root.unmount());
});

test('the target keeps showing the moving rows while their list waits to be deleted', async () => {
  const { render, root, store } = await queued();
  store.collections.remove(A);
  expect(await render(B)).toEqual([
    'Report@0',
    'Mail@0',
    'Plan trip (moving)@0',
    'Book hotel (moving)@1',
    'Compare prices (moving)@2',
  ]);
  await act(async () => root.unmount());
});
