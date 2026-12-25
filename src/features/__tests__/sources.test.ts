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
