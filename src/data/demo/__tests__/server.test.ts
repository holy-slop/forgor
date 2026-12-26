import { createTodoIcs } from '../../../model';
import type { BackendAdapter } from '../../backends/types';
import { MemoryDeckServer } from '../../deck/memoryServer';
import { LocalMeta, MemoryKeyValueStore } from '../../local';
import { MemoryTodoStore } from '../../memoryStore';
import { deleteCard, moveCard, updateBoard, updateCard } from '../../store/boards';
import { deleteTasks, moveTasks, updateList, updateTask } from '../../store/lists';
import type { Conflict } from '../../sync/conflicts';
import { MemorySyncStore, type SyncStore } from '../../sync/store';
import type { Timers } from '../../timers';
import { rowKey } from '../../store/localStore';
import { Workspace } from '../../workspace';
import { MemoryListCollections } from '../collections';
import { createDemoDeckStore, DEMO_DECK } from '../deckBoard';
import { DEMO_LIST, DEMO_LISTS, DEMO_TASKS } from '../sampleTasks';
import { createDemoServer, type DemoServer } from '../server';
import { createDemoStore } from '../store';

const NOW = new Date('2026-12-15T12:00:00Z');
const LATER = new Date('2026-12-20T12:00:00Z');

/** Timers that only fire when the test says so (`advance`). */
function manualTimers() {
  let at = 0;
  let pending: { at: number; fn: () => void }[] = [];
  const timers: Timers = {
    set(fn, ms) {
      const entry = { at: at + ms, fn };
      pending.push(entry);
      return () => void (pending = pending.filter((p) => p !== entry));
    },
  };
  return {
    timers,
    count: () => pending.length,
    /** Runs the timers due within `ms` from now. */
    advance(ms: number) {
      at += ms;
      const due = pending.filter((p) => p.at <= at);
      pending = pending.filter((p) => p.at > at);
      for (const p of due) p.fn();
    },
  };
}

/** A started workspace over `records` (shared with the demo server, as on the device). */
async function deviceOver(records: SyncStore, timers: Timers): Promise<Workspace> {
  const workspace = new Workspace({ records, meta: new LocalMeta(new MemoryKeyValueStore()), now: () => NOW.toISOString(), timers });
  await workspace.start();
  return workspace;
}

/** Everything the adapter reads: lists with their tasks, boards with their contents. */
async function contentsOf(adapter: BackendAdapter) {
  const lists = await adapter.lists!.listContainers();
  const tasks = await Promise.all(lists.map((list) => adapter.lists!.readContents(list.ref)));
  const boards = await adapter.boards!.listContainers();
  const contents = await Promise.all(boards.map((board) => adapter.boards!.readContents(board.ref)));
  return { lists, tasks, boards, contents };
}

const listIdOf = (workspace: Workspace, name: string) =>
  [...workspace.store.getState().tables.lists].find(([, row]) => row.data.name === name)![0];
const boardIdOf = (workspace: Workspace, title: string) =>
  [...workspace.store.getState().tables.boards].find(([, row]) => row.data.title === title)![0];
const cardIdOf = (workspace: Workspace, title: string) =>
  [...workspace.store.getState().tables.cards].find(([, row]) => row.data.title === title)![0];
const columnIdOf = (workspace: Workspace, title: string) =>
  [...workspace.store.getState().tables.columns].find(([, row]) => row.data.title === title)![0];

