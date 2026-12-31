import type { NextcloudAccount } from '../../account';
import { createDemoAdapter } from '../../backends/demo';
import type { BackendAdapter } from '../../backends/types';
import { withDeckProbed } from '../../backends/nextcloud';
import { MemoryDeckServer } from '../../deck/memoryServer';
import { MemoryListCollections } from '../../demo/collections';
import { createDemoServer, DEMO_RECORDS, type DemoServer } from '../../demo/server';
import { AuthError, HttpError, OfflineError } from '../../errors';
import { LocalMeta, MemoryKeyValueStore } from '../../local';
import { revokeAppPassword } from '../../loginFlow';
import { MemoryTodoStore } from '../../memoryStore';
import { SILENCE_LIMIT_MS } from '../../requestLimit';
import { createCard, updateCard } from '../../store/boards';
import { deleteTasks, reorderLists, updateList, updateTask } from '../../store/lists';
import type { Row } from '../../store/types';
import { MemorySyncStore } from '../../sync/store';
import type { Timers } from '../../timers';
import { Workspace } from '../../workspace';
import { listEntry, todoIcs } from '../../__tests__/helpers/caldav';
import { AccountConnection, DEMO_CONNECTED, DEMO_SEEDING, type AccountStorage } from '../connection';
import { accountKey, keptRow } from '../formerRemote';
import type { CardSync, TaskSync } from '../../engine/types';

/** Sign-in, sign-out (Remove or Keep), re-linking (#54) and Sign In Again, over the memory servers. */

const NOW = new Date('2026-12-15T12:00:00Z');
const SERVER = 'https://cloud.example';
const ALICE: NextcloudAccount = { server: SERVER, loginName: 'alice', appPassword: 'app-1' };
const BOB: NextcloudAccount = { server: SERVER, loginName: 'bob', appPassword: 'app-2' };
const KEY = `${SERVER}|alice`;

const WORK = listEntry('memory://cloud/work/', 'Work', { color: '#007AFF', order: 1 });
const HOME = listEntry('memory://cloud/home/', 'Home', { color: '#34C759', order: 2 });

/** Timers that never fire by themselves: a test drives every pass (`workspace.sync`). */
const idle: Timers = { set: () => () => undefined };

/**
 * The account's server: Work (milk, bread) and Home (paint) over CalDAV, and the board Plans
 * (To do: Draft) over Deck. The adapter is the Nextcloud adapter's code over the memory servers.
 */
function cloud() {
  const todos = new MemoryTodoStore(WORK.url);
  const lists = new MemoryListCollections([WORK, HOME], (url) => todos.addList(url), (url) => todos.removeList(url));
  todos.seed('milk', todoIcs({ UID: 'milk', DTSTAMP: '20261201T090000Z', SUMMARY: 'buy milk' }), WORK.url);
  todos.seed('bread', todoIcs({ UID: 'bread', DTSTAMP: '20261201T090000Z', SUMMARY: 'bread' }), WORK.url);
  todos.seed('paint', todoIcs({ UID: 'paint', DTSTAMP: '20261201T090000Z', SUMMARY: 'paint' }), HOME.url);
  const deck = new MemoryDeckServer();
  const board = deck.addBoard({ title: 'Plans', color: '0082c9' });
  const stack = deck.addStack(board, { title: 'To do', order: 0 });
  const draft = deck.addCard(stack, { title: 'Draft', description: 'first line' });
  const adapter = (): BackendAdapter => ({ ...createDemoAdapter({ lists, todos, deck }), id: 'nextcloud', label: 'Nextcloud' });
  const writes = () => todos.calls.filter((c) => /^(PUT|DELETE|MOVE|MKCALENDAR)/.test(c));
  return { todos, lists, deck, board, stack, draft, adapter, writes, url: (uid: string) => `${WORK.url}${uid}.ics` };
}

/** A stored account, in memory like SecureStore. */
function memoryStorage(stored: NextcloudAccount | null = null) {
  const storage: AccountStorage & { account: NextcloudAccount | null } = {
    account: stored,
    load: jest.fn(async () => storage.account),
    store: jest.fn(async (account: NextcloudAccount) => void (storage.account = account)),
    forget: jest.fn(async () => void (storage.account = null)),
  };
  return storage as typeof storage & { [K in keyof AccountStorage]: jest.Mock };
}

async function device(records = new MemorySyncStore()) {
  const workspace = new Workspace({ records, meta: new LocalMeta(new MemoryKeyValueStore()), now: () => NOW.toISOString(), timers: idle });
  await workspace.start();
  return workspace;
}

/** A connection over `workspace`; `login` answers `as` (alice by default), `makeAdapter` the server's adapter. */
function connect(workspace: Workspace, server: ReturnType<typeof cloud>, options: {
  storage?: ReturnType<typeof memoryStorage>; as?: () => NextcloudAccount; adapter?: (account: NextcloudAccount) => Promise<BackendAdapter>;
  /** The demo server as the app makes it: a fresh one starts with its conflicts (the other tests use a clean demo). */
  demo?: () => Promise<DemoServer>;
} = {}) {
  const storage = options.storage ?? memoryStorage();
  const login = jest.fn(async (_server: string, _lifetime?: AbortSignal) => (options.as ?? (() => ALICE))());
  const revoke = jest.fn(async (_account: NextcloudAccount) => undefined);
  const makeAdapter = jest.fn(options.adapter ?? (async () => server.adapter()));
  const log = jest.fn();
  const demo = jest.fn(options.demo ?? (() => createDemoServer({ now: () => NOW, records: workspace.store.records, timers: idle, conflicts: false })));
  const connection = new AccountConnection({ workspace, storage, login, revoke, makeAdapter, demo, log });
  return { connection, storage, login, revoke, makeAdapter, demo, log };
}

const tables = (workspace: Workspace) => workspace.store.getState().tables;
const listsNamed = (workspace: Workspace, name: string) => [...tables(workspace).lists].filter(([, row]) => row.data.name === name);
const listId = (workspace: Workspace, name: string) => {
  const [found, ...more] = listsNamed(workspace, name);
  if (!found || more.length) throw new Error(`Expected one list named ${name}`);
  return found[0];
};
const boardsTitled = (workspace: Workspace, title: string) => [...tables(workspace).boards].filter(([, row]) => row.data.title === title);
const rowWhere = <T>(rows: ReadonlyMap<string, Row<T>>, test: (data: T) => boolean) => [...rows].find(([, row]) => test(row.data));
const taskRow = (workspace: Workspace, title: string) => rowWhere(tables(workspace).tasks, (t) => t.task.title === title);
const cardRow = (workspace: Workspace, title: string) => rowWhere(tables(workspace).cards, (c) => c.title === title);
const synced = (workspace: Workspace, backend: string) => (['lists', 'tasks', 'boards', 'columns', 'cards', 'labels', 'comments'] as const)
  .flatMap((table) => [...tables(workspace)[table].values()].filter((row) => row.sync?.backend === backend));

let opened: Workspace[] = [];
afterEach(async () => {
  for (const workspace of opened) {
    await workspace.disconnect();
    workspace.dispose();
  }
  opened = [];
});
const open = async (records?: MemorySyncStore) => {
  const workspace = await device(records);
  opened.push(workspace);
  return workspace;
};

test('sign in connects and pulls the account\'s lists and boards; device items stay on the device', async () => {
  const server = cloud();
  const workspace = await open();
  const mine = workspace.createList({ name: 'Mine', color: '#FF9500' });
  const { connection, login, storage, makeAdapter } = connect(workspace, server);
  expect(connection.state).toEqual({ kind: 'none' });
  const listener = jest.fn();
  connection.subscribe(listener);

  await connection.signIn('cloud.example');
  await workspace.sync();

  expect(login).toHaveBeenCalledWith('cloud.example');
  expect(storage.store).toHaveBeenCalledWith(ALICE);
  expect(makeAdapter).toHaveBeenCalledWith(ALICE);
  expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: SERVER });
  expect(listener).toHaveBeenCalled();
  expect(workspace.backend).toMatchObject({ id: 'nextcloud', lists: true, boards: true });
  expect(tables(workspace).lists.get(listId(workspace, 'Work'))!.sync?.backend).toBe('nextcloud');
  expect(boardsTitled(workspace, 'Plans')).toHaveLength(1);
  expect(taskRow(workspace, 'buy milk')).toBeDefined();
  // The device list stays on the device: nothing of it went to the server.
  expect(tables(workspace).lists.get(mine)!.sync).toBeUndefined();
  expect(server.writes()).toEqual([]);
  // New lists and boards go to the account from now on.
  const created = workspace.createList({ name: 'New', color: '#007AFF' });
  expect(tables(workspace).lists.get(created)!.sync).toEqual({ backend: 'nextcloud' });
});

test('a stored account connects at launch after Home renders', async () => {
  const server = cloud();
  const workspace = await open();
  const { connection, makeAdapter } = connect(workspace, server, { storage: memoryStorage(ALICE) });
  // Nothing connects before `restore` (Root calls it once Home has rendered).
  expect(makeAdapter).not.toHaveBeenCalled();
  expect(workspace.backend).toBeUndefined();

  await connection.restore();
  await workspace.sync();
  expect(makeAdapter).toHaveBeenCalledWith(ALICE);
  expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: SERVER });
  expect(workspace.backend?.id).toBe('nextcloud');
  expect(listsNamed(workspace, 'Work')).toHaveLength(1);

  // With no stored account, a connected demo comes back (its record says so); with neither, nothing connects.
  const records = new MemorySyncStore();
  await records.batch([{ key: DEMO_CONNECTED, value: true }]);
  const again = await open(records);
  const demo = connect(again, cloud());
  await demo.connection.restore();
  expect(demo.connection.state).toEqual({ kind: 'demo' });
  expect(demo.connection.faults).toBeDefined();
  expect(again.backend?.id).toBe('demo');

  const empty = await open();
  const none = connect(empty, cloud());
  await none.connection.restore();
  expect(none.connection.state).toEqual({ kind: 'none' });
  expect(none.makeAdapter).not.toHaveBeenCalled();
  expect(none.demo).not.toHaveBeenCalled();
  expect(empty.backend).toBeUndefined();
});

