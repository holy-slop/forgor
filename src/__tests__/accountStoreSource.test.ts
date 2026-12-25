import { accountSourceFor } from '../accountStoreSource';
import { A, B, setup } from '../data/__tests__/helpers/account';
import { AccountStore } from '../data/accountStore';
import { createDemoStore, DEMO_LISTS, MemoryListCollections } from '../data/demo';
import { HttpError } from '../data/errors';
import { LocalMeta, MemoryKeyValueStore } from '../data/local';

test('the adapter over the old account store moves a task and reads the account', async () => {
  const { store } = setup();
  await store.refresh();
  const account = accountSourceFor(store);
  expect(account.lists()).toBe(store.getSnapshot().lists);
  expect(account.listSource(A)).toBe(store.controllerFor(A));
  expect(await account.moveTask(A, 'trip', B)).toEqual({ uid: 'trip' });
  expect(account.task(B, 'trip')).toBeDefined();
});

test('a move that did not complete rejects with the store\'s notice, which it takes', async () => {
  const { store } = setup();
  await store.refresh();
  const account = accountSourceFor(store);
  jest.spyOn(store, 'moveTask').mockResolvedValueOnce({ placement: 'none', moved: [], remaining: ['trip'], failed: { message: 'Refused' } });
  await expect(account.moveTask(A, 'trip', B)).rejects.toThrow('Refused');
  expect(store.getSnapshot().notice).toBeUndefined();
});

test('the adapter changes lists through the store\'s collections, keeping the icon on the device too', async () => {
  const local = new MemoryKeyValueStore();
  const meta = new LocalMeta(local);
  const lists = new MemoryListCollections(DEMO_LISTS);
  const store = new AccountStore({ local, todos: createDemoStore(), lists });
  await store.refresh();
  const account = accountSourceFor(store, meta);
  const [first, groceries, work, home] = DEMO_LISTS;
  const url = account.createList({ name: 'Trip', color: '#34C759', icon: 'airplane' });
  expect(account.lists().find((l) => l.url === url)).toMatchObject({ displayName: 'Trip', color: '#34C759' });
  account.updateList(groceries.url, { displayName: 'Food', icon: 'cart' });
  account.reorderLists([work.url, first.url]);
  await store.collections.flush();
  await Promise.resolve();
  const server = await lists.listTaskLists();
  expect(server.find((l) => l.displayName === 'Trip')).toBeDefined();
  expect(server.find((l) => l.url === groceries.url)?.displayName).toBe('Food');
  expect(server.find((l) => l.url === work.url)?.order).toBe(0);
  expect(server.find((l) => l.url === first.url)?.order).toBe(1);
  expect(await meta.getIcon(groceries.url)).toBe('cart');

  await account.deleteList(home.url);
  expect((await lists.listTaskLists()).some((l) => l.url === home.url)).toBe(false);
  jest.spyOn(lists, 'deleteList').mockRejectedValueOnce(new HttpError('Forbidden', 403));
  await expect(account.deleteList(work.url)).rejects.toMatchObject({ status: 403 });
  store.dispose();
});

test('the adapter edits a tag in the store and the recent tags, and dispatches to a list', async () => {
  const { store } = setup();
  await store.refresh();
  const meta = new LocalMeta(new MemoryKeyValueStore());
  await meta.noteTagsUsed(['travel']);
  const account = accountSourceFor(store, meta);
  expect(await account.editTag('travel', 'Trips')).toEqual({ changed: 1 });
  expect(account.task(A, 'trip')?.tags).toEqual(['Trips']);
  expect(await meta.getRecentTags()).toEqual(['Trips']);
  expect(account.dispatch(A, { type: 'rename', uid: 'trip', title: 'Renamed' })).toBe(true);
  expect(account.task(A, 'trip')?.title).toBe('Renamed');
});
