import { makeWorkspace } from '../../data/store/__tests__/fixtures';
import type { ListSession } from '../../data/store/listSession';
import { accountSourceOf as workspaceAccount, boardsSourceOf, type ListSource } from '../sources';

test('ListSession satisfies ListSource', async () => {
  const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'Home', tasks: [{ title: 'a' }] }] });
  const session: ListSession = workspace.listSession(ids.Home);
  const source: ListSource = session;
  expect(source.listUrl).toBe(ids.Home);
  expect(source.dispatch({ type: 'rename', uid: 'a', title: 'Renamed' })).toBe(true);
  expect(workspace.task(ids.Home, 'a')?.title).toBe('Renamed');
  expect(source.getSnapshot().ui.tasks.a.title).toBe('Renamed');
});

test('the workspace account source moves a task and reports its uid', async () => {
  const { workspace, ids } = await makeWorkspace({
    lists: [{ name: 'Home', tasks: [{ title: 'a' }] }, { name: 'Work', tasks: [{ title: 'b' }] }],
  });
  const account = workspaceAccount(workspace);
  expect(account.lists().map((l) => l.displayName)).toEqual(['Home', 'Work']);
  expect(await account.moveTask(ids.Home, 'a', ids.Work)).toEqual({ uid: 'a' });
  expect(account.task(ids.Work, 'a')?.title).toBe('a');
  expect(account.listSource(ids.Work)).toBe(workspace.listSession(ids.Work));
});

test('the workspace account source creates, changes, reorders and deletes lists and edits tags', async () => {
  const { workspace, ids } = await makeWorkspace({
    lists: [{ name: 'Home', tasks: [{ title: 'a', tags: ['x'] }] }, { name: 'Work' }],
  });
  const account = workspaceAccount(workspace);
  const trip = account.createList({ name: 'Trip', color: '#34C759', icon: 'airplane' });
  account.updateList(ids.Work, { displayName: 'Office', color: '#FF3B30' });
  expect(account.lists().map((l) => [l.displayName, l.color])).toEqual([
    ['Home', '#007AFF'], ['Office', '#FF3B30'], ['Trip', '#34C759'],
  ]);
  account.reorderLists([trip, ids.Home, ids.Work]);
  expect(account.lists().map((l) => l.displayName)).toEqual(['Trip', 'Home', 'Office']);
  expect(await account.editTag('x', 'y')).toEqual({ changed: 1 });
  expect(account.task(ids.Home, 'a')?.tags).toEqual(['y']);
  expect(account.dispatch(ids.Home, { type: 'rename', uid: 'a', title: 'b' })).toBe(true);
  expect(account.task(ids.Home, 'a')?.title).toBe('b');
  await account.deleteList(ids.Home);
  expect(account.lists().map((l) => l.displayName)).toEqual(['Trip', 'Office']);
  expect(account.task(ids.Home, 'a')).toBeUndefined();
});

test('the workspace boards source lists, creates and deletes boards, and shares their sessions', async () => {
  const { workspace, ids } = await makeWorkspace({
    boards: [{ title: 'Plan', columns: [{ title: 'To do', cards: [{ title: 'Card' }] }] }, { title: 'Shared' }],
  });
  workspace.store.transact((tx) => tx.put('boards', ids.Shared, { ...tx.get('boards', ids.Shared)!.data, canManage: false }));
  await workspace.meta.setBoardPrefs(ids.Plan, { view: 'columns', currentStackId: ids['To do'] });
  const boards = boardsSourceOf(workspace);
  expect(boards.boards().map((b) => b.title)).toEqual(['Plan', 'Shared']);
  expect(boards.session(ids.Plan)).toBe(workspace.boardSession(ids.Plan));
  const trip = boards.create({ title: 'Trip', color: '#34C759' });
  expect(boards.boards().map((b) => [b.title, b.color, b.canManage])).toEqual([
    ['Plan', '#007AFF', true], ['Shared', '#007AFF', false], ['Trip', '#34C759', true],
  ]);
  await boards.delete(ids.Plan);
  expect(boards.boards().map((b) => b.title)).toEqual(['Shared', 'Trip']);
  expect(workspace.store.getState().tables.cards.size).toBe(0);
  expect(await workspace.meta.getBoardPrefs(ids.Plan)).toBeNull();
  // A board shared without manage rights stays; its session says why.
  await boards.delete(ids.Shared);
  expect(boards.boards().map((b) => b.title)).toEqual(['Shared', 'Trip']);
  expect(boards.session(ids.Shared).getSnapshot().notice).toBe('This board is read-only.');
  await expect(boards.delete('gone')).resolves.toBeUndefined();
  expect(trip).toBeTruthy();
});