test('sign out Remove deletes the account\'s rows; with unsent changes it warns first', async () => {
  const server = cloud();
  const workspace = await open();
  const mine = workspace.createList({ name: 'Mine', color: '#FF9500' });
  const { connection, revoke, storage } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  const plans = boardsTitled(workspace, 'Plans')[0][0];
  await workspace.meta.setListPrefs(work, { sort: 'due', showCompleted: true });
  expect(connection.pending()).toEqual({ lists: 2, boards: 1, unsent: 0 });

  // An edit not sent yet (no pass ran): what the warning counts.
  workspace.store.transact((tx) => void updateTask(tx, work, 'milk', { title: 'buy oat milk' }));
  workspace.store.transact((tx) => void updateCard(tx, cardRow(workspace, 'Draft')![0], { description: 'changed here' }));
  expect(connection.pending()).toEqual({ lists: 2, boards: 1, unsent: 2 });

  await connection.signOut('remove');
  expect(synced(workspace, 'nextcloud')).toEqual([]);
  expect(listsNamed(workspace, 'Work')).toEqual([]);
  expect(taskRow(workspace, 'buy oat milk')).toBeUndefined();
  expect(tables(workspace).boards.has(plans)).toBe(false);
  expect(tables(workspace).cards.size).toBe(0);
  expect(await workspace.meta.getListPrefs(work)).toBeNull();
  // The device's own list stays.
  expect(tables(workspace).lists.get(mine)!.data.name).toBe('Mine');
  // The app password is revoked, the account forgotten, nothing is connected.
  expect(revoke).toHaveBeenCalledWith(ALICE);
  expect(storage.forget).toHaveBeenCalled();
  expect(connection.state).toEqual({ kind: 'none' });
  expect(workspace.backend).toBeUndefined();
  expect(connection.pending()).toEqual({ lists: 0, boards: 0, unsent: 0 });
  // Nothing of it reached the server.
  expect(server.writes()).toEqual([]);
});

test('signing out ends though the server never answers the revocation', async () => {
  const { connection, revoke, storage, log } = connect(await open(), cloud());
  await connection.signIn('cloud.example');
  revoke.mockImplementation(async (account) => void (await revokeAppPassword(account, 'Basic x')));
  const fetched = jest.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}));
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  try {
    let isOver = false;
    void connection.signOut('remove').then(() => { isOver = true; });
    await jest.advanceTimersByTimeAsync(SILENCE_LIMIT_MS);
    expect(isOver).toBe(true);
  } finally {
    jest.useRealTimers();
    fetched.mockRestore();
  }
  expect(revoke).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/^account: revoking failed: /));
  expect(storage.account).toBeNull();
  expect(connection.state).toEqual({ kind: 'none' });
});

test('ending the app while Sign Out waits for a silent server leaves nobody signed in', async () => {
  const records = new MemorySyncStore();
  const workspace = await device(records);
  opened.push(workspace);
  const { connection, revoke, storage } = connect(workspace, cloud());
  await connection.signIn('cloud.example');
  let answer: () => void = () => {};
  const revoking = new Promise<void>((started) => {
    revoke.mockImplementation(() => new Promise((resolve) => { answer = () => resolve(undefined); started(); }));
  });
  const leaving = connection.signOut('remove');
  await revoking;
  // The app password goes with the account as it was in memory.
  expect(revoke).toHaveBeenCalledWith(ALICE);
  expect(storage.account).toBeNull();

  // The next start, over what is stored now.
  const next = await device(records);
  opened.push(next);
  const restarted = connect(next, cloud(), { storage });
  await restarted.connection.restore();
  expect(restarted.connection.state).toEqual({ kind: 'none' });
  answer();
  await leaving;
});

test('an account signed in while the last one is being revoked is neither forgotten nor revoked', async () => {
  let as = ALICE;
  const { connection, revoke, storage } = connect(await open(), cloud(), { as: () => as });
  await connection.signIn('cloud.example');
  let answer: () => void = () => {};
  const revoking = new Promise<void>((started) => {
    revoke.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(undefined); started(); }));
  });
  const leaving = connection.signOut('keep');
  await revoking;
  as = BOB;
  const entering = connection.signIn('cloud.example');
  answer();
  await Promise.all([leaving, entering]);
  expect(storage.account).toEqual(BOB);
  expect(revoke.mock.calls).toEqual([[ALICE]]);
  expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'bob', server: SERVER });
});

test('Sign Out fails if the account can\'t be forgotten, and can be tried again', async () => {
  const { connection, revoke, storage } = connect(await open(), cloud());
  await connection.signIn('cloud.example');
  storage.forget.mockRejectedValueOnce(new Error('Keychain unavailable'));
  await expect(connection.signOut('keep')).rejects.toThrow('Keychain unavailable');
  expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: SERVER });
  await connection.signOut('keep');
  expect(storage.account).toBeNull();
  expect(revoke).toHaveBeenLastCalledWith(ALICE);
  expect(connection.state).toEqual({ kind: 'none' });
});

test('sign out Keep turns the account\'s rows into device items with formerRemote', async () => {
  const server = cloud();
  const workspace = await open();
  const { connection, revoke, storage } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  const listSync = tables(workspace).lists.get(work)!.sync!;
  const milk = taskRow(workspace, 'buy milk')!;
  // Unsent: an edit stays as local data, a delete is done.
  workspace.store.transact((tx) => void updateTask(tx, work, 'milk', { title: 'buy oat milk' }));
  workspace.store.transact((tx) => void deleteTasks(tx, work, ['bread'], 'user'));

  await connection.signOut('keep');
  expect(synced(workspace, 'nextcloud')).toEqual([]);
  const list = tables(workspace).lists.get(work)!;
  expect(list.sync).toBeUndefined();
  expect(list.formerRemote).toEqual({ backend: 'nextcloud', account: KEY, remote: listSync.remote, base: listSync.base });
  const kept = tables(workspace).tasks.get(milk[0])!;
  expect(kept.data.task.title).toBe('buy oat milk');
  expect(kept.sync).toBeUndefined();
  expect(kept.formerRemote).toEqual({ backend: 'nextcloud', account: KEY, remote: milk[1].sync!.remote, base: milk[1].sync!.base });
  expect(taskRow(workspace, 'bread')).toBeUndefined();
  expect([...tables(workspace).tasks.values()].some((row) => row.data.task.uid === 'bread')).toBe(false);
  const card = cardRow(workspace, 'Draft')![1];
  expect(card.sync).toBeUndefined();
  expect(card.formerRemote).toMatchObject({ backend: 'nextcloud', account: KEY, remote: { id: server.draft } });
  expect(boardsTitled(workspace, 'Plans')[0][1].formerRemote).toMatchObject({ account: KEY, remote: { id: server.board } });
  expect(revoke).toHaveBeenCalledWith(ALICE);
  expect(storage.forget).toHaveBeenCalled();
  expect(connection.state).toEqual({ kind: 'none' });

  // The kept rows are device rows: editable, and a pass while signed out does nothing.
  workspace.store.transact((tx) => void updateList(tx, work, { name: 'Work things' }));
  await workspace.sync({ full: true });
  expect(server.writes()).toEqual([]);
  // Kept after a restart too.
  await workspace.persisted();
  const again = await open(workspace.store.records as MemorySyncStore);
  expect(tables(again).lists.get(work)!.formerRemote).toMatchObject({ account: KEY });
});

test('sign out Keep, edit, sign back in: re-linked, edits merged, no duplicates', async () => {
  const server = cloud();
  const workspace = await open();
  const { connection } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  const home = listId(workspace, 'Home');
  const [plans] = boardsTitled(workspace, 'Plans')[0];
  const [milk] = taskRow(workspace, 'buy milk')!;
  const [draft] = cardRow(workspace, 'Draft')!;
  await connection.signOut('keep');

  // Edited here while signed out…
  workspace.store.transact((tx) => {
    updateTask(tx, work, 'milk', { title: 'buy oat milk' });
    updateList(tx, home, { name: 'House' });
    updateCard(tx, draft, { description: 'first line\nsecond line' });
  });
  workspace.store.transact((tx) => {
    const id = tx.newId();
    tx.put('tasks', id, { id, listId: work, task: { uid: 'eggs', title: 'eggs', completed: false, tags: [], sortOrder: 9 * 1024 } });
  });
  // …and in the cloud.
  server.todos.tamper(server.url('milk'), (ics) => ics.replace('SUMMARY:buy milk', 'SUMMARY:buy milk\r\nDESCRIPTION:two litres'));
  server.deck.tamper(server.draft, { title: 'Draft plan' });

  await connection.signIn('cloud.example');
  await workspace.sync();
  await workspace.sync();

  // Re-linked: the same rows, no second copy of anything.
  expect(listsNamed(workspace, 'Work').map(([id]) => id)).toEqual([work]);
  expect(listsNamed(workspace, 'House').map(([id]) => id)).toEqual([home]);
  expect(listsNamed(workspace, 'Home')).toEqual([]);
  expect(boardsTitled(workspace, 'Draft plan')).toEqual([]);
  expect(boardsTitled(workspace, 'Plans').map(([id]) => id)).toEqual([plans]);
  expect([...tables(workspace).tasks.values()].filter((row) => row.data.task.uid === 'milk')).toHaveLength(1);
  expect([...tables(workspace).cards.values()]).toHaveLength(1);
  expect(tables(workspace).lists.get(work)!.formerRemote).toBeUndefined();
  // Edits merged three ways against the remembered bases, and sent.
  const merged = tables(workspace).tasks.get(milk)!;
  expect(merged.data.task).toMatchObject({ title: 'buy oat milk', notes: 'two litres' });
  expect(merged.sync).toMatchObject({ backend: 'nextcloud' });
  expect(merged.formerRemote).toBeUndefined();
  expect(server.todos.objects.get(server.url('milk'))!.ics).toMatch(/SUMMARY:buy oat milk/);
  expect(server.todos.objects.get(server.url('milk'))!.ics).toMatch(/DESCRIPTION:two litres/);
  expect([...server.todos.objects.values()].filter((o) => /SUMMARY:eggs/.test(o.ics))).toHaveLength(1);
  expect((await server.lists.listTaskLists()).map((l) => l.displayName).sort()).toEqual(['House', 'Work']);
  expect(tables(workspace).cards.get(draft)!.data).toMatchObject({ title: 'Draft plan', description: 'first line\nsecond line' });
  expect(server.deck.card(server.draft)).toMatchObject({ title: 'Draft plan', description: 'first line\nsecond line' });
  expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
});

