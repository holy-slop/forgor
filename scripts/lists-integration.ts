import { randomUUID } from 'node:crypto';

import { createTodoIcs, type Task } from '../src/model';
import { createCalDav, nextOrder, type TaskListInfo } from '../src/data/caldav';
import { authHeader } from '../src/data/account';
import { AccountStore } from '../src/data/accountStore';
import { MemoryKeyValueStore } from '../src/data/local';
import { loadAccount } from './lib/localConfig';
import { assertTestList, assertTestName, TEST_PREFIX, testScopedStore } from './lib/testScope';

async function main() {
  const account = loadAccount();
  const caldav = createCalDav(account);
  const { lists } = caldav;
  const lookup = () => lists.listTaskLists();
  const name = `${TEST_PREFIX} ${randomUUID()}`;
  const renamed = name + ' renamed';
  const moveName = `${TEST_PREFIX} ${randomUUID()} move target`;
  const before = await lookup();
  const order = nextOrder(before);
  let url: string | undefined;
  let moveUrl: string | undefined;
  let stage = 'create';

  async function checked(target: string) {
    const list = await assertTestList(lookup, target);
    if (![name, renamed, moveName].includes(list.serverDisplayName ?? '')) throw new Error('Unexpected list');
    return list;
  }

  /** Moves a parent with its child from the first throwaway list into a second one (D2). */
  async function moveBetweenLists() {
    stage = 'move: create target list';
    assertTestName(moveName);
    moveUrl = (await lists.createList({ displayName: moveName })).url;
    await checked(url!);
    await checked(moveUrl);
    // The URLs as the listing reports them (the store matches tasks to lists by these).
    const from = url!;
    const to = moveUrl;
    const todos = testScopedStore(caldav.todos, lookup);
    stage = 'move: create tasks';
    const parent: Task = { uid: randomUUID(), title: 'Spike Test move parent', tags: [], completed: false, sortOrder: 1 };
    const child: Task = { uid: randomUUID(), parentUid: parent.uid, title: 'Spike Test move child', tags: [], completed: false, sortOrder: 1 };
    for (const task of [parent, child]) await todos.createTodo(from, task.uid, createTodoIcs(task));
    stage = 'move: move parent with child';
    const store = new AccountStore({
      local: new MemoryKeyValueStore(),
      todos,
      // Only the two throwaway lists: the store never reads or touches any other list.
      lists: { listTaskLists: async () => (await lookup()).filter(l => l.url === from || l.url === to) },
    });
    await store.refresh();
    const result = await store.moveTask(from, parent.uid, to);
    if (result.failed || result.placement !== 'done' || result.remaining.length > 0) throw new Error('Move failed');
    console.log('move passed');
    stage = 'move: verify';
    const read = async (list: string) => {
      const verify = new AccountStore({
        local: new MemoryKeyValueStore(), todos,
        lists: { listTaskLists: async () => (await lookup()).filter(l => l.url === list) },
      });
      await verify.refresh();
      return verify.getSnapshot().tasks.filter(t => t.listUrl === list).map(t => t.task);
    };
    const inTarget = await read(to);
    const inSource = await read(from);
    const movedParent = inTarget.find(t => t.uid === parent.uid);
    const movedChild = inTarget.find(t => t.uid === child.uid);
    if (!movedParent || movedParent.parentUid || movedChild?.parentUid !== parent.uid) throw new Error('Target mismatch');
    if (inSource.length > 0) throw new Error('Source not empty');
    console.log('move verify passed');
    store.dispose();
  }

  async function verify(expected: Partial<TaskListInfo>) {
    const actual = await checked(url!);
    for (const key of Object.keys(expected) as (keyof TaskListInfo)[]) {
      if (actual[key] !== expected[key]) throw new Error('Readback mismatch');
    }
    console.log(`${stage} passed`);
  }

  async function change(label: string, patch: Parameters<typeof lists.updateList>[1]) {
    stage = label;
    if (patch.displayName !== undefined) assertTestName(patch.displayName);
    const target = await checked(url!);
    await lists.updateList(target.url, patch);
    await verify(patch);
  }

  try {
    assertTestName(name);
    url = (await lists.createList({ displayName: name, color: '#FF9500', icon: 'star' })).url;
    await verify({ serverDisplayName: name, color: '#FF9500', icon: 'star', order, readOnly: false });
    await change('rename', { displayName: renamed });
    await change('recolour', { color: '#34C759' });
    await change('set icon', { icon: 'checklist' });
    await change('clear icon', { icon: undefined });
    await change('reorder', { order: 0 });
    await moveBetweenLists();
  } catch {
    console.error(`Failed at ${stage}`);
    process.exitCode = 1;
  }

  /** Permanent delete (no trash bin) of a throwaway list this run created. */
  async function cleanup(listName: string, listUrl: string | undefined, label: string) {
    try {
      // Creation may have succeeded even if its follow-up PROPPATCH or PROPFIND failed.
      if (!listUrl) {
        const matches = (await lookup()).filter(item => item.serverDisplayName === listName &&
          !before.some(old => old.url === item.url));
        if (matches.length === 0 && listName === moveName) return; // never created
        if (matches.length !== 1) throw new Error('Cannot confirm cleanup target');
        listUrl = matches[0].url;
      }
      const target = await checked(listUrl);
      const response = await fetch(target.url, {
        method: 'DELETE', redirect: 'error',
        headers: { authorization: authHeader(account), 'X-NC-CalDAV-No-Trashbin': '1' },
      });
      if (response.status !== 204 || (await lookup()).some(item => item.url === target.url)) {
        throw new Error('Cleanup failed');
      }
      console.log(`${label} passed`);
    } catch {
      console.error(`Failed at ${label}. Check the throwaway list.`);
      process.exitCode = 1;
    }
  }

  await cleanup(moveName, moveUrl, 'Permanent cleanup of the move target');
  await cleanup(name, url, 'Permanent cleanup');
}

main().catch(() => {
  console.error('List integration failed. Check setup and throwaway list cleanup.');
  process.exitCode = 1;
});
