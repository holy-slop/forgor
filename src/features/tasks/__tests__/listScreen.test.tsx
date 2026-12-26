import { act } from 'react';
import { createRoot } from 'test-renderer';
import { LocalMeta } from '../../../data/local';
import { conflictId } from '../../../data/sync/conflicts';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { listFixture } from '../../__tests__/helpers/workspaceSource';
import { TaskListScreen } from '../TaskListScreen';
import { renderList } from './helpers/listScreen';

/** The list screen on the local store: one-off notices, List Settings' Delete List, Refresh, Clear and Move. */

jest.mock('@expo/ui/swift-ui', () => ({
  List: Object.assign((props: any) => jest.requireActual('react').createElement('List', props), {
    ForEach: ({ data, children }: any) =>
      data.map((item: any) => jest.requireActual('react').cloneElement(children({ item }), { key: item.uid })),
  }),
  Toolbar: 'Toolbar', ZStack: 'ZStack', Button: 'Button', Menu: 'Menu', Text: 'Text', Spacer: 'Spacer',
  HStack: 'HStack', Image: 'Image', VStack: 'VStack', BottomSheet: 'BottomSheet', Form: 'Form', Group: 'Group',
  Section: 'Section',
}));
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar' }));
jest.mock('../TaskRow', () => ({ TaskRow: 'Row' }));
jest.mock('../../../ui/components/ListHeading', () => ({ ListHeading: 'Heading', useTitleInBar: () => ({}) }));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Alert' }));
jest.mock('../../../ui/components/AddBubble', () => ({
  ...jest.requireActual('../../../ui/components/AddBubble'),
  AddBubble: 'Add',
}));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));
jest.mock('../../home/Editor', () => ({ HomeEditor: 'Editor' }));
jest.mock('../details/ListPicker', () => ({ ListPicker: 'Picker' }));
jest.mock('../details/DueDatePicker', () => ({ DueDatePicker: 'Date' }));
jest.mock('../../../ui/details/TagCombobox', () => ({ TagCombobox: 'Tag' }));

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