test('a kept list deleted on the server meanwhile stays on the device', async () => {
  const server = cloud();
  const workspace = await open();
  const { connection } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  const home = listId(workspace, 'Home');
  await connection.signOut('keep');
  server.lists.remove(WORK.url);

  await connection.signIn('cloud.example');
  await workspace.sync();
  await workspace.sync();
  // Work is a device list still, with its reminders; Home re-linked.
  expect(listsNamed(workspace, 'Work').map(([id]) => id)).toEqual([work]);
  expect(tables(workspace).lists.get(work)!.sync).toBeUndefined();
  expect(taskRow(workspace, 'buy milk')![1].sync).toBeUndefined();
  expect(tables(workspace).lists.get(home)!.sync?.backend).toBe('nextcloud');
  expect((await server.lists.listTaskLists()).map((l) => l.displayName)).toEqual(['Home']);
  expect(server.writes()).toEqual([]);
});

test('signing in to a different account never re-links', async () => {
  const server = cloud();
  const workspace = await open();
  let as = ALICE;
  const { connection } = connect(workspace, server, { as: () => as });
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  await connection.signOut('keep');

  as = BOB;
  await connection.signIn('cloud.example');
  await workspace.sync();
  expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'bob', server: SERVER });
  // Bob's Work is a list of its own; the kept one stays a device list that remembers alice.
  const both = listsNamed(workspace, 'Work');
  expect(both).toHaveLength(2);
  expect(tables(workspace).lists.get(work)!.sync).toBeUndefined();
  expect(tables(workspace).lists.get(work)!.formerRemote).toMatchObject({ account: KEY });
  expect(both.find(([id]) => id !== work)![1].sync?.backend).toBe('nextcloud');
  expect(server.writes()).toEqual([]);
});

test('Nextcloud without Deck connects without a boards part; new boards stay on the device', async () => {
  const server = cloud();
  const workspace = await open();
  const noDeck = async () => {
    const adapter = server.adapter();
    return withDeckProbed({ ...adapter, boards: { ...adapter.boards!, listContainers: async () => { throw new HttpError('Not Found (HTTP 404)', 404); } } });
  };
  const { connection } = connect(workspace, server, { adapter: noDeck });
  await connection.signIn('cloud.example');
  await workspace.sync();
  expect(workspace.backend).toMatchObject({ id: 'nextcloud', lists: true, boards: false });
  expect(listsNamed(workspace, 'Work')).toHaveLength(1);
  expect(boardsTitled(workspace, 'Plans')).toEqual([]);
  const created = workspace.createBoard({ title: 'Mine', color: '#007AFF' });
  expect(tables(workspace).boards.get(created)!.sync).toBeUndefined();

  // Any other failure of the probe keeps the boards part (the passes handle it).
  const offline = server.adapter();
  const probed = await withDeckProbed({ ...offline, boards: { ...offline.boards!, listContainers: async () => { throw new OfflineError(); } } });
  expect(probed.boards).toBeDefined();
  expect((await withDeckProbed(server.adapter())).boards).toBeDefined();
});

test('an expired sign-in pauses sync and Sign In Again resumes it', async () => {
  const server = cloud();
  const workspace = await open();
  let as = ALICE;
  const adapters: BackendAdapter[] = [];
  const { connection, storage, makeAdapter } = connect(workspace, server, {
    as: () => as,
    adapter: async () => {
      const adapter = server.adapter();
      adapters.push(adapter);
      return adapter;
    },
  });
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  const listing = jest.spyOn(adapters[0].lists!, 'listContainers').mockRejectedValueOnce(new AuthError());
  await workspace.sync();
  expect(workspace.status.auth).toBe(true);

  // Editing is never blocked; passes wait quietly (no request) until Sign In Again.
  listing.mockClear();
  workspace.store.transact((tx) => void updateTask(tx, work, 'milk', { title: 'buy oat milk' }));
  expect(taskRow(workspace, 'buy oat milk')).toBeDefined();
  await workspace.sync({ full: true });
  workspace.foreground();
  await workspace.sync();
  expect(listing).not.toHaveBeenCalled();
  expect(server.writes()).toEqual([]);

  as = { ...ALICE, appPassword: 'app-3' };
  await connection.renew();
  await workspace.sync();
  expect(storage.store).toHaveBeenLastCalledWith(as);
  expect(makeAdapter).toHaveBeenLastCalledWith(as);
  expect(workspace.status.auth).toBe(false);
  expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: SERVER });
  expect(server.todos.objects.get(server.url('milk'))!.ics).toMatch(/SUMMARY:buy oat milk/);
});

test('Sign In Again as another account is refused', async () => {
  const server = cloud();
  const workspace = await open();
  let as = ALICE;
  const { connection, storage, revoke, makeAdapter } = connect(workspace, server, { as: () => as });
  await connection.signIn('cloud.example');
  await workspace.sync();
  storage.store.mockClear();

  as = BOB;
  await expect(connection.renew()).rejects.toThrow('Sign in as alice to keep syncing, or sign out first.');
  // Bob's new app password is let go; alice stays signed in and connected.
  expect(revoke).toHaveBeenCalledWith(BOB);
  expect(storage.store).not.toHaveBeenCalled();
  expect(storage.account).toEqual(ALICE);
  expect(makeAdapter).toHaveBeenCalledTimes(1);
  expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: SERVER });
  expect(workspace.backend?.id).toBe('nextcloud');
});

test('disconnecting the demo asks Remove or Keep', async () => {
  const workspace = await open();
  const { connection } = connect(workspace, cloud());
  await connection.useDemo();
  await workspace.sync();
  expect(connection.state).toEqual({ kind: 'demo' });
  expect(connection.faults).toBeDefined();
  expect(await workspace.store.records.get(DEMO_CONNECTED)).toBe(true);
  const demoLists = [...tables(workspace).lists].filter(([, row]) => row.sync?.backend === 'demo').map(([id]) => id);
  expect(demoLists.length).toBeGreaterThan(0);
  expect(connection.pending()).toMatchObject({ lists: demoLists.length, unsent: 0 });
  workspace.store.transact((tx) => void updateList(tx, demoLists[0], { name: 'Renamed here' }));
  expect(connection.pending().unsent).toBe(1);

  // Keep: the demo's lists stay as device lists that remember the demo; its records go.
  await connection.signOut('keep');
  expect(connection.state).toEqual({ kind: 'none' });
  expect(connection.faults).toBeUndefined();
  expect(workspace.backend).toBeUndefined();
  expect(tables(workspace).lists.get(demoLists[0])!.data.name).toBe('Renamed here');
  expect(tables(workspace).lists.get(demoLists[0])!.formerRemote).toMatchObject({ backend: 'demo', account: expect.stringMatching(/^demo:./) });
  for (const key of [DEMO_CONNECTED, ...Object.values(DEMO_RECORDS)]) expect(await workspace.store.records.get(key)).toBeUndefined();

  // Using it again is a fresh demo server: the kept lists stay device lists, its sample lists come in
  // beside them; Remove then takes only the new demo's lists off the device.
  await connection.useDemo();
  await workspace.sync();
  expect(listsNamed(workspace, 'Renamed here').map(([id]) => id)).toEqual([demoLists[0]]);
  expect(tables(workspace).lists.get(demoLists[0])!.sync).toBeUndefined();
  expect([...tables(workspace).lists].filter(([, row]) => row.sync?.backend === 'demo')).toHaveLength(demoLists.length);
  await connection.signOut('remove');
  expect(synced(workspace, 'demo')).toEqual([]);
  expect([...tables(workspace).lists.keys()].sort()).toEqual([...demoLists].sort());
  expect(await workspace.store.records.get(DEMO_CONNECTED)).toBeUndefined();
});

test('after Disconnect Keep, Use Demo Server again does not re-link: the kept rename stays on the device beside the fresh sample list', async () => {
  const workspace = await open();
  const { connection } = connect(workspace, cloud());
  await connection.useDemo();
  await workspace.sync();
  const [first] = [...tables(workspace).lists].filter(([, row]) => row.sync?.backend === 'demo');
  const [id, { data: { name: sample } }] = first;
  // Renamed online: the rename is sent and becomes the base.
  workspace.store.transact((tx) => void updateList(tx, id, { name: 'Renamed here' }));
  await workspace.sync();
  expect(tables(workspace).lists.get(id)!.sync).toMatchObject({ base: { name: 'Renamed here' } });

  await connection.signOut('keep');
  // A fresh demo server (its records were cleared) is a new server: nothing re-links to it.
  await connection.useDemo();
  await workspace.sync();
  const kept = tables(workspace).lists.get(id)!;
  expect(kept.data.name).toBe('Renamed here');
  expect(kept.sync).toBeUndefined();
  expect(listsNamed(workspace, sample).map(([, row]) => row.sync?.backend)).toEqual(['demo']);
});

test('a kept reminder moved to a device list leaves its old list on re-link: no second copy', async () => {
  const server = cloud();
  const workspace = await open();
  const { connection } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  await connection.signOut('keep');
  // While signed out, bread moves to a list of the device's own.
  const mine = workspace.createList({ name: 'Mine', color: '#FF9500' });
  workspace.moveTask(work, 'bread', mine);

  await connection.signIn('cloud.example');
  await workspace.sync();
  await workspace.sync();
  const breads = [...tables(workspace).tasks.values()].filter((row) => row.data.task.uid === 'bread');
  expect(breads).toHaveLength(1);
  expect(breads[0].data.listId).toBe(mine);
  expect(breads[0].sync).toBeUndefined();
  expect(breads[0].formerRemote).toBeUndefined();
  // Its server copy went from Work, as a move to the device does.
  expect(server.todos.objects.has(server.url('bread'))).toBe(false);
  expect(server.todos.objects.has(server.url('milk'))).toBe(true);
});

test('signing out drops the account\'s conflicts', async () => {
  const server = cloud();
  const workspace = await open();
  const { connection } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  // A link set on both sides: one clashing field, asked about.
  server.todos.tamper(server.url('milk'), (ics) => ics.replace('SUMMARY:buy milk', 'SUMMARY:buy milk\r\nURL:https://soy.test'));
  workspace.store.transact((tx) => void updateTask(tx, work, 'milk', { url: 'https://oat.test' }));
  await workspace.sync();
  expect(workspace.conflicts.getSnapshot().conflicts).toHaveLength(1);

  await connection.signOut('keep');
  expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
  const milk = taskRow(workspace, 'buy milk')![1];
  expect(milk.data.task.url).toBe('https://oat.test');
  expect(milk.sync).toBeUndefined();
});

