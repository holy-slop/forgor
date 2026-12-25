import { AccountRuntime, type AccountStorage } from '../accountRuntime';
import { MemoryDeckServer } from '../deck/memoryServer';
import { MemoryDeckStore } from '../deck/memoryStore';
import { HttpError } from '../errors';
import { LocalMeta, MemoryKeyValueStore } from '../local';
import { ManualConnectivity } from '../sync/connectivity';
import { MemorySyncStore } from '../sync/store';

/**
 * E1: the account's runtime owns the sync scheduler (`sync`): it starts after the cold start, every
 * request's offline failure reaches it, it is the status line's offline state, local edits and the
 * foreground trigger it, and it stops with the runtime.
 */

const NOW = new Date('2026-12-24T12:00:00Z');
const account = { server: 'https://example.test', loginName: 'user', appPassword: 'secret' };

const settle = async (turns = 40) => {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** A runtime over a memory Deck server (CalDAV and OCS answer 404: not part of these checks). */
function world(records = new MemorySyncStore(), server = new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' }, now: () => NOW })) {
  const net = { offline: false, calls: [] as string[], fail: undefined as number | undefined, faults: [] as { call: RegExp; status: number; keep?: boolean }[] };
  const request = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (net.offline) throw new TypeError('Network request failed');
    const rest = String(input).split('/index.php/apps/deck/api/v1.0')[1];
    const method = (init?.method ?? 'GET') as 'GET' | 'POST' | 'PUT' | 'DELETE';
    net.calls.push(`${method} ${rest ?? '(other)'}`);
    if (rest === undefined) return new Response('', { status: 404 });
    const at = net.faults.findIndex((f) => f.call.test(`${method} ${rest}`));
    const found = at >= 0 ? net.faults[at] : undefined;
    if (found && !found.keep) net.faults.splice(at, 1);
    const fault = found?.status ?? net.fail;
    if (fault) return new Response(JSON.stringify({ message: 'failed' }), { status: fault });
    try {
      const data = await server.transport({ api: 'rest', method, path: rest, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(data));
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      return new Response(JSON.stringify({ message: err.message }), { status: err.status });
    }
  };
  const connectivity = new ManualConnectivity(true);
  const foreground = new Set<() => void>();
  const local = new MemoryKeyValueStore();
  const storage: AccountStorage = {
    local, meta: new LocalMeta(local), records, connectivity,
    onForeground: (listener) => {
      foreground.add(listener);
      return () => foreground.delete(listener);
    },
  };
  const runtime = new AccountRuntime(account, storage, jest.fn(), request);
  return { runtime, net, server, connectivity, foreground, cloud: new MemoryDeckStore(server), records };
}

const posts = (calls: string[]) => calls.filter((c) => c.startsWith('POST'));

it('starts after the cold start with a full pass that sends restored board changes nothing else kicked', async () => {
  const records = new MemorySyncStore();
  const first = world(records);
  const board = await first.cloud.createBoard({ title: 'Trip', color: '0082c9' });
  await first.runtime.hydrate();
  const controller = first.runtime.boardController(board.id, board);
  await controller.refresh();
  first.net.offline = true;
  controller.createStack('To do');
  await controller.flush();
  await controller.persisted();
  first.runtime.dispose();

  const second = world(records, first.server);
  second.runtime.start();
  await settle();
  expect(posts(second.net.calls)).toEqual([`POST /boards/${board.id}/stacks`]);
  expect((await second.cloud.listStacks(board.id)).map((s) => s.title)).toEqual(['To do']);
  expect(second.runtime.sync.getSnapshot()).toMatchObject({ running: false, offline: false, lastFullAt: expect.any(String) });
  second.runtime.dispose();
});

it("any request's offline failure is the scheduler's offline state; a clean pass after going online ends it", async () => {
  const w = world();
  const board = await w.cloud.createBoard({ title: 'Trip', color: '0082c9' });
  w.runtime.start();
  await settle();
  const controller = w.runtime.boardController(board.id);
  await controller.refresh();
  w.net.offline = true;
  controller.createStack('To do'); // the board's own worker fails offline
  await controller.flush();
  expect(w.runtime.sync.getSnapshot().offline).toBe(true);

  w.net.offline = false;
  w.connectivity.set(false);
  w.connectivity.set(true);
  await settle();
  expect((await w.cloud.listStacks(board.id)).map((s) => s.title)).toEqual(['To do']);
  expect(w.runtime.sync.getSnapshot().offline).toBe(false);
  w.runtime.dispose();
});

it('local edits (tasks, lists, boards, cards) note the scheduler', async () => {
  const w = world();
  const board = await w.cloud.createBoard({ title: 'Trip', color: '0082c9' });
  await w.runtime.hydrate();
  const noteEdit = jest.spyOn(w.runtime.sync, 'noteEdit').mockImplementation(() => {});
  const list = w.runtime.store.collections.create({ displayName: 'Errands', color: '#FF0000' });
  expect(noteEdit).toHaveBeenCalledTimes(1);
  const tasks = w.runtime.store.controllerFor(list);
  await tasks.hydrate();
  tasks.dispatch({ type: 'addAtEnd' });
  const uid = tasks.getSnapshot().ui.editingUid!;
  tasks.dispatch({ type: 'blurEdit', uid, title: 'Milk' });
  expect(noteEdit.mock.calls.length).toBeGreaterThanOrEqual(2);
  const before = noteEdit.mock.calls.length;
  w.runtime.boards.create({ title: 'New', color: '0082c9' });
  expect(noteEdit).toHaveBeenCalledTimes(before + 1);
  w.runtime.boardController(board.id, board).createStack('To do');
  expect(noteEdit).toHaveBeenCalledTimes(before + 2);
  w.runtime.dispose();
});

it('the foreground runs the scheduler; dispose stops it and its foreground listener', async () => {
  const w = world();
  w.runtime.start();
  await settle();
  const foreground = jest.spyOn(w.runtime.sync, 'foreground');
  for (const listener of w.foreground) listener();
  expect(foreground).toHaveBeenCalledTimes(1);
  const dispose = jest.spyOn(w.runtime.sync, 'dispose');
  w.runtime.dispose();
  expect(dispose).toHaveBeenCalled();
  expect(w.foreground.size).toBe(0);
  const calls = w.net.calls.length;
  w.connectivity.set(false);
  w.connectivity.set(true);
  await settle();
  expect(w.net.calls).toHaveLength(calls);
});

describe('the board listing failure (Home shows it after a pass)', () => {
  it('is display text, never for being offline, and a listing clears it', async () => {
    const w = world();
    await w.runtime.hydrate();
    w.net.fail = 500;
    await expect(w.runtime.boards.refresh()).rejects.toBeInstanceOf(HttpError);
    expect(w.runtime.boards.getSnapshot().error).toEqual(expect.any(String));
    w.net.fail = undefined;
    w.net.offline = true;
    await expect(w.runtime.boards.refresh()).rejects.toBeDefined();
    expect(w.runtime.boards.getSnapshot().error).toBeUndefined();
    w.net.fail = 500;
    w.net.offline = false;
    await expect(w.runtime.boards.refresh()).rejects.toBeDefined();
    w.net.fail = undefined;
    await w.runtime.boards.refresh();
    expect(w.runtime.boards.getSnapshot().error).toBeUndefined();
    w.runtime.dispose();
  });
});

describe('the backoff for stalled work (review I1) and edit passes (review M5)', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] }));
  afterEach(() => jest.useRealTimers());

  it('a board op waiting after a 503 is sent by the backoff, with no other trigger', async () => {
    const w = world();
    const board = await w.cloud.createBoard({ title: 'Trip', color: '0082c9' });
    w.runtime.start();
    await settle();
    const controller = w.runtime.boardController(board.id, board);
    await controller.refresh();
    // The op's own send, and the edit's pass 300 ms later, meet a 503 (Deck is having trouble).
    const trouble = { call: /^POST \/boards\/\d+\/stacks$/, status: 503, keep: true };
    w.net.faults.push(trouble);
    controller.createStack('To do');
    await controller.flush();
    await jest.advanceTimersByTimeAsync(300);
    await settle();
    expect(controller.stalled()).toBe(true);
    expect(await w.cloud.listStacks(board.id)).toEqual([]);
    expect(w.runtime.sync.getSnapshot().offline).toBe(false);
    w.net.faults.length = 0; // Deck is back
    await jest.advanceTimersByTimeAsync(5000);
    await settle();
    expect((await w.cloud.listStacks(board.id)).map((s) => s.title)).toEqual(['To do']);
    expect(controller.stalled()).toBe(false);
    w.runtime.dispose();
  });

  it("a list edit's pass skips the board listing and the due items while no Deck work waits", async () => {
    const w = world();
    w.runtime.start();
    await settle();
    w.net.calls.length = 0;
    w.runtime.store.collections.create({ displayName: 'Errands', color: '#FF0000' });
    await jest.advanceTimersByTimeAsync(300);
    await settle();
    expect(w.net.calls.some((c) => c.startsWith('GET /boards'))).toBe(false);
    expect(w.net.calls.length).toBeGreaterThan(0); // the lists' steps ran
    w.runtime.dispose();
  });
});

