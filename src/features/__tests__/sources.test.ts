import type { AccountStore } from '../../data/accountStore';
import { makeWorkspace } from '../../data/store/__tests__/fixtures';
import type { ListSession } from '../../data/store/listSession';
import type { TaskListController } from '../../data/taskListController';
import type { ListSource } from '../sources';
import { workspaceAccount } from './helpers/workspaceSource';

test('ListSession satisfies ListSource', async () => {
  const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'Home', tasks: [{ title: 'a' }] }] });
  const session: ListSession = workspace.listSession(ids.Home);
  const source: ListSource = session;
  expect(source.listUrl).toBe(ids.Home);
  expect(source.dispatch({ type: 'rename', uid: 'a', title: 'Renamed' })).toBe(true);
  expect(workspace.task(ids.Home, 'a')?.title).toBe('Renamed');
  expect(source.getSnapshot().ui.tasks.a.title).toBe('Renamed');
});

test('the old controller still satisfies ListSource until Root moves to the workspace', () => {
  const check = (controller: TaskListController): ListSource => controller;
  expect(check).toBeDefined();
  // AccountStore keeps the members the Root adapter reads.
  const members = (store: AccountStore) => [store.subscribe, store.controllerFor, store.task, store.moveTask];
  expect(members).toBeDefined();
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