test('a board read-only at sign-out, edited while signed out: sign back in keeps the edited copy on the device and pulls the server\'s board', async () => {
  const server = cloud();
  server.deck.setRights(server.board, { canEdit: false, canManage: false });
  const workspace = await open();
  const { connection } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const [plans] = boardsTitled(workspace, 'Plans')[0];
  const [draft] = cardRow(workspace, 'Draft')!;
  await connection.signOut('keep');
  // Keep made it editable here: the edit is the user's work.
  workspace.store.transact((tx) => void updateCard(tx, draft, { description: 'my notes' }));

  await connection.signIn('cloud.example');
  await workspace.sync();
  await workspace.sync();
  // Not re-linked: the edited copy stays a device board, the server's board comes in beside it.
  const both = boardsTitled(workspace, 'Plans');
  expect(both).toHaveLength(2);
  const kept = tables(workspace).boards.get(plans)!;
  expect(kept.sync).toBeUndefined();
  expect(kept.formerRemote).toBeUndefined();
  expect(tables(workspace).cards.get(draft)!).toMatchObject({ data: { description: 'my notes' } });
  expect(tables(workspace).cards.get(draft)!.sync).toBeUndefined();
  const [, pulled] = both.find(([id]) => id !== plans)!;
  expect(pulled.sync?.backend).toBe('nextcloud');
  expect(pulled.data).toMatchObject({ canEdit: false, canManage: false });
  expect([...tables(workspace).cards.values()].map((row) => row.data.description).sort()).toEqual(['first line', 'my notes']);
  expect(server.deck.card(server.draft)).toMatchObject({ description: 'first line' });
  expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
});

test('a read-only board or list with no local changes re-links as before', async () => {
  const server = cloud();
  server.deck.setRights(server.board, { canEdit: false, canManage: false });
  server.lists.setReadOnly(HOME.url, true);
  const workspace = await open();
  const { connection } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const [plans] = boardsTitled(workspace, 'Plans')[0];
  const home = listId(workspace, 'Home');
  await connection.signOut('keep');

  await connection.signIn('cloud.example');
  await workspace.sync();
  expect(boardsTitled(workspace, 'Plans').map(([id]) => id)).toEqual([plans]);
  expect(tables(workspace).boards.get(plans)!.sync?.backend).toBe('nextcloud');
  expect(tables(workspace).boards.get(plans)!.data).toMatchObject({ canEdit: false, canManage: false });
  expect(listsNamed(workspace, 'Home').map(([id]) => id)).toEqual([home]);
  expect(tables(workspace).lists.get(home)!.data.readOnly).toBe(true);
});

test('a list read-only at sign-out, edited while signed out: sign back in keeps the edited copy on the device and pulls the server\'s list', async () => {
  const server = cloud();
  server.lists.setReadOnly(HOME.url, true);
  const workspace = await open();
  const { connection } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const home = listId(workspace, 'Home');
  await connection.signOut('keep');
  workspace.store.transact((tx) => void updateTask(tx, home, 'paint', { title: 'paint the fence' }));

  await connection.signIn('cloud.example');
  await workspace.sync();
  await workspace.sync();
  const both = listsNamed(workspace, 'Home');
  expect(both).toHaveLength(2);
  expect(tables(workspace).lists.get(home)!.sync).toBeUndefined();
  expect(tables(workspace).lists.get(home)!.formerRemote).toBeUndefined();
  expect(taskRow(workspace, 'paint the fence')![1]).toMatchObject({ data: { listId: home } });
  expect(taskRow(workspace, 'paint the fence')![1].sync).toBeUndefined();
  const [pulled] = both.find(([id]) => id !== home)!;
  expect(taskRow(workspace, 'paint')![1].data.listId).toBe(pulled);
  expect(server.writes()).toEqual([]);
  expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
});

test('a card create sent but unconfirmed before Keep is adopted, not duplicated, after re-link', async () => {
  const server = cloud();
  const workspace = await open();
  const { connection } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const [todo] = rowWhere(tables(workspace).columns, (c) => c.title === 'To do')!;
  // Its POST landed but the answer was lost: the row has its stamp, the server the card.
  server.deck.addCard(server.stack, { title: 'Fresh' });
  workspace.store.transact((tx) => {
    const id = createCard(tx, todo, 'Fresh', {}, NOW.toISOString());
    tx.setSync('cards', id, { backend: 'nextcloud', sent: { at: NOW.toISOString(), known: [String(server.draft)], title: 'Fresh', column: server.stack } } as CardSync);
  });
  const [fresh] = cardRow(workspace, 'Fresh')!;
  await connection.signOut('keep');
  expect(tables(workspace).cards.get(fresh)!.formerRemote).toMatchObject({ sent: { title: 'Fresh' } });

  await connection.signIn('cloud.example');
  const from = server.deck.calls.length;
  await workspace.sync();
  await workspace.sync();
  expect(server.deck.calls.slice(from).filter((call) => call.startsWith('POST'))).toEqual([]);
  expect(server.deck.snapshot().cards.filter((c) => c.title === 'Fresh' && !c.deletedAt)).toHaveLength(1);
  expect([...tables(workspace).cards.values()].filter((row) => row.data.title === 'Fresh')).toHaveLength(1);
  expect((tables(workspace).cards.get(fresh)!.sync as CardSync).remote?.id).toEqual(expect.any(Number));
});

test('a reminder create sent but unconfirmed, moved to a device list while signed out: its server copy goes on re-link', async () => {
  const server = cloud();
  const workspace = await open();
  const { connection } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  // Its PUT landed but the answer was lost: the row has its claimed address and payload.
  server.todos.seed('fresh', todoIcs({ UID: 'fresh', DTSTAMP: '20261201T090000Z', SUMMARY: 'fresh' }), WORK.url);
  workspace.store.transact((tx) => {
    const id = tx.newId();
    const task = { uid: 'fresh', title: 'fresh', completed: false, tags: [], sortOrder: 9 * 1024 };
    const sync: TaskSync = { backend: 'nextcloud', remote: { list: WORK.url, href: server.url('fresh') }, uncertain: [task] };
    tx.putRow('tasks', id, { data: { id, listId: work, task }, sync });
  });
  await connection.signOut('keep');
  const mine = workspace.createList({ name: 'Mine', color: '#FF9500' });
  workspace.moveTask(work, 'fresh', mine);

  await connection.signIn('cloud.example');
  await workspace.sync();
  await workspace.sync();
  const fresh = [...tables(workspace).tasks.values()].filter((row) => row.data.task.uid === 'fresh');
  expect(fresh).toHaveLength(1);
  expect(fresh[0].data.listId).toBe(mine);
  expect(server.todos.objects.has(server.url('fresh'))).toBe(false);
});

test('the same server spelled differently re-links; the login name is kept as it is', async () => {
  expect(accountKey({ server: 'HTTPS://Cloud.Example/', loginName: 'Alice' })).toBe('https://cloud.example|Alice');
  expect(accountKey({ server: 'https://cloud.example/Nextcloud/', loginName: 'alice' })).toBe('https://cloud.example/Nextcloud|alice');
  expect(accountKey({ server: 'https://cloud.example', loginName: 'Alice' })).not.toBe(accountKey(ALICE));
  const server = cloud();
  const workspace = await open();
  let as = ALICE;
  const { connection } = connect(workspace, server, { as: () => as });
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  await connection.signOut('keep');

  as = { ...ALICE, server: 'https://Cloud.Example/' };
  await connection.signIn('Cloud.Example');
  await workspace.sync();
  expect(listsNamed(workspace, 'Work').map(([id]) => id)).toEqual([work]);
  expect(tables(workspace).lists.get(work)!.sync?.backend).toBe('nextcloud');
});

/**
 * The account's adapter whose list and board deletes land on the server but lose their answer
 * (an offline outcome) while `lose` says so.
 */
function losingDeletes(server: ReturnType<typeof cloud>, lose: { lists: boolean; boards: boolean }) {
  return async (): Promise<BackendAdapter> => {
    const adapter = server.adapter();
    const lists = adapter.lists!;
    const boards = adapter.boards!;
    const removeList = lists.removeList.bind(lists);
    const removeBoard = boards.removeBoard.bind(boards);
    lists.removeList = async (ref) => {
      const result = await removeList(ref);
      return lose.lists ? { ok: false, outcome: 'offline' } : result;
    };
    boards.removeBoard = async (ref) => {
      const result = await removeBoard(ref);
      return lose.boards ? { ok: false, outcome: 'offline' } : result;
    };
    return adapter;
  };
}

test('sign out Remove keeps a list and a board on their way to This iPhone as device items, also after a lost delete', async () => {
  const server = cloud();
  const workspace = await open();
  const lose = { lists: true, boards: false };
  const { connection } = connect(workspace, server, { adapter: losingDeletes(server, lose) });
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  const home = listId(workspace, 'Home');
  const [plans] = boardsTitled(workspace, 'Plans')[0];
  // Work's delete lands but its answer is lost; Plans' move waits (the pass ended offline first).
  workspace.setLocation('list', work, null);
  workspace.setLocation('board', plans, null);
  workspace.store.transact((tx) => void updateTask(tx, work, 'milk', { title: 'buy oat milk' }));
  await workspace.sync();
  expect((await server.lists.listTaskLists()).map((l) => l.displayName)).toEqual(['Home']);
  expect(server.deck.board(server.board)?.deletedAt).toBeFalsy();
  // Neither counts: they already show On This iPhone and stay either way.
  expect(connection.pending()).toEqual({ lists: 1, boards: 0, unsent: 0 });

  await connection.signOut('remove');
  expect(synced(workspace, 'nextcloud')).toEqual([]);
  expect(tables(workspace).lists.has(home)).toBe(false);
  const list = tables(workspace).lists.get(work)!;
  expect(list.sync).toBeUndefined();
  expect(list.formerRemote).toBeUndefined();
  expect(taskRow(workspace, 'buy oat milk')![1]).toMatchObject({ data: { listId: work } });
  expect(taskRow(workspace, 'buy oat milk')![1].sync).toBeUndefined();
  expect(taskRow(workspace, 'bread')![1].formerRemote).toBeUndefined();
  const board = tables(workspace).boards.get(plans)!;
  expect(board.sync).toBeUndefined();
  expect(board.formerRemote).toBeUndefined();
  expect(board.data).toMatchObject({ archived: false, canEdit: true, canManage: true });
  expect(cardRow(workspace, 'Draft')![1].sync).toBeUndefined();
});