test('local notices queue, and dismissal acknowledges the event the alert showed', async () => {
  const fx = await listFixture([{ uid: 'a', title: 'A' }]);
  const { get, root } = await renderList(fx);
  await act(async () => fx.source.note('Something happened.'));
  const first = get('Alert').eventKey;
  expect(get('Alert').message).toBe('Something happened.');
  // Two local settings writes fail while that notice is open.
  const preferences = get('Bar').preferences as (sort: string, showCompleted: boolean) => void;
  const failing = jest.spyOn(LocalMeta.prototype, 'setListPrefs').mockRejectedValue(new Error('disk'));
  await act(async () => {
    preferences('title', true);
    preferences('manual', true);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  failing.mockRestore();
  // The screen acknowledges by key: the list's notice goes, both local notices stay queued.
  await act(async () => get('Alert').onDismiss(first));
  expect(fx.source.getSnapshot().notice).toBeUndefined();
  const local = get('Alert');
  expect(local.message).toBe('Could not save list settings on this device.');
  await act(async () => local.onDismiss(local.eventKey));
  const second = get('Alert');
  expect(second.message).toBe('Could not save list settings on this device.');
  expect(second.eventKey).not.toBe(local.eventKey);
  await act(async () => second.onDismiss(second.eventKey));
  expect(get('Alert').message).toBeUndefined();
  await act(async () => root.unmount());
});

test('a stale acknowledgment clears nothing', async () => {
  const fx = await listFixture([{ uid: 'a', title: 'A' }]);
  const { get, root } = await renderList(fx);
  await act(async () => fx.source.note('Something happened.'));
  await act(async () => get('Alert').onDismiss('local:999'));
  expect(get('Alert').message).toBe('Something happened.');
  await act(async () => root.unmount());
});

// Spec 26: Delete List in this list's settings. The list leaves the store during the delete; the
// screen keeps its sheet until it has closed and Root pops the route.
test('deleting the list from its own settings closes the sheet, then leaves', async () => {
  const fx = await listFixture([{ uid: 'a', title: 'A' }]);
  const onDeleted = jest.fn();
  const deleteList = jest.fn(async () => { await fx.workspace.deleteList(fx.listId); return undefined; });
  const { get, root } = await renderList(fx, { deleteList, onDeleted });
  await settle();
  await act(async () => get('Bar').open({ kind: 'info' }));
  expect(get('Editor').remove).toEqual(expect.any(Function));
  await act(async () => { get('Editor').remove(); });
  expect(deleteList).toHaveBeenCalledTimes(1);
  expect(fx.account.lists()).toEqual([]);
  expect(get('BottomSheet').isPresented).toBe(false);
  expect(get('Editor').editor.item.name).toBe('Test');
  await act(async () => get('BottomSheet').onDismiss());
  expect(onDeleted).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test('a failed delete from the list\'s settings keeps the list and shows the error in the sheet', async () => {
  const fx = await listFixture([{ uid: 'a', title: 'A' }]);
  const onDeleted = jest.fn();
  const deleteList = jest.fn(async () => 'Could not delete the list. Try again.');
  const { get, root } = await renderList(fx, { deleteList, onDeleted });
  await settle();
  await act(async () => get('Bar').open({ kind: 'info' }));
  await act(async () => { get('Editor').remove(); });
  expect(get('Editor').error).toBe('Could not delete the list. Try again.');
  expect(get('BottomSheet').isPresented).toBe(true);
  expect(get('Bar')).toBeDefined();
  expect(onDeleted).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test('List Settings saves through the given writer', async () => {
  const fx = await listFixture([{ uid: 'a', title: 'A' }]);
  const saveList = jest.fn(async () => {});
  const { get, root } = await renderList(fx, { saveList });
  await settle();
  await act(async () => get('Bar').open({ kind: 'info' }));
  const draft = { name: 'Renamed', color: '#FF0000', icon: '', listIds: [] };
  await act(async () => { get('Editor').save(draft); });
  expect(saveList).toHaveBeenCalledWith(draft);
  expect(get('BottomSheet').isPresented).toBe(false);
  await act(async () => root.unmount());
});

test('More → Refresh and pull to refresh run the sync pass when there is one, and nothing otherwise', async () => {
  const fx = await listFixture([{ uid: 'a', title: 'A' }]);
  const sync = jest.fn(async () => {});
  const { get, root } = await renderList(fx, { sync });
  await act(async () => get('Bar').onRefresh());
  const refreshable = get('task-list').modifiers.find((m: { $type: string }) => m.$type === 'refreshable');
  expect(refreshable).toBeDefined();
  expect(sync).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  const quiet = await renderList(fx);
  await act(async () => quiet.get('Bar').onRefresh());
  await act(async () => quiet.root.unmount());
});

test('Clear Completed deletes the completed reminders as a Clear and keeps their open subtasks', async () => {
  const fx = await listFixture([
    { uid: 'a', title: 'A', completed: true, completedAt: '2024-01-01T00:00:00.000Z' },
    { uid: 'b', title: 'B', parentUid: 'a' },
    { uid: 'c', title: 'C' },
  ]);
  const remove = jest.spyOn(fx.source, 'deleteTasks');
  const { get, root } = await renderList(fx);
  await settle();
  await act(async () => get('Bar').open({ kind: 'clear', months: 0 }));
  await act(async () => get('panel-done').onPress());
  expect(remove).toHaveBeenCalledWith(['a'], 'clear');
  expect(Object.keys(fx.source.getSnapshot().ui.tasks).sort()).toEqual(['b', 'c']);
  expect(fx.workspace.task(fx.listId, 'b')?.parentUid).toBeUndefined();
  expect(get('BottomSheet').isPresented).toBe(false);
  await act(async () => root.unmount());
});

test('Move to List moves the selection with its subtasks and closes the sheet', async () => {
  const fx = await listFixture(
    [{ uid: 'a', title: 'A' }, { uid: 'b', title: 'B', parentUid: 'a' }, { uid: 'c', title: 'C' }],
    { others: [{ name: 'Work', tasks: [{ uid: 'a', title: 'Other A' }] }] },
  );
  const { get, root } = await renderList(fx);
  await settle();
  await act(async () => get('Bar').select(true));
  await act(async () => get('Row').onSelect('a'));
  await act(async () => get('Bar').open({ kind: 'move' }));
  await act(async () => get('Picker').onChange(fx.ids.Work));
  await act(async () => get('panel-done').onPress());
  expect(get('BottomSheet').isPresented).toBe(false);
  expect(Object.keys(fx.source.getSnapshot().ui.tasks)).toEqual(['c']);
  const moved = Object.values(fx.workspace.listSession(fx.ids.Work).getSnapshot().ui.tasks);
  // The colliding uid got a new one there; its subtask followed it.
  expect(moved.map((t) => t.title).sort()).toEqual(['A', 'B', 'Other A']);
  const a = moved.find((t) => t.title === 'A')!;
  expect(a.uid).not.toBe('a');
  expect(moved.find((t) => t.title === 'B')?.parentUid).toBe(a.uid);
  await act(async () => get('BottomSheet').onDismiss());
  expect(get('BottomSheet')).toBeUndefined();
  expect(get('Bar').selected).toBeUndefined();
  await act(async () => root.unmount());
});

test('held rows show the warning mark in a list', async () => {
  const fx = await listFixture([{ uid: 'a', title: 'A' }, { uid: 'b', title: 'B' }]);
  const root = createRoot();
  await act(async () => root.render(withWorkspace(fx.workspace,
    <TaskListScreen title="Test" source={fx.source} account={fx.account} meta={fx.meta} saveList={jest.fn()} />)));
  const held = () => root.container.queryAll((i) => i.type === 'Row').map((r) => [r.props.row.uid, r.props.held]);
  expect(held()).toEqual([['a', false], ['b', false]]);
  const owner = { kind: 'list', id: fx.listId } as const;
  await act(async () => fx.workspace.conflicts.record({
    id: conflictId(owner, 'b', 'fields'), owner, kind: 'fields',
    object: { type: 'task', key: 'b', title: 'B', where: 'Test' }, fields: [],
  }));
  expect(held()).toEqual([['a', false], ['b', true]]);
  await act(async () => root.unmount());
});