it('a board never opened works offline after a full sync: its cards show, with no error (decision 11)', async () => {
  const w = world();
  const board = await w.cloud.createBoard({ title: 'Trip', color: '0082c9' });
  const stack = await w.cloud.createStack(board.id, 'To do', 0);
  await w.cloud.createCard(board.id, stack.id, { title: 'Passport', order: 0 });
  w.runtime.start();
  await settle();
  w.net.offline = true;
  w.connectivity.set(false);
  const controller = w.runtime.boardController(board.id);
  await controller.refresh().catch(() => undefined); // the board screen's read fails offline
  expect(controller.getSnapshot()).toMatchObject({ loadedOnce: true, loading: false });
  expect(controller.getSnapshot().error).toBeUndefined();
  expect(controller.getSnapshot().stacks.map((s) => [s.title, s.cards.map((c) => c.title)])).toEqual([['To do', ['Passport']]]);
  w.runtime.dispose();
});

it('a board with no cache opened offline loads on the pass after going online', async () => {
  const w = world();
  w.runtime.start();
  await settle();
  w.net.offline = true;
  w.connectivity.set(false);
  const board = await w.cloud.createBoard({ title: 'Later', color: '0082c9' }); // made elsewhere: never cached
  await w.cloud.createStack(board.id, 'To do', 0);
  const controller = w.runtime.boardController(board.id, board);
  await controller.refresh().catch(() => undefined);
  expect(controller.getSnapshot()).toMatchObject({ loadedOnce: false, loading: false });
  expect(controller.getSnapshot().error).toBeUndefined();
  w.net.offline = false;
  w.connectivity.set(true);
  await settle();
  expect(controller.getSnapshot()).toMatchObject({ loadedOnce: true });
  expect(controller.getSnapshot().stacks.map((s) => s.title)).toEqual(['To do']);
  w.runtime.dispose();
});