test('sign out Keep with a list and a board on their way to This iPhone: signing back in resumes the moves and deletes them on the server', async () => {
  const server = cloud();
  const workspace = await open();
  const { connection } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  const home = listId(workspace, 'Home');
  const [plans] = boardsTitled(workspace, 'Plans')[0];
  workspace.setLocation('list', work, null);
  workspace.setLocation('board', plans, null);
  expect(connection.pending()).toEqual({ lists: 1, boards: 0, unsent: 0 });

  await connection.signOut('keep');
  expect(tables(workspace).lists.get(work)!.formerRemote).toMatchObject({ account: KEY, relocating: { from: 'nextcloud', to: null } });
  expect(tables(workspace).boards.get(plans)!.formerRemote).toMatchObject({ account: KEY, relocating: { from: 'nextcloud', to: null } });

  await connection.signIn('cloud.example');
  await workspace.sync();
  await workspace.sync();
  await workspace.sync();
  // The moves went on: deleted on the server, device items here, no second copy.
  expect((await server.lists.listTaskLists()).map((l) => l.displayName)).toEqual(['Home']);
  expect(server.deck.board(server.board)?.deletedAt).toBeTruthy();
  expect(listsNamed(workspace, 'Work').map(([id]) => id)).toEqual([work]);
  expect(tables(workspace).lists.get(work)!.sync).toBeUndefined();
  expect(tables(workspace).lists.get(work)!.formerRemote).toBeUndefined();
  expect(taskRow(workspace, 'buy milk')![1].sync).toBeUndefined();
  expect(boardsTitled(workspace, 'Plans').map(([id]) => id)).toEqual([plans]);
  expect(tables(workspace).boards.get(plans)!.sync).toBeUndefined();
  expect(cardRow(workspace, 'Draft')![1].data.boardId).toBe(plans);
  expect(tables(workspace).lists.get(home)!.sync?.backend).toBe('nextcloud');
  expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
});

test('#55 open at sign-out: Keep asks it again after signing back in; Remove keeps the list on the device and the server copy', async () => {
  for (const choice of ['keep', 'remove'] as const) {
    const server = cloud();
    const workspace = await open();
    const adapters: BackendAdapter[] = [];
    const { connection } = connect(workspace, server, {
      adapter: async () => {
        const adapter = server.adapter();
        adapters.push(adapter);
        return adapter;
      },
    });
    await connection.signIn('cloud.example');
    await workspace.sync();
    const work = listId(workspace, 'Work');
    workspace.setLocation('list', work, null);
    // The cloud changes Work between the pass's pull and the check before the delete.
    const listContainers = adapters[0].lists!.listContainers.bind(adapters[0].lists!);
    let listings = 0;
    adapters[0].lists!.listContainers = async () => {
      if (++listings === 2) server.todos.tamper(server.url('milk'), (ics) => ics.replace('SUMMARY:buy milk', 'SUMMARY:buy soy milk'));
      return listContainers();
    };
    await workspace.sync();
    expect(workspace.conflicts.getSnapshot().conflicts.map((c) => c.kind)).toEqual(['containerDeleteChanged']);

    await connection.signOut(choice);
    expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
    expect(listsNamed(workspace, 'Work').map(([id]) => id)).toEqual([work]);
    expect(tables(workspace).lists.get(work)!.sync).toBeUndefined();
    expect(taskRow(workspace, 'buy milk')![1].data.listId).toBe(work);
    if (choice === 'remove') {
      expect(tables(workspace).lists.get(work)!.formerRemote).toBeUndefined();
      expect((await server.lists.listTaskLists()).map((l) => l.displayName).sort()).toEqual(['Home', 'Work']);
      continue;
    }
    await connection.signIn('cloud.example');
    await workspace.sync();
    await workspace.sync();
    expect(workspace.conflicts.getSnapshot().conflicts.map((c) => [c.kind, c.object.key])).toEqual([['containerDeleteChanged', work]]);
    expect(tables(workspace).lists.get(work)!.sync?.relocating).toBeDefined();
    expect(taskRow(workspace, 'buy soy milk')![1].data.listId).toBe(work);
    expect(listsNamed(workspace, 'Work')).toHaveLength(1);
    expect((await server.lists.listTaskLists()).map((l) => l.displayName).sort()).toEqual(['Home', 'Work']);
  }
});

test('sign out Remove after a lost delete then moved back keeps the list on the device', async () => {
  const server = cloud();
  const workspace = await open();
  const lose = { lists: true, boards: true };
  const { connection } = connect(workspace, server, { adapter: losingDeletes(server, lose) });
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  workspace.setLocation('list', work, null);
  await workspace.sync();
  expect((await server.lists.listTaskLists()).map((l) => l.displayName)).toEqual(['Home']);
  // Moved back to the account before the next pass: the server may not have it any more.
  workspace.setLocation('list', work, 'nextcloud');
  expect(connection.pending()).toEqual({ lists: 1, boards: 1, unsent: 0 });

  await connection.signOut('remove');
  expect(listsNamed(workspace, 'Work').map(([id]) => id)).toEqual([work]);
  expect(tables(workspace).lists.get(work)!.sync).toBeUndefined();
  expect(taskRow(workspace, 'buy milk')![1].data.listId).toBe(work);
});

test('sign out Keep, reorder a read-only list, sign back in: re-linked, no second copy, no conflict', async () => {
  const server = cloud();
  server.lists.setReadOnly(HOME.url, true);
  const workspace = await open();
  const { connection } = connect(workspace, server);
  await connection.signIn('cloud.example');
  await workspace.sync();
  const work = listId(workspace, 'Work');
  const home = listId(workspace, 'Home');
  await connection.signOut('keep');
  // Home's read-only flag went with Keep, so it can be dragged: one reorder while signed out.
  workspace.store.transact((tx) => reorderLists(tx, [home, work]));
  expect(tables(workspace).lists.get(home)!.data.order).toBe(0);

  await connection.signIn('cloud.example');
  await workspace.sync();
  await workspace.sync();
  expect(listsNamed(workspace, 'Home').map(([id]) => id)).toEqual([home]);
  expect(tables(workspace).lists.get(home)!.sync?.backend).toBe('nextcloud');
  expect(tables(workspace).lists.get(home)!.data.readOnly).toBe(true);
  expect(listsNamed(workspace, 'Work').map(([id]) => id)).toEqual([work]);
  expect(server.writes()).toEqual([]);
  expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
});

test('Sign In Again whose adapter fails changes nothing: still signed in, Sign In Again still offered', async () => {
  const server = cloud();
  const workspace = await open();
  let as = ALICE;
  let fail = false;
  const adapters: BackendAdapter[] = [];
  const { connection, storage, revoke } = connect(workspace, server, {
    as: () => as,
    adapter: async () => {
      if (fail) throw new OfflineError();
      const adapter = server.adapter();
      adapters.push(adapter);
      return adapter;
    },
  });
  await connection.signIn('cloud.example');
  await workspace.sync();
  jest.spyOn(adapters[0].lists!, 'listContainers').mockRejectedValueOnce(new AuthError());
  await workspace.sync();
  expect(workspace.status.auth).toBe(true);

  as = { ...ALICE, appPassword: 'app-3' };
  fail = true;
  await expect(connection.renew()).rejects.toThrow();
  expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: SERVER });
  expect(workspace.backend?.id).toBe('nextcloud');
  expect(workspace.status.auth).toBe(true);
  expect(storage.account).toEqual(ALICE);
  // The unused new app password is let go.
  expect(revoke).toHaveBeenCalledWith(as);

  fail = false;
  as = { ...ALICE, appPassword: 'app-4' };
  await connection.renew();
  await workspace.sync();
  expect(workspace.status.auth).toBe(false);
  expect(storage.account).toEqual(as);
});

test('sign out Remove after a board\'s lost delete keeps the board on the device, moved back or not', async () => {
  for (const back of [false, true]) {
    const server = cloud();
    const workspace = await open();
    const { connection } = connect(workspace, server, { adapter: losingDeletes(server, { lists: false, boards: true }) });
    await connection.signIn('cloud.example');
    await workspace.sync();
    const [plans] = boardsTitled(workspace, 'Plans')[0];
    workspace.setLocation('board', plans, null);
    await workspace.sync();
    expect(server.deck.board(server.board)?.deletedAt).toBeTruthy();
    if (back) workspace.setLocation('board', plans, 'nextcloud');
    expect(connection.pending()).toEqual({ lists: 2, boards: 0, unsent: 0 });

    await connection.signOut('remove');
    expect(boardsTitled(workspace, 'Plans').map(([id]) => id)).toEqual([plans]);
    expect(tables(workspace).boards.get(plans)!.sync).toBeUndefined();
    expect(cardRow(workspace, 'Draft')![1]).toMatchObject({ data: { boardId: plans, description: 'first line' } });
    expect(listsNamed(workspace, 'Work')).toEqual([]);
  }
});

