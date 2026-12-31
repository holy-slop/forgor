import { act } from 'react';
import { createRoot } from 'test-renderer';
import { makeWorkspace, type WorkspaceSeed } from '../../../data/store/__tests__/fixtures';
import { selectBoards } from '../../../data/store/selectors';
import type { Workspace } from '../../../data/workspace';
import { workspaceHome } from '../../__tests__/helpers/workspaceSource';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { createListDeletion, ListDeletionContext } from '../listDeletion';
import { useHome, type HomeServices } from '../useHome';

/** Home on the local store: lists, groups and tags everywhere change on the device at once. */

const tick = () => new Promise(resolve => setImmediate(resolve));

const seed: WorkspaceSeed = {
  lists: [
    { name: 'A', tasks: [{ title: 'one', tags: ['Work'] }, { title: 'two', tags: ['work', 'home'], completed: true }] },
    { name: 'B', tasks: [{ title: 'three', tags: ['home'] }] },
    { name: 'C' },
  ],
};

async function mount(more: Partial<HomeServices> = {}, extra?: (workspace: Workspace) => void) {
  const { workspace, ids } = await makeWorkspace(seed);
  extra?.(workspace);
  const services = workspaceHome(workspace, more);
  const deletion = createListDeletion();
  const root = createRoot();
  const box = { view: undefined as unknown as ReturnType<typeof useHome> };
  function Home() {
    box.view = useHome(services, true);
    return null;
  }
  await act(async () => {
    root.render(withWorkspace(workspace, <ListDeletionContext.Provider value={deletion}><Home /></ListDeletionContext.Provider>));
  });
  await act(async () => { await tick(); });
  const names = () => box.view.rows.map(r => r.kind === 'group' ? 'group:' + r.group.name : r.list.name);
  return { workspace, ids, services, deletion, root, box, names };
}

test('New List creates the list on the device at once, last, with its colour and icon', async () => {
  const { workspace, box, names, root } = await mount();
  let failure: string | undefined = 'pending';
  await act(async () => { failure = await box.view.save({ kind: 'List' }, { name: 'Trip', color: '#34C759', icon: 'airplane', listIds: [] }); });
  expect(failure).toBeUndefined();
  expect(names()).toEqual(['A', 'B', 'C', 'Trip']);
  const trip = box.view.lists.find(l => l.name === 'Trip')!;
  expect(trip).toMatchObject({ color: '#34C759', icon: 'airplane' });
  expect(workspace.store.getState().tables.lists.get(trip.id)?.data.name).toBe('Trip');
  await act(async () => root.unmount());
});

test('list settings write only what changed against what the sheet opened with', async () => {
  const { services, ids, box, root } = await mount();
  const update = jest.spyOn(services.account, 'updateList');
  const list = box.view.lists.find(l => l.id === ids.A)!;
  const shown = { name: 'A', color: '#007AFF', icon: 'list.bullet' };
  await act(async () => { await box.view.save({ kind: 'List', item: list }, { ...shown, color: '#007aff', listIds: [], initial: shown }); });
  expect(update).not.toHaveBeenCalled();
  await act(async () => { await box.view.save({ kind: 'List', item: list }, { ...shown, name: 'Renamed', listIds: [], initial: shown }); });
  await act(async () => { await box.view.save({ kind: 'List', item: list }, { ...shown, color: '#FF3B30', icon: 'star', listIds: [], initial: shown }); });
  expect(update.mock.calls).toEqual([[ids.A, { name: 'Renamed' }], [ids.A, { color: '#FF3B30', icon: 'star' }]]);
  expect(box.view.lists.find(l => l.id === ids.A)).toMatchObject({ name: 'Renamed', color: '#FF3B30', icon: 'star' });
  await act(async () => root.unmount());
});

