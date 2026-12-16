import { defaultList } from '../../smart/logic';
import { AccountStore } from '../../../data/accountStore';
import { DeckDueItemsSource } from '../../../data/deck';
import { createDemoDeckStore, createDemoStore, DEMO_LISTS, MemoryListCollections } from '../../../data/demo';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { buildHome, moveRows } from '../home';

test('demo Home combines both stores and preserves a group through drag and refresh', async () => {
  const now = new Date(2026, 11, 16, 12);
  const local = new MemoryKeyValueStore();
  const meta = new LocalMeta(local);
  const lists = new MemoryListCollections(DEMO_LISTS);
  const deck = createDemoDeckStore(now, () => now);
  const store = new AccountStore({
    local, lists, todos: createDemoStore(now), dueItems: new DeckDueItemsSource(deck), now: () => now,
  });
  await store.refresh();
  const data = buildHome(store.getSnapshot(), [], [], now);
  expect(data.counts).toEqual({ today: 10, scheduled: 15, all: 16, completed: 2 });
  expect(data.rows.map(row => row.count)).toEqual([2, 3, 7, 4]);
  const group = { id: 'group', name: 'Together', listUrls: DEMO_LISTS.slice(0, 2).map(l => l.url) };
  await meta.setGroups([group]);
  const grouped = buildHome(store.getSnapshot(), await meta.getGroups(), [], now);
  const move = moveRows(grouped.rows, 2, 0)!;
  await meta.setGroups(move.groups);
  await store.refresh();
  const refreshed = buildHome(store.getSnapshot(), await meta.getGroups(), [], now);
  expect(refreshed.rows[0]).toMatchObject({ kind: 'group', count: 9 });
  store.dispose();
});

test('demo Home appends new calendars in creation order and keeps the Today default', async () => {
  const now = new Date();
  const lists = new MemoryListCollections(DEMO_LISTS);
  const todos = createDemoStore(now);
  const store = new AccountStore({ local: new MemoryKeyValueStore(), lists, todos });
  await store.refresh();
  const rows = () => buildHome(store.getSnapshot(), [], [], now).rows.map(r => r.key);
  const samples = rows();
  const first = defaultList(store.getSnapshot().lists);
  const expected = [...samples];
  expect(DEMO_LISTS.map(list => list.order)).toEqual([0, 0, 0, 0]);
  for (const displayName of ['Z', 'A']) {
    const { url, order } = await lists.createList({ displayName });
    expect(order).toBe(expected.length - samples.length + 1);
    todos.addList(url);
    expected.push('list:' + url);
  }
  await store.refresh({ full: true });

  expect(rows()).toEqual(expected);
  const account = store.getSnapshot().lists;
  expect(account.map(l => 'list:' + l.url)).toEqual(expected);
  expect(defaultList(account)).toBe(first);
  store.dispose();
});