describe('snapshot and restore', () => {
  it('snapshot and restore round-trip each memory server', async () => {
    const todos = createDemoStore(NOW);
    const lists = new MemoryListCollections(DEMO_LISTS, (url) => todos.addList(url), (url) => todos.removeList(url));
    await lists.createList({ displayName: 'Errands', color: '#FF2D55' }, 'errands');
    await todos.createTodo('memory://demo/errands/', 'e1', createTodoIcs({ uid: 'e1', title: 'Stamps', completed: false, tags: [], sortOrder: 1 }, NOW));
    await lists.deleteList(DEMO_LISTS[3].url); // its tasks go with it (as a real server does)
    lists.hidden.add(DEMO_LISTS[1].url);

    const todosAgain = new MemoryTodoStore(DEMO_LIST.url);
    todosAgain.restore(JSON.parse(JSON.stringify(todos.snapshot())));
    expect([...todosAgain.objects]).toEqual([...todos.objects]);
    expect([...todosAgain.objects.keys()].some((url) => url.startsWith(DEMO_LISTS[3].url))).toBe(false);
    for (const list of [...DEMO_LISTS.map((l) => l.url), 'memory://demo/errands/']) expect(todosAgain.ctag(list)).toBe(todos.ctag(list));
    // The counters carry on: the next write gets the same ETag on both.
    const ics = createTodoIcs({ uid: 'n', title: 'Next', completed: false, tags: [], sortOrder: 1 }, NOW);
    expect(await todosAgain.createTodo(DEMO_LIST.url, 'n', ics)).toEqual(await todos.createTodo(DEMO_LIST.url, 'n', ics));

    const listsAgain = new MemoryListCollections([], (url) => todosAgain.addList(url), (url) => todosAgain.removeList(url));
    listsAgain.restore(JSON.parse(JSON.stringify(lists.snapshot())));
    // Hiding is a fault, like the network switch: not the server's state.
    expect(listsAgain.hidden.size).toBe(0);
    lists.hidden.clear();
    expect(await listsAgain.listTaskLists()).toEqual(await lists.listTaskLists());

    const deck = createDemoDeckStore(NOW, () => NOW).server;
    deck.serve({ api: 'rest', method: 'PUT', path: `/boards/1/stacks/21/cards/${DEMO_DECK.cards.photographer}`, body: {
      title: 'Book two photographers', type: 'plain', owner: 'demo', description: 'Quotes', order: 2,
    } });
    deck.serve({ api: 'rest', method: 'DELETE', path: `/boards/1/stacks/22` });
    const deckAgain = new MemoryDeckServer({ user: deck.user, now: () => NOW });
    deckAgain.restore(JSON.parse(JSON.stringify(deck.snapshot())));
    const read = (server: MemoryDeckServer) => ({
      boards: server.serve({ api: 'rest', method: 'GET', path: '/boards?details=true' }),
      stacks: server.serve({ api: 'rest', method: 'GET', path: '/boards/1/stacks' }),
      comments: server.serve({ api: 'ocs', method: 'GET', path: `/apps/deck/api/v1.0/cards/${DEMO_DECK.cards.announcement}/comments` }),
      upcoming: server.serve({ api: 'ocs', method: 'GET', path: '/apps/deck/api/v1.0/overview/upcoming' }),
    });
    expect(read(deckAgain)).toEqual(read(deck));
    // The id counter and the clock carry on.
    const post = (server: MemoryDeckServer) =>
      server.serve({ api: 'rest', method: 'POST', path: '/boards/1/stacks/21/cards', body: { title: 'New', order: 9 } });
    expect(post(deckAgain)).toEqual(post(deck));
  });

  it('restore refuses a state of the wrong shape', () => {
    expect(() => new MemoryTodoStore(DEMO_LIST.url).restore({ objects: 'x' } as never)).toThrow();
    expect(() => new MemoryListCollections([]).restore({} as never)).toThrow();
    expect(() => new MemoryDeckServer().restore({ boards: [] } as never)).toThrow();
  });
});