test('New Board creates the board on the device; its settings write only what changed; a read-only board says why', async () => {
  const { workspace, box, root } = await mount();
  const opened = { name: 'Plan', color: '#0082C9', icon: '' };
  let failure: string | undefined = 'pending';
  await act(async () => { failure = await box.view.save({ kind: 'Board' }, { ...opened, listIds: [] }); });
  expect(failure).toBeUndefined();
  const board = selectBoards(workspace.store.getState()).find(b => b.title === 'Plan')!;
  expect(board).toMatchObject({ color: '#0082C9', canManage: true, canEdit: true, archived: false });
  const update = jest.spyOn(workspace.boardSession(board.id), 'updateBoard');
  await act(async () => { await box.view.save({ kind: 'Board', item: board }, { ...opened, color: '#0082c9ff', listIds: [], initial: opened }); });
  expect(update).not.toHaveBeenCalled();
  await act(async () => { await box.view.save({ kind: 'Board', item: board }, { ...opened, name: 'Launch', listIds: [], initial: opened }); });
  expect(update.mock.calls).toEqual([[{ title: 'Launch' }]]);
  expect(workspace.boardSession(board.id).getSnapshot().board.title).toBe('Launch');
  // Shared without MANAGE: nothing is written and the sheet says why.
  const shared = { ...board, canManage: false };
  await act(async () => { failure = await box.view.save({ kind: 'Board', item: shared }, { ...opened, name: 'Other', listIds: [], initial: opened }); });
  expect(failure).toBe('This board is read-only.');
  expect(update).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test('dragging a list reorders the lists on the device; a second drag computes against the first', async () => {
  const { workspace, box, names, root } = await mount();
  await act(async () => { box.view.move([0], 2); });
  expect(names()).toEqual(['B', 'A', 'C']);
  await act(async () => { box.view.move([2], 0); });
  expect(names()).toEqual(['C', 'B', 'A']);
  const stored = [...workspace.store.getState().tables.lists.values()].map(r => r.data)
    .sort((x, y) => x.order - y.order).map(l => l.name);
  expect(stored).toEqual(['C', 'B', 'A']);
  await act(async () => root.unmount());
});

test('groups hold list ids: create, drag as one block, edit membership and delete (members stay)', async () => {
  const { ids, services, box, names, root } = await mount();
  await act(async () => { await box.view.save({ kind: 'Group' }, { name: 'G', color: '', icon: '', listIds: [ids.B, ids.C] }); });
  expect(names()).toEqual(['A', 'group:G', 'B', 'C']);
  expect((await services.meta.getGroups()).map(g => g.listIds)).toEqual([[ids.B, ids.C]]);
  await act(async () => { box.view.move([1], 0); });
  expect(names()).toEqual(['group:G', 'B', 'C', 'A']);
  expect((await services.meta.getGroups())[0]).toMatchObject({ position: 0 });
  const group = () => box.view.rows.flatMap(r => r.kind === 'group' ? [r.group] : [])[0];
  await act(async () => { await box.view.save({ kind: 'Group', item: group() }, { name: 'H', color: '', icon: '', listIds: [ids.C] }); });
  expect(names()).toEqual(['group:H', 'C', 'A', 'B']);
  await act(async () => { await box.view.remove({ kind: 'Group', item: group() }); });
  expect(names()).toEqual(['A', 'B', 'C']);
  expect(await services.meta.getGroups()).toEqual([]);
  await act(async () => root.unmount());
});

test('Delete List (Home or List Settings) deletes it with its tasks, settings and group membership', async () => {
  const { workspace, ids, services, deletion, box, names, root } = await mount();
  await services.meta.setListPrefs(ids.B, { sort: 'title', showCompleted: true });
  await act(async () => { await box.view.save({ kind: 'Group' }, { name: 'G', color: '', icon: '', listIds: [ids.B, ids.C] }); });
  let result: string | undefined = 'pending';
  await act(async () => { result = await deletion.remove(ids.B); });
  expect(result).toBeUndefined();
  expect(names()).toEqual(['A', 'group:G', 'C']);
  expect(workspace.task(ids.B, 'three')).toBeUndefined();
  expect(box.view.tasks.some(t => t.listId === ids.B)).toBe(false);
  expect((await services.meta.getGroups()).map(g => g.listIds)).toEqual([[ids.C]]);
  expect(await services.meta.getListPrefs(ids.B)).toBeNull();
  // From Home's gear sheet.
  const c = box.view.lists.find(l => l.id === ids.C)!;
  await act(async () => { await box.view.remove({ kind: 'List', item: c }); });
  expect(names()).toEqual(['A', 'group:G']);
  await act(async () => root.unmount());
  // Without Home there is nobody to remove the list.
  expect(await deletion.remove(ids.A)).toBe('Could not delete the list. Try again.');
});

test('a list its server won’t let go of (it also holds events) stays, and Home says why', async () => {
  const { services, deletion, box, names, root, ids } = await mount();
  jest.spyOn(services.account, 'deleteList').mockResolvedValue('It holds events.');
  let result: string | undefined;
  await act(async () => { result = await deletion.remove(ids.B); });
  expect(result).toBe('It holds events.');
  await act(async () => { result = await box.view.remove({ kind: 'List', item: box.view.lists.find(l => l.id === ids.B)! }); });
  expect(result).toBe('It holds events.');
  expect(names()).toContain('B');
  await act(async () => root.unmount());
});

test('groups moved while the server is asked keep their new places after the list is gone', async () => {
  const { workspace, ids, services, box, names, root } = await mount();
  await act(async () => { await box.view.save({ kind: 'Group' }, { name: 'Home', color: '', icon: '', listIds: [ids.B] }); });
  const from = names();
  let answer: () => void = () => undefined;
  const remove = services.account.deleteList;
  jest.spyOn(services.account, 'deleteList').mockImplementation(async id => {
    await new Promise<void>(resolve => { answer = resolve; });
    return remove(id);
  });
  let done: Promise<unknown> = Promise.resolve();
  await act(async () => { done = box.view.remove({ kind: 'List', item: box.view.lists.find(l => l.id === ids.A)! }); });
  // The group goes to the other end while the check is out.
  const at = from.indexOf('group:Home');
  await act(async () => { box.view.move([at], at === 0 ? from.length : 0); await tick(); });
  const moved = names();
  expect(moved).not.toEqual(from);
  await act(async () => { answer(); await done; });
  expect(names()).toEqual(moved.filter(name => name !== 'A'));
  void workspace;
  await act(async () => root.unmount());
});

test('a list that is gone counts as deleted, also when the device’s groups can’t be read then', async () => {
  const { ids, services, box, names, root } = await mount();
  const remove = services.account.deleteList;
  jest.spyOn(services.account, 'deleteList').mockImplementation(async id => {
    await remove(id);
    for (const call of ['updateGroups', 'getGroups'] as const) jest.spyOn(services.meta, call).mockRejectedValue(new Error('disk'));
  });
  let result: string | undefined = 'pending';
  await act(async () => { result = await box.view.remove({ kind: 'List', item: box.view.lists.find(l => l.id === ids.B)! }); });
  expect(result).toBeUndefined();
  expect(names()).not.toContain('B');
  await act(async () => root.unmount());
});

test('a read-only list is not deleted or moved', async () => {
  const { ids, deletion, box, names, root } = await mount({}, (workspace) => workspace.store.transact((tx) => {
    tx.put('lists', 'r', { id: 'r', name: 'R', color: '#007AFF', order: 9, readOnly: true });
  }));
  let result: string | undefined;
  await act(async () => { result = await deletion.remove('r'); });
  expect(result).toBe('This list is read-only.');
  let moved: string | undefined;
  await act(async () => { moved = box.view.move([3], 0); });
  expect(moved).toBe('This move would change a read-only list.');
  expect(names()).toEqual(['A', 'B', 'C', 'R']);
  expect(ids.A).toBeDefined();
  await act(async () => root.unmount());
});

test('a tag renamed or deleted everywhere changes every writable reminder and the recent tags', async () => {
  const { workspace, ids, services, box, root } = await mount({}, (workspace) => workspace.store.transact((tx) => {
    tx.put('lists', 'r', { id: 'r', name: 'R', color: '#007AFF', order: 9, readOnly: true });
    tx.put('tasks', 'rt', { id: 'rt', listId: 'r', task: { uid: 'ro', title: 'ro', tags: ['WORK'], completed: false, sortOrder: 1 } });
  }));
  await services.meta.noteTagsUsed(['work', 'home']);
  await act(async () => { await box.view.editTag('Work', ' #Job, '); });
  expect(workspace.task(ids.A, 'one')?.tags).toEqual(['Job']);
  expect(workspace.task(ids.A, 'two')?.tags).toEqual(['Job', 'home']);
  expect(workspace.task('r', 'ro')?.tags).toEqual(['WORK']);
  expect(await services.meta.getRecentTags()).toEqual(['home', 'Job']);
  await act(async () => { await box.view.editTag('home', null); });
  expect(workspace.task(ids.A, 'two')?.tags).toEqual(['Job']);
  expect(workspace.task(ids.B, 'three')?.tags).toEqual([]);
  expect(box.view.home.tags.map(t => t.tag)).toEqual(['Job', 'WORK']);
  await act(async () => root.unmount());
});

test('pull to refresh runs the sync pass when there is one, and otherwise does nothing', async () => {
  const run = jest.fn(async () => {});
  const synced = await mount({ sync: { run } });
  expect(run).not.toHaveBeenCalled();
  await act(async () => synced.box.view.refresh());
  expect(run).toHaveBeenCalledTimes(1);
  await act(async () => synced.root.unmount());
  const local = await mount();
  await act(async () => local.box.view.refresh());
  expect(local.names()).toEqual(['A', 'B', 'C']);
  await act(async () => local.root.unmount());
});