describe('part 6 residuals', () => {
  test('a kept board with only a sent stamp is adopted on re-link', async () => {
    const server = cloud();
    const workspace = await open();
    const { connection } = connect(workspace, server);
    await connection.signIn('cloud.example');
    await workspace.sync();
    // Its POST landed but the answer was lost: the row has its stamp, the server the board.
    const trip = server.deck.addBoard({ title: 'Trip', color: 'ff9500' });
    const id = workspace.store.transact((tx) => {
      const board = tx.newId();
      tx.putRow('boards', board, {
        data: { id: board, title: 'Trip', color: '#FF9500', archived: false, canEdit: true, canManage: true },
        sync: { backend: 'nextcloud', sent: { at: NOW.toISOString(), known: [String(server.board)] } },
      });
      return board;
    });
    await connection.signOut('keep');
    expect(tables(workspace).boards.get(id)!.formerRemote).toMatchObject({ sent: { known: [String(server.board)] } });

    await connection.signIn('cloud.example');
    const from = server.deck.calls.length;
    await workspace.sync();
    await workspace.sync();
    expect(server.deck.calls.slice(from).filter((call) => call.startsWith('POST'))).toEqual([]);
    expect(boardsTitled(workspace, 'Trip').map(([board]) => board)).toEqual([id]);
    expect(tables(workspace).boards.get(id)!.sync).toMatchObject({ backend: 'nextcloud', remote: { id: trip } });
    expect(tables(workspace).boards.get(id)!.formerRemote).toBeUndefined();
    expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
  });

  test('moving a kept item to the account re-links it when its former container is still listed', async () => {
    const server = cloud();
    const workspace = await open();
    const { connection } = connect(workspace, server);
    await connection.signIn('cloud.example');
    await workspace.sync();
    const work = listId(workspace, 'Work');
    const home = listId(workspace, 'Home');
    const [plans] = boardsTitled(workspace, 'Plans')[0];
    const [milk] = taskRow(workspace, 'buy milk')!;
    await connection.signOut('keep');
    server.lists.remove(HOME.url);

    // Signed back in, and the kept items moved to the account before any pass.
    await connection.signIn('cloud.example');
    workspace.setLocation('list', work, 'nextcloud');
    workspace.setLocation('list', home, 'nextcloud');
    workspace.setLocation('board', plans, 'nextcloud');
    await workspace.sync();
    await workspace.sync();

    // Work and Plans re-linked: the same rows, no second copy on either side.
    expect(listsNamed(workspace, 'Work').map(([id]) => id)).toEqual([work]);
    expect(tables(workspace).lists.get(work)!.sync).toMatchObject({ backend: 'nextcloud', remote: { href: WORK.url } });
    expect([...tables(workspace).tasks.values()].filter((row) => row.data.task.uid === 'milk').map((row) => row.data.id)).toEqual([milk]);
    expect(boardsTitled(workspace, 'Plans').map(([id]) => id)).toEqual([plans]);
    expect(tables(workspace).boards.get(plans)!.sync).toMatchObject({ backend: 'nextcloud', remote: { id: server.board } });
    expect(server.deck.snapshot().boards.filter((b) => b.title === 'Plans' && !b.deletedAt)).toHaveLength(1);
    expect([...tables(workspace).cards.values()].filter((row) => row.data.title === 'Draft')).toHaveLength(1);
    // Home is gone from the server: created there again, its reminders with it.
    expect(listsNamed(workspace, 'Home').map(([id]) => id)).toEqual([home]);
    const homeSync = tables(workspace).lists.get(home)!.sync as { remote?: { href: string } };
    expect(homeSync.remote?.href).toEqual(expect.any(String));
    expect(homeSync.remote?.href).not.toBe(HOME.url);
    expect((await server.lists.listTaskLists()).map((l) => l.displayName).sort()).toEqual(['Home', 'Work']);
    expect([...server.todos.objects.values()].filter((o) => /SUMMARY:paint/.test(o.ics))).toHaveLength(1);
    expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
  });

  test('signIn revokes the new app password when storing it fails, and nothing is signed in', async () => {
    const workspace = await open();
    const { connection, storage, revoke, log } = connect(workspace, cloud());
    storage.store.mockRejectedValueOnce(new Error('Keychain unavailable'));
    await expect(connection.signIn('cloud.example')).rejects.toThrow('Keychain unavailable');
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(ALICE);
    expect(log).toHaveBeenCalledWith('account: storing failed: error');
    expect(connection.state).toEqual({ kind: 'none' });
    expect(workspace.backend).toBeUndefined();
  });

  test('renew revokes the new app password when storing it fails', async () => {
    const server = cloud();
    const workspace = await open();
    let as = ALICE;
    const { connection, storage, revoke } = connect(workspace, server, { as: () => as });
    await connection.signIn('cloud.example');
    await workspace.sync();

    as = { ...ALICE, appPassword: 'app-3' };
    storage.store.mockRejectedValueOnce(new Error('Keychain unavailable'));
    await expect(connection.renew()).rejects.toThrow('Keychain unavailable');
    expect(revoke).toHaveBeenCalledWith(as);
    expect(storage.account).toEqual(ALICE);
    expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: SERVER });
    expect(workspace.backend?.id).toBe('nextcloud');
  });

  test('renew after the connection is disposed lets the new app password go and connects nothing', async () => {
    const server = cloud();
    const workspace = await open();
    let as = ALICE;
    let quit = false;
    const { connection, storage, revoke } = connect(workspace, server, {
      as: () => as,
      adapter: async () => {
        if (quit) connection.dispose(); // the app quits while the adapter is made
        return server.adapter();
      },
    });
    await connection.signIn('cloud.example');
    await workspace.sync();
    storage.store.mockClear();

    as = { ...ALICE, appPassword: 'app-3' };
    quit = true;
    await connection.renew();
    expect(revoke).toHaveBeenCalledWith(as);
    expect(storage.store).not.toHaveBeenCalled();
    expect(storage.account).toEqual(ALICE);
    // The dispose let the workspace's backend go (a restore connects it again); the renew connects nothing.
    expect(workspace.backend).toBeUndefined();
  });

  test('the sign-out warning doesn\'t count a reorder of a read-only list', async () => {
    const server = cloud();
    server.lists.setReadOnly(HOME.url, true);
    const workspace = await open();
    const { connection } = connect(workspace, server);
    await connection.signIn('cloud.example');
    await workspace.sync();
    const home = listId(workspace, 'Home');
    expect(connection.pending()).toEqual({ lists: 2, boards: 1, unsent: 0 });
    workspace.store.transact((tx) => updateList(tx, home, { order: 7 }));
    expect(connection.pending()).toEqual({ lists: 2, boards: 1, unsent: 0 });
    // A read-only list's other changes still count.
    workspace.store.transact((tx) => updateList(tx, home, { name: 'House' }));
    expect(connection.pending()).toEqual({ lists: 2, boards: 1, unsent: 1 });
  });
});

describe('part 6 fix round 1', () => {
  test('a kept item that was moving to This iPhone, moved back to the account, stays on the account', async () => {
    const server = cloud();
    const workspace = await open();
    const { connection } = connect(workspace, server);
    await connection.signIn('cloud.example');
    await workspace.sync();
    const work = listId(workspace, 'Work');
    const [plans] = boardsTitled(workspace, 'Plans')[0];
    workspace.setLocation('list', work, null);
    workspace.setLocation('board', plans, null);
    await connection.signOut('keep');

    await connection.signIn('cloud.example');
    workspace.setLocation('list', work, 'nextcloud');
    workspace.setLocation('board', plans, 'nextcloud');
    for (let i = 0; i < 3; i++) await workspace.sync();
    expect((await server.lists.listTaskLists()).map((l) => l.displayName).sort()).toEqual(['Home', 'Work']);
    expect(server.deck.board(server.board)?.deletedAt).toBeFalsy();
    expect(listsNamed(workspace, 'Work').map(([id]) => id)).toEqual([work]);
    expect(tables(workspace).lists.get(work)!.sync).toMatchObject({ backend: 'nextcloud', remote: { href: WORK.url } });
    expect(tables(workspace).lists.get(work)!.sync?.relocating).toBeUndefined();
    expect(boardsTitled(workspace, 'Plans').map(([id]) => id)).toEqual([plans]);
    expect(tables(workspace).boards.get(plans)!.sync).toMatchObject({ backend: 'nextcloud', remote: { id: server.board } });
    expect(tables(workspace).boards.get(plans)!.sync?.relocating).toBeUndefined();
    expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
  });

  test('a kept item whose move\'s delete landed with the answer lost, moved back to the account, is created there again', async () => {
    const server = cloud();
    const workspace = await open();
    const { connection } = connect(workspace, server, { adapter: losingDeletes(server, { lists: true, boards: false }) });
    await connection.signIn('cloud.example');
    await workspace.sync();
    const work = listId(workspace, 'Work');
    workspace.setLocation('list', work, null);
    await workspace.sync();
    expect((await server.lists.listTaskLists()).map((l) => l.displayName)).toEqual(['Home']);
    await connection.signOut('keep');
    expect(tables(workspace).lists.get(work)!.formerRemote).toMatchObject({ relocating: { sent: true } });

    await connection.signIn('cloud.example');
    workspace.setLocation('list', work, 'nextcloud');
    expect(tables(workspace).lists.get(work)!.formerRemote?.relocating).toMatchObject({ sent: true, back: true });
    for (let i = 0; i < 3; i++) await workspace.sync();
    expect(listsNamed(workspace, 'Work').map(([id]) => id)).toEqual([work]);
    expect(tables(workspace).lists.get(work)!.sync).toMatchObject({ backend: 'nextcloud', remote: { href: expect.any(String) } });
    expect(tables(workspace).lists.get(work)!.sync?.relocating).toBeUndefined();
    expect((await server.lists.listTaskLists()).map((l) => l.displayName).sort()).toEqual(['Home', 'Work']);
    expect([...server.todos.objects.values()].filter((o) => /SUMMARY:buy milk/.test(o.ics))).toHaveLength(1);
  });
});

test('Keep on This iPhone at sign-out keeps a move\'s state but not its failed reads', () => {
  const row = { data: { title: 'Plans' }, sync: { backend: 'nextcloud', remote: { id: 7 }, relocating: { from: 'nextcloud', to: null, failedReads: 3, sent: true } } } as const;
  expect(keptRow(row as never, KEY).formerRemote?.relocating).toEqual({ from: 'nextcloud', to: null, sent: true });
});

describe('part 6 coverage', () => {
  test('sign out during a pass waits for it, then keeps what it synced', async () => {
    const server = cloud();
    const workspace = await open();
    let gate: (() => void) | undefined;
    let reached: (() => void) | undefined;
    const atGate = new Promise<void>((resolve) => (reached = resolve));
    const { connection } = connect(workspace, server, {
      adapter: async () => {
        const adapter = server.adapter();
        const list = adapter.lists!.listContainers.bind(adapter.lists);
        adapter.lists!.listContainers = async () => {
          if (gate === undefined) {
            const open = new Promise<void>((resolve) => (gate = resolve));
            reached!();
            await open;
          }
          return list();
        };
        return adapter;
      },
    });
    await connection.signIn('cloud.example');
    const pass = workspace.sync();
    await atGate;
    const leaving = connection.signOut('keep');
    gate!();
    await Promise.all([pass, leaving]);
    expect(connection.state).toEqual({ kind: 'none' });
    expect(synced(workspace, 'nextcloud')).toEqual([]);
    const work = listId(workspace, 'Work');
    expect(tables(workspace).lists.get(work)!.formerRemote).toMatchObject({ account: KEY, remote: { href: WORK.url } });
    expect(taskRow(workspace, 'buy milk')![1].formerRemote).toMatchObject({ account: KEY });
    const from = server.todos.calls.length;
    await workspace.sync({ full: true });
    expect(server.todos.calls.slice(from)).toEqual([]);
  });

  test('a failed restore at launch is logged and connects nothing', async () => {
    const server = cloud();
    const workspace = await open();
    const { connection, log } = connect(workspace, server, {
      storage: memoryStorage(ALICE), adapter: async () => { throw new OfflineError(); },
    });
    await expect(connection.restore()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^account: restoring failed: /));
    expect(JSON.stringify(log.mock.calls)).not.toContain(ALICE.appPassword);
    expect(workspace.backend).toBeUndefined();
    // Signed in still (the stored account), so Sign Out works and forgets it.
    expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: SERVER });
    await connection.signOut('keep');
    expect(connection.state).toEqual({ kind: 'none' });

    // A stored account that can't be read: logged, nothing signed in.
    const again = await open();
    const storage = memoryStorage(ALICE);
    storage.load.mockRejectedValueOnce(new Error('Keychain unavailable'));
    const unread = connect(again, server, { storage });
    await expect(unread.connection.restore()).resolves.toBeUndefined();
    expect(unread.connection.state).toEqual({ kind: 'none' });
    expect(unread.log).toHaveBeenCalledWith(expect.stringMatching(/^account: restoring failed: /));
  });

  test('after Disconnect Keep, Use Demo Server again does not re-link boards either', async () => {
    const workspace = await open();
    const { connection } = connect(workspace, cloud());
    await connection.useDemo();
    await workspace.sync();
    const demoBoards = [...tables(workspace).boards].filter(([, row]) => row.sync?.backend === 'demo');
    expect(demoBoards.length).toBeGreaterThan(0);
    const [id, { data: { title } }] = demoBoards[0];

    await connection.signOut('keep');
    expect(tables(workspace).boards.get(id)!.formerRemote).toMatchObject({ backend: 'demo' });
    await connection.useDemo();
    await workspace.sync();
    expect(tables(workspace).boards.get(id)!.sync).toBeUndefined();
    expect(boardsTitled(workspace, title).map(([, row]) => row.sync?.backend ?? 'device').sort()).toEqual(['demo', 'device']);
    expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
  });
});