describe('the demo server', () => {
  let device: Workspace | undefined;
  afterEach(async () => {
    await device?.disconnect();
    device?.dispose();
    device = undefined;
  });

  it('the demo server is restored after a restart', async () => {
    const records = new MemorySyncStore();
    const clock = manualTimers();
    const first = await createDemoServer({ now: () => NOW, records, timers: clock.timers });
    device = await deviceOver(records, clock.timers);
    await device.connect(first.adapter);
    await device.sync({ full: true });
    const reminders = listIdOf(device, 'Reminders');
    device.store.transact((tx) => void updateTask(tx, reminders, DEMO_TASKS.planTrip, { title: 'Plan the trip' }));
    device.store.transact((tx) => void updateCard(tx, cardIdOf(device!, 'Book a photographer'), { title: 'Book two photographers' }));
    const errands = device.createList({ name: 'Errands', color: '#FF2D55' });
    await device.sync();
    const before = await contentsOf(first.adapter);
    expect(before.lists.map((l) => l.fields.name)).toContain('Errands');
    await first.save();

    // A later day: a fresh seed would have other dates, so equal contents prove the restore.
    const second = await createDemoServer({ now: () => LATER, records, timers: clock.timers });
    expect(await contentsOf(second.adapter)).toEqual(before);

    // The device's stored refs still point at the same items: a full pass changes nothing.
    await device.disconnect();
    const rows = device.store.getState().tables;
    await device.connect(second.adapter);
    await device.sync({ full: true });
    const after = device.store.getState().tables;
    expect(after.lists.size).toBe(rows.lists.size);
    expect(after.tasks.size).toBe(rows.tasks.size);
    expect(after.cards.size).toBe(rows.cards.size);
    expect(after.lists.get(errands)?.sync?.backend).toBe('demo');
    expect(device.task(reminders, DEMO_TASKS.planTrip)?.title).toBe('Plan the trip');
    expect(device.conflicts.getSnapshot().conflicts).toEqual([]);
  });

  it('a restored demo server keeps its account key; a fresh seed after clear gets a new one', async () => {
    const records = new MemorySyncStore();
    const clock = manualTimers();
    const first = await createDemoServer({ now: () => NOW, records, timers: clock.timers });
    expect(first.account).toMatch(/^demo:./);
    const restored = await createDemoServer({ now: () => LATER, records, timers: clock.timers });
    expect(restored.account).toBe(first.account);
    await restored.clear();
    const fresh = await createDemoServer({ now: () => LATER, records, timers: clock.timers });
    expect(fresh.account).toMatch(/^demo:./);
    expect(fresh.account).not.toBe(first.account);
  });

  it('a served write is saved before it answers; a read saves nothing', async () => {
    const records = new MemorySyncStore();
    const clock = manualTimers();
    const server = await createDemoServer({ now: () => NOW, records, timers: clock.timers });
    const saved = async () => (await records.scan('demo/')).length;
    expect(await saved()).toBeGreaterThan(0); // the seed is saved at once
    const batch = jest.spyOn(records, 'batch');
    const lists = await server.adapter.lists!.listContainers();
    const reminders = lists.find((l) => l.fields.name === 'Reminders')!;
    const contents = await server.adapter.lists!.readContents(reminders.ref);
    expect(batch).not.toHaveBeenCalled(); // a read changes nothing
    const task = contents.find((t) => t.task.uid === DEMO_TASKS.payRent)!;
    await server.adapter.lists!.updateTask(task.ref, task.origin, task.task, { ...task.task, title: 'Pay the rent' });
    await server.adapter.boards!.updateBoard({ id: DEMO_DECK.board }, { title: 'Launch' });
    // No timer had to run: each answer came after its save.
    expect(clock.count()).toBe(0);
    batch.mockRestore();
    const again = await createDemoServer({ now: () => LATER, records, timers: clock.timers });
    const restored = (await again.adapter.lists!.listContainers()).find((l) => l.fields.name === 'Reminders')!;
    const read = await again.adapter.lists!.readContents(restored.ref);
    expect(read.find((t) => t.task.uid === DEMO_TASKS.payRent)!.task.title).toBe('Pay the rent');
    expect((await again.adapter.boards!.listContainers())[0].fields.title).toBe('Launch');
  });

  it('a served demo write is saved before the device stores its result', async () => {
    const records = new MemorySyncStore();
    const clock = manualTimers();
    const server = await createDemoServer({ now: () => NOW, records, timers: clock.timers });
    device = await deviceOver(records, clock.timers);
    await device.connect(server.adapter);
    await device.sync({ full: true });
    const reminders = listIdOf(device, 'Reminders');
    // Each time the device stores the task, whether the demo server had saved the new title by then.
    const original = records.batch.bind(records);
    const serverHadIt: boolean[] = [];
    jest.spyOn(records, 'batch').mockImplementation(async (puts, deletes) => {
      if (puts.some((p) => p.key.startsWith('tasks/') && JSON.stringify(p.value).includes('Pay the rent'))) {
        serverHadIt.push(JSON.stringify(await records.get('demo/todos')).includes('Pay the rent'));
      }
      return original(puts, deletes);
    });
    device.store.transact((tx) => void updateTask(tx, reminders, DEMO_TASKS.payRent, { title: 'Pay the rent' }));
    await device.sync();
    await device.persisted();
    // The edit itself is stored before it is sent; the sent result only after the server saved it.
    expect(serverHadIt.length).toBeGreaterThanOrEqual(2);
    expect(serverHadIt[0]).toBe(false);
    expect(serverHadIt.at(-1)).toBe(true);
    // The app ended right now (no timer ran, nothing flushed): the restarted server has the edit.
    const again = await createDemoServer({ now: () => LATER, records, timers: clock.timers });
    const list = (await again.adapter.lists!.listContainers()).find((l) => l.fields.name === 'Reminders')!;
    expect((await again.adapter.lists!.readContents(list.ref)).find((t) => t.task.uid === DEMO_TASKS.payRent)!.task.title)
      .toBe('Pay the rent');
  });

  it('a save that fails on the request path never fails the request; it is logged by its category', async () => {
    const records = new MemorySyncStore();
    const log = jest.fn();
    const server = await createDemoServer({ now: () => NOW, records, timers: manualTimers().timers, log });
    jest.spyOn(records, 'batch').mockRejectedValueOnce(new Error('disk full: secret text'));
    await expect(server.adapter.boards!.updateBoard({ id: DEMO_DECK.board }, { title: 'Launch' })).resolves.toMatchObject({ ok: true });
    expect(log).toHaveBeenCalledWith('demo: saving failed: error');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  });

  it('a restore that fails says so (restoreFailed); a good one or a first seed does not', async () => {
    const records = new MemorySyncStore();
    const first = await createDemoServer({ now: () => NOW, records, timers: manualTimers().timers });
    expect(first.restoreFailed).toBe(false);
    expect((await createDemoServer({ now: () => NOW, records, timers: manualTimers().timers })).restoreFailed).toBe(false);
    await records.batch([{ key: 'demo/todos', value: { objects: 42 } }]);
    const log = jest.fn();
    const reseeded = await createDemoServer({ now: () => NOW, records, timers: manualTimers().timers, log });
    expect(reseeded.restoreFailed).toBe(true);
    expect(log).toHaveBeenCalledWith('demo: restoring failed: error');
  });

  it('setOnline switches the network and tells subscribers; so do Hide a List and Fail Next Move', async () => {
    const server = await createDemoServer({ now: () => NOW, records: new MemorySyncStore(), timers: manualTimers().timers });
    const told = jest.fn();
    const stop = server.faults.subscribe(told);
    server.faults.setOnline(false);
    expect(server.faults.online).toBe(false);
    expect(told).toHaveBeenCalledTimes(1);
    server.faults.hideList(server.faults.lists()[0].id);
    server.faults.failNextMove();
    expect(told).toHaveBeenCalledTimes(3);
    stop();
    server.faults.setOnline(true);
    expect(told).toHaveBeenCalledTimes(3);
  });

  it('a failing save logs its category only and never throws; clear deletes the demo records', async () => {
    const records = new MemorySyncStore();
    const log = jest.fn();
    const server = await createDemoServer({ now: () => NOW, records, timers: manualTimers().timers, log });
    const batch = jest.spyOn(records, 'batch').mockRejectedValueOnce(new Error('disk full: secret text'));
    await expect(server.save()).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith('demo: saving failed: error');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    batch.mockRestore();
    await records.batch([{ key: 'lists/x', value: { data: 1 } }]);
    await server.clear();
    expect(await records.scan('demo/')).toEqual([]);
    expect(await records.get('lists/x')).toEqual({ data: 1 });
  });

  it('corrupt or missing records fall back to the seed', async () => {
    const records = new MemorySyncStore();
    await records.batch([{ key: 'demo/todos', value: { objects: 42 } }]);
    const server = await createDemoServer({ now: () => NOW, records, timers: manualTimers().timers });
    const names = (await server.adapter.lists!.listContainers()).map((l) => l.fields.name);
    expect(names.sort()).toEqual(DEMO_LISTS.map((l) => l.displayName).sort());
    expect((await server.adapter.boards!.listContainers()).map((b) => b.fields.title)).toEqual(['Launch Plan']);
  });

  it('Go Offline stops passes quietly; Go Online syncs', async () => {
    const records = new MemorySyncStore();
    const clock = manualTimers();
    const server = await createDemoServer({ now: () => NOW, records, timers: clock.timers });
    device = await deviceOver(records, clock.timers);
    await device.connect(server.adapter);
    await device.sync({ full: true });
    const reminders = listIdOf(device, 'Reminders');
    server.faults.setOnline(false);
    expect(server.faults.online).toBe(false);
    device.store.transact((tx) => void updateTask(tx, reminders, DEMO_TASKS.payRent, { title: 'Pay the rent' }));
    await expect(device.sync()).resolves.toBeUndefined();
    expect(device.status.offline).toBe(true);
    expect(device.conflicts.getSnapshot().conflicts).toEqual([]);
    const row = [...device.store.getState().tables.tasks.values()].find((r) => r.data.task.uid === DEMO_TASKS.payRent)!;
    expect(row.sync?.attempts).toBeUndefined();
    const title = async () => {
      const [list] = (await server.adapter.lists!.listContainers()).filter((l) => l.fields.name === 'Reminders');
      return (await server.adapter.lists!.readContents(list.ref)).find((t) => t.task.uid === DEMO_TASKS.payRent)!.task.title;
    };
    server.faults.setOnline(true);
    expect(await title()).toBe('Pay rent');
    await device.sync();
    expect(device.status.offline).toBe(false);
    expect(await title()).toBe('Pay the rent');
  });

  it('Fail Next Move fails one move; Hide a List leaves the list out of the listing', async () => {
    const records = new MemorySyncStore();
    const server = await createDemoServer({ now: () => NOW, records, timers: manualTimers().timers });
    const lists = await server.adapter.lists!.listContainers();
    const [from, to] = lists;
    const task = (await server.adapter.lists!.readContents(from.ref))[0];
    server.faults.failNextMove();
    expect(await server.adapter.lists!.moveTask!(task.ref, to.ref)).toMatchObject({ ok: false, outcome: 'transient' });
    expect(await server.adapter.lists!.moveTask!(task.ref, to.ref)).toMatchObject({ ok: true });
    server.faults.hideList(to.ref.href);
    expect((await server.adapter.lists!.listContainers()).map((l) => l.ref.href)).not.toContain(to.ref.href);
  });
});

describe('Simulate Cloud Edits', () => {
  let device: Workspace;
  let server: DemoServer;
  beforeEach(async () => {
    const records = new MemorySyncStore();
    const clock = manualTimers();
    server = await createDemoServer({ now: () => NOW, records, timers: clock.timers });
    device = await deviceOver(records, clock.timers);
    await device.connect(server.adapter);
    await device.sync({ full: true });
  });
  afterEach(async () => {
    await device.disconnect();
    device.dispose();
  });

  const conflicts = () => device.conflicts.getSnapshot().conflicts;
  const kindsOf = (type: Conflict['object']['type'] | Conflict['object']['type'][]) =>
    conflicts().filter((c) => [type].flat().includes(c.object.type)).map((c) => c.kind).sort();
  const titles = (table: 'tasks' | 'cards') =>
    [...device.store.getState().tables[table].values()].map((row) => 'task' in row.data ? row.data.task.title : row.data.title);

  it('Simulate Cloud Edits produces each conflict kind after a pass', async () => {
    const reminders = listIdOf(device, 'Reminders');
    const work = listIdOf(device, 'Work');
    server.faults.setOnline(false);
    device.store.transact((tx) => {
      updateTask(tx, reminders, DEMO_TASKS.planTrip, { title: 'Plan the summer trip' }); // text clash: a copy
      updateTask(tx, reminders, DEMO_TASKS.payRent, { due: '2026-12-31' }); // field clash
      updateTask(tx, reminders, DEMO_TASKS.oldTask, { completed: false }); // deleted in the cloud
      deleteTasks(tx, reminders, [DEMO_TASKS.callDentist], 'user'); // edited in the cloud
      moveTasks(tx, reminders, DEMO_TASKS.groceries, work); // moved elsewhere in the cloud
      updateList(tx, listIdOf(device, 'Groceries'), { name: 'Shopping' }); // a list gone or read-only
      updateList(tx, listIdOf(device, 'Home'), { name: 'House' });
      updateCard(tx, cardIdOf(device, 'Order team T-shirts'), { due: '2026-12-30' });
      updateCard(tx, cardIdOf(device, 'Book a photographer'), { description: 'Ask **three** studios for a quote.' });
      updateCard(tx, cardIdOf(device, 'Plan the Q1 roadmap'), { title: 'Plan Q1' });
      deleteCard(tx, cardIdOf(device, 'Set up analytics'));
      moveCard(tx, cardIdOf(device, 'Review the pricing page'), columnIdOf(device, 'To do'), 0);
    });
    await device.persisted();

    expect(await server.faults.simulateCloudEdits()).toBe(12);
    server.faults.setOnline(true);
    await device.sync();
    await device.sync();

    expect(kindsOf('task')).toEqual(['deletedEdited', 'editedDeleted', 'fields', 'moveClash']);
    expect(kindsOf('list')).toEqual(['containerGone', 'readOnly']);
    expect(titles('tasks')).toContain('Plan the summer trip (copy)');
    expect(kindsOf('card')).toEqual(['deletedEdited', 'editedDeleted', 'fields', 'moveClash']);
    expect(titles('cards')).toContain('Book a photographer (copy)');
  });

  it('reaches a board gone', async () => {
    server.faults.setOnline(false);
    device.store.transact((tx) => updateBoard(tx, boardIdOf(device, 'Launch Plan'), { title: 'Launch' }));
    await device.persisted();
    expect(await server.faults.simulateCloudEdits()).toBe(1);
    server.faults.setOnline(true);
    await device.sync();
    expect(kindsOf('board')).toEqual(['containerGone']);
  });

  it('Simulate Cloud Edits finds pending rows through the store\'s own table layout', async () => {
    const reminders = listIdOf(device, 'Reminders');
    server.faults.setOnline(false);
    device.store.transact((tx) => void updateTask(tx, reminders, DEMO_TASKS.payRent, { due: '2026-12-31' }));
    await device.persisted();
    // The row is where the store keeps it, under the key its own helper names.
    const row = [...device.store.getState().tables.tasks].find(([, r]) => r.data.task.uid === DEMO_TASKS.payRent)!;
    expect(rowKey('tasks', row[0])).toBe(`tasks/${row[0]}`);
    expect(await device.store.records.get(rowKey('tasks', row[0]))).toMatchObject({ data: { task: { uid: DEMO_TASKS.payRent } } });
    expect(await server.faults.simulateCloudEdits()).toBe(1);
    server.faults.setOnline(true);
    await device.sync();
    expect(kindsOf('task')).toEqual(['fields']);
  });

  it('without pending changes, edits that merge', async () => {
    expect(await server.faults.simulateCloudEdits()).toBe(2);
    await device.sync({ full: true });
    expect(conflicts()).toEqual([]);
  });
});