describe('part 6 app residuals', () => {
  test('renew revokes the old app password after the new sign-in succeeds', async () => {
    const server = cloud();
    const workspace = await open();
    let as = ALICE;
    const { connection, revoke, log } = connect(workspace, server, { as: () => as });
    await connection.signIn('cloud.example');
    await workspace.sync();
    expect(revoke).not.toHaveBeenCalled();

    as = { ...ALICE, appPassword: 'app-3' };
    await connection.renew();
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(ALICE);
    // A failed revoke of the old one is logged, and the renewed account stays.
    revoke.mockRejectedValueOnce(new Error('HTTP 401'));
    as = { ...ALICE, appPassword: 'app-4' };
    await connection.renew();
    await Promise.resolve();
    expect(revoke).toHaveBeenLastCalledWith({ ...ALICE, appPassword: 'app-3' });
    expect(log).toHaveBeenCalledWith('account: revoking failed: error');
    expect(workspace.backend?.id).toBe('nextcloud');
  });

  test('AccountConnection survives an effect re-run', async () => {
    const server = cloud();
    const workspace = await open();
    const { connection, makeAdapter } = connect(workspace, server, { storage: memoryStorage(ALICE) });
    const listener = jest.fn();
    // Strict Mode and Fast Refresh run the effect, its cleanup, and the effect again.
    let unsubscribe = connection.subscribe(listener);
    void connection.restore();
    connection.dispose();
    unsubscribe();
    unsubscribe = connection.subscribe(listener);
    await connection.restore();
    expect(makeAdapter).toHaveBeenCalledTimes(1);
    expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: SERVER });
    expect(workspace.backend?.id).toBe('nextcloud');
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });

  test('a demo restore that fails shows a storage issue instead of reseeding silently', async () => {
    const records = new MemorySyncStore();
    await records.batch([{ key: DEMO_CONNECTED, value: true }, { key: DEMO_RECORDS.todos, value: { objects: 42 } }]);
    const workspace = await open(records);
    const { connection } = connect(workspace, cloud());
    expect(workspace.storageIssues()).toEqual([]);
    await connection.restore();
    // Seeded again, and said so in Sync Issues.
    expect(connection.state).toEqual({ kind: 'demo' });
    await workspace.sync();
    expect(listsNamed(workspace, 'Reminders')).toHaveLength(1);
    expect(workspace.storageIssues()).toEqual([
      { kind: 'reset', count: 1, message: 'The demo server couldn’t be restored and was reset.' },
    ]);
    // Discard dismisses it.
    workspace.dismissReset();
    expect(workspace.storageIssues()).toEqual([]);
  });
});

describe('part 6 app fix round 1', () => {
  test('a new connection over the same workspace, after the old one\'s dispose, reaches the demo server', async () => {
    const records = new MemorySyncStore();
    const workspace = await open(records);
    const first = connect(workspace, cloud());
    await first.connection.useDemo();
    await workspace.sync();
    expect(workspace.backend?.id).toBe('demo');
    // Fast Refresh: the old connection goes, a new one over the same workspace restores.
    first.connection.dispose();
    const second = connect(workspace, cloud());
    await second.connection.restore();
    expect(second.log).not.toHaveBeenCalled();
    expect(second.connection.state).toEqual({ kind: 'demo' });
    expect(workspace.backend?.id).toBe('demo');
    await workspace.sync();
    expect(listsNamed(workspace, 'Reminders')).toHaveLength(1);
    expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
  });

  test('a new connection over the same workspace, after the old one\'s dispose, reaches the Nextcloud account', async () => {
    const server = cloud();
    const workspace = await open();
    const storage = memoryStorage();
    const first = connect(workspace, server, { storage });
    await first.connection.signIn('cloud.example');
    await workspace.sync();
    first.connection.dispose();
    const second = connect(workspace, server, { storage });
    await second.connection.restore();
    expect(second.log).not.toHaveBeenCalled();
    expect(second.connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: SERVER });
    expect(second.makeAdapter).toHaveBeenCalledWith(ALICE);
    // The workspace's engine is the new connection's: Sign In Again goes through it.
    const adapters = second.makeAdapter.mock.results.length;
    await second.connection.renew();
    expect(second.makeAdapter.mock.results.length).toBe(adapters + 1);
    expect(workspace.backend?.id).toBe('nextcloud');
  });

  test('the same connection disposed and restored (an effect re-run) is connected again', async () => {
    const workspace = await open();
    const { connection, demo } = connect(workspace, cloud());
    await connection.useDemo();
    connection.dispose();
    await connection.restore();
    expect(connection.state).toEqual({ kind: 'demo' });
    expect(workspace.backend?.id).toBe('demo');
    expect(demo).toHaveBeenCalledTimes(2);
  });
});

describe('part 6 final review', () => {
  test('a dispose while sign out lets the backend go does not lose the Disconnect', async () => {
    const workspace = await open();
    const { connection } = connect(workspace, cloud());
    await connection.useDemo();
    await workspace.sync();
    // Fast Refresh while Disconnect waits for the pass: the effect's cleanup disposes, its re-run restores.
    const disconnect = workspace.disconnect.bind(workspace);
    let quit = true;
    const spy = jest.spyOn(workspace, 'disconnect').mockImplementation(() => {
      if (quit) {
        quit = false;
        connection.dispose();
      }
      return disconnect();
    });
    const out = connection.signOut('keep');
    const restored = connection.restore();
    await expect(out).resolves.toBeUndefined();
    await restored;
    spy.mockRestore();
    expect(connection.state).toEqual({ kind: 'none' });
    expect(await workspace.store.records.get(DEMO_CONNECTED)).toBeFalsy();
    expect(workspace.backend).toBeUndefined();
  });

  test('use demo connects nothing when the connection is disposed while its record is written', async () => {
    const workspace = await open();
    const { connection, demo } = connect(workspace, cloud());
    const records = workspace.store.records;
    const batch = records.batch.bind(records);
    const spy = jest.spyOn(records, 'batch').mockImplementation(async (...args: Parameters<typeof records.batch>) => {
      const result = await batch(...args);
      if (args[0].some((entry) => entry.key === DEMO_CONNECTED)) connection.dispose(); // the app quits meanwhile
      return result;
    });
    await connection.useDemo();
    spy.mockRestore();
    expect(connection.state).toEqual({ kind: 'none' });
    expect(connection.faults).toBeUndefined();
    expect(workspace.backend).toBeUndefined();
    // The connected record stays: the next launch connects the demo again.
    await connection.restore();
    expect(connection.state).toEqual({ kind: 'demo' });
    expect(workspace.backend?.id).toBe('demo');
    expect(demo).toHaveBeenCalledTimes(2);
  });

  test('renew disposed while storing the new app password changes nothing after the dispose', async () => {
    const server = cloud();
    const workspace = await open();
    let as = ALICE;
    const { connection, storage, revoke, makeAdapter } = connect(workspace, server, { as: () => as });
    await connection.signIn('cloud.example');
    await workspace.sync();

    as = { ...ALICE, appPassword: 'app-3' };
    const store = storage.store.getMockImplementation()!;
    storage.store.mockImplementationOnce(async (account: NextcloudAccount) => {
      await store(account);
      connection.dispose(); // the app quits while the Keychain writes
    });
    const disconnect = jest.spyOn(workspace, 'disconnect');
    await connection.renew();
    // Only the dispose let the backend go; the renew didn't touch the workspace after it.
    expect(disconnect).toHaveBeenCalledTimes(1);
    disconnect.mockRestore();
    expect(connection.state).toEqual({ kind: 'none' });
    expect(workspace.backend).toBeUndefined();
    // The new app password is stored and used from the next launch; the old one is revoked.
    expect(storage.account).toEqual(as);
    // `restore` waits for the dispose's disconnect, after which the old one is revoked.
    await connection.restore();
    expect(revoke).toHaveBeenCalledWith(ALICE);
    expect(revoke).not.toHaveBeenCalledWith(as);
    expect(makeAdapter).toHaveBeenLastCalledWith(as);
    expect(connection.state).toEqual({ kind: 'nextcloud', loginName: 'alice', server: SERVER });
    expect(workspace.backend?.id).toBe('nextcloud');
  });
});

describe('the demo\'s starting conflicts', () => {
  const seeding = (workspace: Workspace) => () => createDemoServer({ now: () => NOW, records: workspace.store.records, timers: idle });
  const conflicts = (workspace: Workspace) => workspace.conflicts.getSnapshot().conflicts;
  const copies = (workspace: Workspace) => [...tables(workspace).tasks.values()].filter((row) => row.data.task.title.endsWith(' (copy)'));

  test('Use Demo Server on a fresh demo starts with its conflicts; the screens hear of nothing until they are all there', async () => {
    const workspace = await open();
    const { connection } = connect(workspace, cloud(), { demo: seeding(workspace) });
    // What the screens would see each time they are told: the conflicts and the demo's lists then.
    const seen: [number, number][] = [];
    const tell = () => seen.push([conflicts(workspace).length, synced(workspace, 'demo').length]);
    workspace.store.subscribe(tell);
    workspace.conflicts.subscribe(tell);
    const states: string[] = [];
    connection.subscribe(() => states.push(connection.state.kind));

    await connection.useDemo();
    const all = conflicts(workspace).length;
    expect(all).toBeGreaterThanOrEqual(20);
    expect(copies(workspace)).toHaveLength(1);
    // Told once each, with everything there; the demo counts as connected only afterwards.
    expect(seen).toHaveLength(2);
    expect(seen.every(([count, rows]) => count === all && rows === synced(workspace, 'demo').length)).toBe(true);
    expect(states).toEqual(['demo']);
    expect(await workspace.store.records.get(DEMO_SEEDING)).toBeUndefined();

    // Disconnect, then Use Demo Server again: a new demo server, with its own conflicts.
    await connection.signOut('remove');
    expect(conflicts(workspace)).toEqual([]);
    await connection.useDemo();
    expect(conflicts(workspace)).toHaveLength(all);
    expect(copies(workspace)).toHaveLength(1);
  });

  test('a demo restored at launch keeps its state and is not seeded again', async () => {
    const records = new MemorySyncStore();
    const workspace = await open(records);
    const first = connect(workspace, cloud(), { demo: seeding(workspace) });
    await first.connection.useDemo();
    const ids = conflicts(workspace).map((c) => c.id).sort();
    first.connection.dispose();

    const second = connect(workspace, cloud(), { demo: seeding(workspace) });
    await second.connection.restore();
    await workspace.sync({ full: true });
    expect(second.connection.state).toEqual({ kind: 'demo' });
    expect(conflicts(workspace).map((c) => c.id).sort()).toEqual(ids);
    expect(copies(workspace)).toHaveLength(1);
    expect(second.log).not.toHaveBeenCalled();
  });

  test('a seed that fails is logged by its category and leaves a clean demo', async () => {
    const workspace = await open();
    const failing = async () => {
      const server = await createDemoServer({ now: () => NOW, records: workspace.store.records, timers: idle });
      return {
        ...server,
        async seedConflicts(w: Workspace) {
          await server.seedConflicts(w);
          throw new TypeError('Network request failed: secret text');
        },
      };
    };
    const { connection, log, demo } = connect(workspace, cloud(), { demo: failing });
    await connection.useDemo();
    expect(log).toHaveBeenCalledWith('demo: seeding the conflicts failed: offline');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    expect(connection.state).toEqual({ kind: 'demo' });
    expect(demo).toHaveBeenCalledTimes(2);
    // Nothing of the half-made demo stays: a clean demo server, synced, with nothing to ask.
    await workspace.sync({ full: true });
    expect(conflicts(workspace)).toEqual([]);
    expect(copies(workspace)).toEqual([]);
    expect(listsNamed(workspace, 'Reminders')).toHaveLength(1);
    expect(listsNamed(workspace, 'Book Club')).toEqual([]);
    expect(connection.pending().unsent).toBe(0);
    // The clean demo is the one kept: a restart restores it, and doesn't seed it.
    expect(await workspace.store.records.get(DEMO_CONNECTED)).toBe(true);
    expect(await workspace.store.records.get(DEMO_SEEDING)).toBeUndefined();
  });

  test('Disconnect clears a seed record left behind, with the demo\'s others', async () => {
    const workspace = await open();
    const { connection } = connect(workspace, cloud());
    await connection.useDemo();
    await workspace.store.records.batch([{ key: DEMO_SEEDING, value: true }]);
    await connection.signOut('remove');
    expect(await workspace.store.records.get(DEMO_SEEDING)).toBeUndefined();
    expect(await workspace.store.records.get(DEMO_CONNECTED)).toBeUndefined();
  });

  test('quitting while the seed runs never counts the demo as connected, and lets the workspace go', async () => {
    const workspace = await open();
    let reached!: () => void;
    const waiting = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const gated = async () => {
      const server = await createDemoServer({ now: () => NOW, records: workspace.store.records, timers: idle });
      return {
        ...server,
        async seedConflicts(w: Workspace) {
          reached();
          await gate;
          await server.seedConflicts(w);
        },
      };
    };
    const { connection } = connect(workspace, cloud(), { demo: gated });
    const states: string[] = [];
    connection.subscribe(() => states.push(connection.state.kind));
    const using = connection.useDemo();
    await waiting;
    connection.dispose();
    release();
    await using;
    expect(connection.state).toEqual({ kind: 'none' });
    expect(states).toEqual([]);
    expect(workspace.backend).toBeUndefined();
  });

  test('a seed the app quit during is cleared at the next launch, which starts a clean demo', async () => {
    const records = new MemorySyncStore();
    const workspace = await open(records);
    let reached!: () => void;
    const made = new Promise<void>((resolve) => (reached = resolve));
    // The seed makes everything, then the app quits before the connection hears it finished.
    const quitting = async () => {
      const server = await createDemoServer({ now: () => NOW, records, timers: idle });
      return {
        ...server,
        async seedConflicts(w: Workspace) {
          await server.seedConflicts(w);
          reached();
          await new Promise(() => undefined);
        },
      };
    };
    const first = connect(workspace, cloud(), { demo: quitting });
    void first.connection.useDemo();
    await made;
    expect(conflicts(workspace).length).toBeGreaterThan(0);
    expect(await records.get(DEMO_SEEDING)).toBe(true);
    first.connection.dispose();
    await workspace.persisted();

    // The next launch, over the same records.
    const relaunched = await open(records);
    expect(conflicts(relaunched).length).toBeGreaterThan(0);
    const second = connect(relaunched, cloud(), { demo: seeding(relaunched) });
    await second.connection.restore();
    expect(second.connection.state).toEqual({ kind: 'demo' });
    expect(second.demo).toHaveBeenCalledTimes(2);
    await relaunched.sync({ full: true });
    expect(conflicts(relaunched)).toEqual([]);
    expect(copies(relaunched)).toEqual([]);
    expect(listsNamed(relaunched, 'Reminders')).toHaveLength(1);
    expect(listsNamed(relaunched, 'Book Club')).toEqual([]);
    expect(second.connection.pending().unsent).toBe(0);
    expect(await records.get(DEMO_SEEDING)).toBeUndefined();
    expect(await records.get(DEMO_CONNECTED)).toBe(true);
  });
});

describe('a sign-in cancelled at the moment access is granted', () => {
  /** Until the app password has been let go. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  test('the login gets the lifetime, and one that lives on signs in', async () => {
    const { connection, login } = connect(await open(), cloud());
    const { signal } = new AbortController();
    await connection.signIn('cloud.example', signal);
    expect(login).toHaveBeenCalledWith('cloud.example', signal);
    expect(connection.state.kind).toBe('nextcloud');
  });

  test.each(['login', 'store'])('during the %s: nothing is stored, the new app password goes, and signing in works again', async (when) => {
    const { connection, login, storage, revoke, makeAdapter } = connect(await open(), cloud());
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (when === 'login') login.mockImplementationOnce(async () => { cancel(); return ALICE; });
    else storage.store.mockImplementationOnce(async (account: NextcloudAccount) => { storage.account = account; cancel(); });
    await expect(connection.signIn('cloud.example', controller.signal)).rejects.toThrow('Login cancelled');
    await settle();
    expect(connection.state).toEqual({ kind: 'none' });
    expect(storage.account).toBeNull();
    expect(revoke.mock.calls).toEqual([[ALICE]]);
    expect(makeAdapter).not.toHaveBeenCalled();
    await connection.signIn('cloud.example');
    expect(connection.state.kind).toBe('nextcloud');
  });

  test.each([1, Infinity])('forgetting it fails %d time(s): the app password goes in any case', async (times) => {
    const { connection, storage, revoke } = connect(await open(), cloud());
    const controller = new AbortController();
    storage.store.mockImplementationOnce(async (account: NextcloudAccount) => { storage.account = account; controller.abort(); });
    let failed = 0;
    storage.forget.mockImplementation(async () => {
      if (failed++ < times) throw new Error('keystore');
      storage.account = null;
    });
    await expect(connection.signIn('cloud.example', controller.signal)).rejects.toThrow('Login cancelled');
    await settle();
    expect(revoke.mock.calls).toEqual([[ALICE]]);
    expect(connection.state).toEqual({ kind: 'none' });
    if (times === 1) expect(storage.account).toBeNull();
  });

  test('once the account shows, Cancel is too late and changes nothing', async () => {
    const { connection, storage, revoke } = connect(await open(), cloud());
    const controller = new AbortController();
    connection.subscribe(() => controller.abort());
    await connection.signIn('cloud.example', controller.signal);
    expect(connection.state.kind).toBe('nextcloud');
    expect(storage.account).toEqual(ALICE);
    expect(revoke).not.toHaveBeenCalled();
  });

  test('Sign In Again tells when access was granted by the right account', async () => {
    const { connection, login, makeAdapter } = connect(await open(), cloud());
    await connection.signIn('cloud.example');
    const granted = jest.fn();
    login.mockResolvedValueOnce(BOB);
    await expect(connection.renew(undefined, granted)).rejects.toThrow('Sign in as alice');
    expect(granted).not.toHaveBeenCalled();
    makeAdapter.mockImplementationOnce(async () => {
      expect(granted).toHaveBeenCalledTimes(1);
      return cloud().adapter();
    });
    await connection.renew(undefined, granted);
    expect(granted).toHaveBeenCalledTimes(1);
  });

  test.each(['login', 'adapter'])('Sign In Again, during the %s: the account stays as it was', async (when) => {
    const NEW = { ...ALICE, appPassword: 'app-new' };
    const { connection, login, storage, revoke, makeAdapter } = connect(await open(), cloud());
    await connection.signIn('cloud.example');
    const controller = new AbortController();
    login.mockImplementationOnce(async () => { if (when === 'login') controller.abort(); return NEW; });
    if (when === 'adapter') makeAdapter.mockImplementationOnce(async () => { controller.abort(); return cloud().adapter(); });
    await expect(connection.renew(controller.signal)).rejects.toThrow('Login cancelled');
    await settle();
    expect(connection.state.kind).toBe('nextcloud');
    expect(storage.account).toEqual(ALICE);
    expect(revoke.mock.calls).toEqual([[NEW]]);
    await connection.renew();
  });
});
