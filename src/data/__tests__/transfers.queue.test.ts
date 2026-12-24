import { createTodoIcs, moveWithinParent, parseTodo, reparent, updateTask } from '../../model';
import { AccountStore } from '../accountStore';
import { MemoryListCollections } from '../demo/collections';
import { HttpError } from '../errors';
import { MemoryKeyValueStore } from '../local';
import { MemoryTodoStore } from '../memoryStore';
import { ConflictCenter, conflictId } from '../sync/conflicts';
import { ManualConnectivity } from '../sync/connectivity';
import { MemorySyncStore } from '../sync/store';
import { transferId, transferKey } from '../transfers';
import { listEntry, instrument } from './helpers/caldav';
import { A, B, NOW, OFFLINE, RO, serverTree, setup, task, TRIP_IN_B } from './helpers/account';

/**
 * C6: moves between lists made offline are queued (decision 9 in docs/conflicts.md). The subtree
 * shows at the end of the target at once, dimmed and locked, and the queue runs later (`runQueued`,
 * FIFO).
 */

const C = 'memory://test/errands/';
const LOCKED = 'This reminder is still moving. You can edit it once it has synced.';
const SUBTREE = ['trip', 'hotel', 'prices', 'bags'];
const owner = (from: string, uid: string, to: string) => ({ kind: 'transfer' as const, id: transferId(from, uid, to) });

function queueSetup() {
  const records = new MemorySyncStore();
  const conflicts = new ConflictCenter(new MemorySyncStore(), () => NOW);
  const network = new ManualConnectivity(true);
  const log = jest.fn();
  const s = setup({ options: { records, conflicts, connectivity: network }, log });
  s.todos.addList(C);
  s.setLists([
    listEntry(B, 'Work', { order: 2 }),
    listEntry(A, 'Home', { order: 1 }),
    listEntry(RO, 'Shared', { readOnly: true, order: 3 }),
    listEntry(C, 'Errands', { order: 4 }),
  ]);
  const offline = () => {
    network.set(false);
    s.todos.failWhen = () => OFFLINE();
    s.failLists(OFFLINE());
  };
  const online = () => {
    network.set(true);
    s.todos.failWhen = undefined;
    s.failLists(undefined);
  };
  const reopen = () =>
    new AccountStore({ todos: s.todos, lists: s.lists, local: s.local, records, conflicts, connectivity: network, now: () => NOW });
  return { ...s, records, conflicts, network, offline, online, reopen, log };
}

const letter = (url: string) => (url === A ? 'A' : url === B ? 'B' : url === C ? 'C' : 'R');
const view = (store: AccountStore) =>
  store.getSnapshot().tasks.map((t) => `${letter(t.listUrl)}:${t.task.title}${t.moving ? ' (moving)' : ''}`);
const queued = (records: MemorySyncStore) => records.scan<{ state: string; to: string }>('transfer/');

const TRIP_MOVING_IN = (l: string) => [
  `${l}:Plan trip (moving)`,
  `${l}:Book hotel (moving)`,
  `${l}:Compare prices (moving)`,
  `${l}:Pack bags (moving)`,
];

async function queuedTrip(to = B) {
  const s = queueSetup();
  await s.store.refresh();
  s.offline();
  s.todos.calls.length = 0;
  const result = await s.store.moveTask(A, 'trip', to);
  return { ...s, result };
}

/** Trip queued to B offline, then Home (its source) deleted; back online. */
async function sourceDeleted() {
  const s = await queuedTrip();
  s.store.collections.remove(A);
  await s.store.flush(); // offline: the delete waits
  // The subtree still shows moving into its target while its list waits to be deleted.
  expect(view(s.store)).toEqual(['B:Report', 'B:Mail', ...TRIP_MOVING_IN('B'), 'R:Shared']);
  s.online();
  return s;
}

describe('Queued moves: offline', () => {
  it('an offline move resolves queued at once: the subtree shows at the end of the target, locked', async () => {
    const { store, todos, records, result } = await queuedTrip();

    expect(result).toEqual({ moved: [], remaining: [], placement: 'queued' });
    expect(todos.calls).toEqual([]);
    expect(view(store)).toEqual(['A:Milk', 'B:Report', 'B:Mail', ...TRIP_MOVING_IN('B'), 'R:Shared']);
    const a = store.controllerFor(A);
    expect(SUBTREE.map((uid) => a.isMoving(uid))).toEqual([true, true, true, true]);
    expect(a.isMoving('milk')).toBe(false);
    expect(await queued(records)).toEqual([
      {
        key: transferKey(A, 'trip', B),
        value: expect.objectContaining({ from: A, to: B, rootUid: 'trip', uids: SUBTREE, state: 'queued' }),
      },
    ]);
    expect(store.pendingCount()).toBe(1);
    expect(store.getSnapshot().notice).toBeUndefined();
  });

  it('a MOVE that fails offline is queued too', async () => {
    const s = queueSetup();
    await s.store.refresh();
    s.network.set(undefined); // not known: the attempt finds out
    s.todos.failWhen = () => OFFLINE();
    s.todos.calls.length = 0;

    expect(await s.store.moveTask(A, 'trip', B)).toEqual({ moved: [], remaining: [], placement: 'queued' });
    expect(s.todos.calls).toEqual(['MOVE trip.ics']);
    expect(s.store.controllerFor(A).isMoving('hotel')).toBe(true);
    expect((await queued(s.records)).map((r) => r.value.state)).toEqual(['queued']);
    expect(view(s.store)).toEqual(['A:Milk', 'B:Report', 'B:Mail', ...TRIP_MOVING_IN('B'), 'R:Shared']);
    expect(s.store.getSnapshot().notice).toBeUndefined();
  });

  it('a subtask moved offline shows as a top-level task at the end of the target', async () => {
    const s = queueSetup();
    await s.store.refresh();
    s.offline();
    expect((await s.store.moveTask(A, 'hotel', B)).placement).toBe('queued');
    expect(view(s.store)).toEqual([
      'A:Plan trip',
      'A:Pack bags',
      'A:Milk',
      'B:Report',
      'B:Mail',
      'B:Book hotel (moving)',
      'B:Compare prices (moving)',
      'R:Shared',
    ]);
    const arriving = s.store.getSnapshot().tasks.filter((t) => t.moving).map((t) => t.task);
    expect(arriving.map((t) => t.parentUid)).toEqual([undefined, 'hotel']);
    // The list keeps the task as it is: the view only shows where it goes.
    expect(s.store.controllerFor(A).getSnapshot().ui.tasks.hotel.parentUid).toBe('trip');
    expect(s.store.dispatch(A, { type: 'rename', uid: 'trip', title: 'Plan a trip' })).toBe(true);
  });

  it('offline part-way: the rest is queued and the queue finishes it', async () => {
    const s = queueSetup();
    await s.store.refresh();
    s.network.set(undefined);
    let offline = false;
    s.todos.failWhen = (call) => {
      if (call === 'MOVE prices.ics') offline = true;
      return offline ? OFFLINE() : false;
    };

    expect(await s.store.moveTask(A, 'trip', B)).toEqual({ moved: ['trip', 'hotel'], remaining: [], placement: 'queued' });
    expect(view(s.store)).toEqual([
      'A:Milk',
      'B:Report',
      'B:Plan trip',
      'B:Book hotel',
      'B:Mail',
      'B:Compare prices (moving)',
      'B:Pack bags (moving)',
      'R:Shared',
    ]);
    expect(s.store.getSnapshot().notice).toBeUndefined();

    s.online();
    await s.store.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
    expect(await serverTree(s.todos, A)).toEqual(['Milk']);
    expect(await queued(s.records)).toEqual([]);
    expect(s.store.pendingCount()).toBe(0);
  });

  it('edits, deletes and completion of the moving subtree are refused; both lists stay editable otherwise', async () => {
    const { store } = await queuedTrip();
    const a = store.controllerFor(A);

    expect(store.dispatch(A, { type: 'rename', uid: 'hotel', title: 'Book a hotel' })).toBe(false);
    expect(a.getSnapshot().notice).toBe(LOCKED);
    a.clearNotice();
    expect(store.dispatch(A, { type: 'setCompleted', uid: 'trip', completed: true, nowIso: NOW.toISOString() })).toBe(false);
    a.clearNotice();
    expect(a.deleteTasks(['prices'], 'user')).toBe(false);
    a.clearNotice();
    // From a smart list the row belongs to the target: that list says it is still moving.
    expect(store.dispatch(B, { type: 'rename', uid: 'trip', title: 'Plan a trip' })).toBe(false);
    expect(store.controllerFor(B).getSnapshot().notice).toBe(LOCKED);
    store.controllerFor(B).clearNotice();
    expect(a.getSnapshot().ui.tasks.hotel.title).toBe('Book hotel');

    expect(store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat milk' })).toBe(true);
    expect(store.dispatch(B, { type: 'rename', uid: 'report', title: 'Report v2' })).toBe(true);
    expect(store.controllerFor(B).getSnapshot().notice).toBeUndefined();
  });

  it('renaming a tag everywhere renames it in the moving subtree too: sent before the move', async () => {
    const s = await queuedTrip();
    const tasks = s.store.controllerFor(A).getSnapshot().ui.tasks;
    s.store.dispatch(A, { type: 'setTasks', tasks: updateTask(tasks, 'milk', { tags: ['travel'] }) });
    const result = await s.store.editTag('travel', 'trips');
    expect([result.changed, result.skippedReadOnly]).toEqual([2, 0]);
    const now = s.store.controllerFor(A).getSnapshot().ui.tasks;
    expect([now.milk.tags, now.trip.tags]).toEqual([['trips'], ['trips']]);
    expect(s.store.getSnapshot().tasks.find((t) => t.task.uid === 'trip')).toMatchObject({ listUrl: B, moving: true });

    s.online();
    s.todos.calls.length = 0;
    await s.store.runQueued();
    expect(s.todos.calls.indexOf('PUT trip.ics')).toBeLessThan(s.todos.calls.indexOf('MOVE trip.ics'));
    expect(parseTodo(s.todos.icsOf('trip', B)!)!.task.tags).toEqual(['trips']);
  });

  it('moving a subtask of a queued move on its own is refused', async () => {
    const { store } = await queuedTrip();
    expect(await store.moveTask(A, 'hotel', C)).toEqual({
      moved: [],
      remaining: [],
      placement: 'none',
      failed: { message: LOCKED },
    });
  });

  it('a restart keeps the queue: the subtree is still locked and the queue runs online', async () => {
    const s = await queuedTrip();
    s.store.dispose();
    s.online();
    const again = s.reopen();
    await again.refresh();
    expect(view(again)).toEqual(['A:Milk', 'B:Report', 'B:Mail', ...TRIP_MOVING_IN('B'), 'R:Shared']);
    expect(again.controllerFor(A).isMoving('trip')).toBe(true);
    expect(again.pendingCount()).toBe(1);

    await again.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
    expect(await serverTree(s.todos, A)).toEqual(['Milk']);
    expect(await queued(s.records)).toEqual([]);
    expect(again.pendingCount()).toBe(0);
  });
});

describe('Queued moves: edits around the moving subtree', () => {
  async function queuedHotel() {
    const s = queueSetup();
    await s.store.refresh();
    s.offline();
    expect((await s.store.moveTask(A, 'hotel', B)).placement).toBe('queued');
    return s;
  }
  const now = NOW.toISOString();

  it('completing the parent of a queued subtask completes the rest; the subtask stays as it is', async () => {
    const s = await queuedHotel();
    expect(s.store.dispatch(A, { type: 'setCompleted', uid: 'trip', completed: true, nowIso: now })).toBe(true);
    const tasks = s.store.controllerFor(A).getSnapshot().ui.tasks;
    expect([tasks.trip.completed, tasks.hotel.completed, tasks.prices.completed]).toEqual([true, false, false]);

    s.online();
    await s.store.flush();
    await s.store.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(['Report', 'Mail', 'Book hotel', '  Compare prices']);
    const moved = s.store.controllerFor(B).getSnapshot().ui.tasks;
    expect([moved.hotel.completed, moved.prices.completed]).toEqual([false, false]);
    expect(s.store.controllerFor(A).getSnapshot().ui.tasks.trip.completed).toBe(true);
  });

  it('deleting the parent of a queued subtask deletes the rest; the subtask still moves', async () => {
    const s = await queuedHotel();
    expect(s.store.dispatch(A, { type: 'delete', uid: 'trip' })).toBe(true);
    expect(Object.keys(s.store.controllerFor(A).getSnapshot().ui.tasks).sort()).toEqual(['hotel', 'milk', 'prices']);
    expect(view(s.store)).toEqual(['A:Milk', 'B:Report', 'B:Mail', 'B:Book hotel (moving)', 'B:Compare prices (moving)', 'R:Shared']);

    s.online();
    await s.store.flush();
    await s.store.runQueued();
    expect(await serverTree(s.todos, A)).toEqual(['Milk']);
    expect(await serverTree(s.todos, B)).toEqual(['Report', 'Mail', 'Book hotel', '  Compare prices']);
  });

  it('deleting a selection with a moving task in it deletes the rest', async () => {
    const s = await queuedHotel();
    const a = s.store.controllerFor(A);
    expect(a.deleteTasks(['prices', 'milk'], 'user')).toBe(true);
    expect(Object.keys(a.getSnapshot().ui.tasks).sort()).toEqual(['bags', 'hotel', 'prices', 'trip']);
    expect(a.getSnapshot().notice).toBe(LOCKED);
  });

  it('a reorder that renumbers a hidden moving sibling goes through; the moving task keeps its place', async () => {
    const s = queueSetup();
    s.todos.seed('eggs', createTodoIcs(task('eggs', 'Eggs', 4096), NOW));
    await s.store.refresh();
    const a = s.store.controllerFor(A);
    // No room between the top-level tasks: a reorder renumbers them.
    let tasks = a.getSnapshot().ui.tasks;
    for (const [uid, sortOrder] of [['trip', 1], ['milk', 2], ['eggs', 3]] as const) tasks = { ...tasks, [uid]: { ...tasks[uid], sortOrder } };
    expect(a.dispatch({ type: 'setTasks', tasks })).toBe(true);
    await s.store.flush();
    s.offline();
    expect((await s.store.moveTask(A, 'milk', B)).placement).toBe('queued');

    const before = a.getSnapshot().ui.tasks;
    const reordered = moveWithinParent(before, 'eggs', 1); // under trip, as the screen shows it
    expect(reordered.milk.sortOrder).not.toBe(before.milk.sortOrder);
    expect(a.dispatch({ type: 'setTasks', tasks: reordered })).toBe(true);
    const after = a.getSnapshot().ui.tasks;
    expect(after.eggs.sortOrder).toBe(reordered.eggs.sortOrder);
    expect(after.milk).toBe(before.milk);
    expect(a.getSnapshot().notice).toBeUndefined();
  });

  it('putting a task under a moving one is refused', async () => {
    const s = await queuedHotel();
    const a = s.store.controllerFor(A);
    const tasks = a.getSnapshot().ui.tasks;
    expect(a.dispatch({ type: 'setTasks', tasks: reparent(tasks, 'milk', 'hotel', 1) })).toBe(false);
    expect(a.getSnapshot().notice).toBe(LOCKED);
    expect(a.getSnapshot().ui.tasks.milk.parentUid).toBeUndefined();
  });
});

describe('Queued moves: running the queue', () => {
  it('sends the subtree\'s field edits first, then the MOVEs, then the placement', async () => {
    const s = queueSetup();
    await s.store.refresh();
    s.offline();
    s.store.dispatch(A, { type: 'rename', uid: 'hotel', title: 'Book a hotel' });
    await s.store.flush(); // fails offline: stays dirty
    expect((await s.store.moveTask(A, 'trip', B)).placement).toBe('queued');

    s.online();
    s.todos.calls.length = 0;
    await s.store.runQueued();

    const calls = s.todos.calls;
    expect(calls.indexOf('PUT hotel.ics')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('PUT hotel.ics')).toBeLessThan(calls.indexOf('MOVE trip.ics'));
    expect(calls.slice(calls.indexOf('MOVE trip.ics'))).toEqual([
      'MOVE trip.ics',
      'MOVE hotel.ics',
      'MOVE prices.ics',
      'MOVE bags.ics',
      'PUT trip.ics',
    ]);
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B.map((t) => t.replace('Book hotel', 'Book a hotel')));
    expect(await serverTree(s.todos, A)).toEqual(['Milk']);
    expect(view(s.store)).toEqual([
      'A:Milk',
      'B:Report',
      'B:Mail',
      'B:Plan trip',
      'B:Book a hotel',
      'B:Compare prices',
      'B:Pack bags',
      'R:Shared',
    ]);
    expect(await queued(s.records)).toEqual([]);
    expect(s.store.pendingCount()).toBe(0);
    expect(s.store.getSnapshot().notice).toBeUndefined();
  });

  it('runs queued moves in the order they were made', async () => {
    const s = await queuedTrip();
    expect((await s.store.moveTask(A, 'milk', C)).placement).toBe('queued');
    s.online();
    s.todos.calls.length = 0;
    await s.store.runQueued();
    const moves = s.todos.calls.filter((c) => c.startsWith('MOVE'));
    expect(moves).toEqual(['MOVE trip.ics', 'MOVE hotel.ics', 'MOVE prices.ics', 'MOVE bags.ics', 'MOVE milk.ics']);
    expect(await serverTree(s.todos, C)).toEqual(['Milk']);
  });

  it('stays queued while still offline', async () => {
    const s = await queuedTrip();
    s.network.set(undefined);
    await s.store.runQueued();
    expect((await queued(s.records)).map((r) => r.value.state)).toEqual(['queued']);
    expect(s.store.controllerFor(A).isMoving('trip')).toBe(true);
    expect(s.store.getSnapshot().notice).toBeUndefined();
    s.online();
    await s.store.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
  });

  it('#21: an edit made in the cloud meanwhile is merged with the local one, then moved', async () => {
    const s = queueSetup();
    await s.store.refresh();
    s.offline();
    const tasks = s.store.controllerFor(A).getSnapshot().ui.tasks;
    s.store.dispatch(A, { type: 'setTasks', tasks: updateTask(tasks, 'trip', { notes: 'Bring passports' }) });
    expect((await s.store.moveTask(A, 'trip', B)).placement).toBe('queued');
    s.online();
    s.todos.tamper(`${A}trip.ics`, (ics) => ics.replace('SUMMARY:Plan trip', 'SUMMARY:Plan the trip'));

    await s.store.runQueued();

    const trip = parseTodo(s.todos.icsOf('trip', B)!)!.task;
    expect(trip).toMatchObject({ title: 'Plan the trip', notes: 'Bring passports' });
    expect(trip.parentUid).toBeUndefined();
    expect(s.todos.icsOf('trip', A)).toBeUndefined();
    expect(s.conflicts.getSnapshot().conflicts).toEqual([]);
  });

  it('#23: subtasks the cloud added or removed meanwhile: the current subtree moves', async () => {
    const s = await queuedTrip();
    s.online();
    s.todos.objects.delete(`${A}prices.ics`);
    s.todos.seed('passport', createTodoIcs(task('passport', 'Passport', 512, { parentUid: 'trip' }), NOW), A);

    await s.store.runQueued();

    expect(await serverTree(s.todos, B)).toEqual(['Report', 'Mail', 'Plan trip', '  Passport', '  Book hotel', '  Pack bags']);
    expect(await serverTree(s.todos, A)).toEqual(['Milk']);
    expect(await queued(s.records)).toEqual([]);
  });
});

describe('Queued moves: #22 conflicts', () => {
  async function movedInCloud() {
    const s = await queuedTrip();
    s.online();
    for (const uid of SUBTREE) {
      const url = `${A}${uid}.ics`;
      await s.todos.moveTodo({ url, etag: s.todos.objects.get(url)!.etag }, C);
    }
    await s.store.refresh(); // the scheduler reads every list before the queue runs
    await s.store.runQueued();
    return s;
  }

  it('the cloud moved the task to another list: moveClash with "move to my target" and "cloud"', async () => {
    const s = await movedInCloud();
    const id = conflictId(owner(A, 'trip', B), 'trip', 'moveClash');
    expect(s.conflicts.getSnapshot().conflicts).toEqual([
      expect.objectContaining({
        id,
        kind: 'moveClash',
        object: { type: 'task', key: 'trip', title: 'Plan trip', where: 'Errands' },
        options: [
          { id: 'mine', label: 'Move to Work' },
          { id: 'cloud', label: 'Keep in Errands' },
        ],
      }),
    ]);
    expect(await serverTree(s.todos, B)).toEqual(['Report', 'Mail']);
    expect(s.store.pendingCount()).toBe(1); // still waiting for the choice

    await s.conflicts.resolve(id, { kind: 'option', option: 'mine' });

    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
    expect(await serverTree(s.todos, C)).toEqual([]);
    expect(await queued(s.records)).toEqual([]);
    expect(s.conflicts.getSnapshot().conflicts).toEqual([]);
    expect(s.store.pendingCount()).toBe(0);
  });

  it('moveClash, cloud: the task stays where the cloud put it and the move is forgotten', async () => {
    const s = await movedInCloud();
    const id = conflictId(owner(A, 'trip', B), 'trip', 'moveClash');
    await s.conflicts.resolve(id, { kind: 'option', option: 'cloud' });
    expect(await serverTree(s.todos, C)).toEqual(['Plan trip', '  Book hotel', '    Compare prices', '  Pack bags']);
    expect(await queued(s.records)).toEqual([]);
    expect(s.store.controllerFor(A).isMoving('trip')).toBe(false);
    expect(s.store.pendingCount()).toBe(0);
  });

  it('a task the cloud already moved to the same target merges automatically: placed there, nothing asked', async () => {
    const s = await queuedTrip();
    s.online();
    for (const uid of SUBTREE) {
      const url = `${A}${uid}.ics`;
      await s.todos.moveTodo({ url, etag: s.todos.objects.get(url)!.etag }, B);
    }
    await s.store.refresh();
    s.todos.calls.length = 0;
    await s.store.runQueued();
    expect(s.todos.calls.filter((c) => c.startsWith('MOVE'))).toEqual([]);
    expect(s.conflicts.getSnapshot().conflicts).toEqual([]);
    expect(await queued(s.records)).toEqual([]);
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
    expect(view(s.store)).toEqual(['A:Milk', 'B:Report', 'B:Mail', 'B:Plan trip', 'B:Book hotel', 'B:Compare prices', 'B:Pack bags', 'R:Shared']);
    expect(s.store.pendingCount()).toBe(0);
  });

  it('a task missing from both lists waits while another list could not be read (the task may be there)', async () => {
    const s = await queuedTrip();
    s.online();
    for (const uid of SUBTREE) {
      const url = `${A}${uid}.ics`;
      await s.todos.moveTodo({ url, etag: s.todos.objects.get(url)!.etag }, C);
    }
    s.todos.failWhen = (call) => call === 'REPORT' && s.todos.reports.at(-1) === C && new HttpError('Server error', 503);
    await s.store.refresh();
    await s.store.runQueued();
    expect(s.conflicts.getSnapshot().conflicts).toEqual([]);
    expect((await queued(s.records)).map((r) => r.value)).toEqual([expect.not.objectContaining({ held: expect.anything() })]);

    s.todos.failWhen = undefined;
    await s.store.runQueued(); // reads that list first
    expect(s.conflicts.getSnapshot().conflicts.map((c) => c.id)).toEqual([conflictId(owner(A, 'trip', B), 'trip', 'moveClash')]);
  });

  async function deletedInCloud() {
    const s = await queuedTrip();
    s.online();
    for (const uid of SUBTREE) s.todos.objects.delete(`${A}${uid}.ics`);
    await s.store.runQueued();
    return s;
  }

  it('the cloud deleted the task: editedDeleted; Accept Deletion forgets the move', async () => {
    const s = await deletedInCloud();
    const id = conflictId(owner(A, 'trip', B), 'trip', 'editedDeleted');
    expect(s.conflicts.getSnapshot().conflicts).toEqual([
      expect.objectContaining({
        id,
        kind: 'editedDeleted',
        object: { type: 'task', key: 'trip', title: 'Plan trip', where: 'Work' },
        options: [
          { id: 'restore', label: 'Restore with My Edits' },
          { id: 'accept', label: 'Accept Deletion' },
        ],
      }),
    ]);
    await s.conflicts.resolve(id, { kind: 'option', option: 'accept' });
    expect(await queued(s.records)).toEqual([]);
    expect(await serverTree(s.todos, B)).toEqual(['Report', 'Mail']);
    expect(view(s.store)).toEqual(['A:Milk', 'B:Report', 'B:Mail', 'R:Shared']);
    expect(s.store.pendingCount()).toBe(0);
  });

  it('editedDeleted, Restore with My Edits: the subtree is created again in the target', async () => {
    const s = await deletedInCloud();
    const id = conflictId(owner(A, 'trip', B), 'trip', 'editedDeleted');
    await s.conflicts.resolve(id, { kind: 'option', option: 'restore' });
    await s.store.flush();
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
    expect(await queued(s.records)).toEqual([]);
    expect(s.store.pendingCount()).toBe(0);
  });
});

describe('Queued moves: the source list asks first', () => {
  it('a queued root edited here and deleted in the cloud is asked about once, by its list', async () => {
    const s = queueSetup();
    await s.store.refresh();
    s.offline();
    expect(s.store.dispatch(A, { type: 'rename', uid: 'trip', title: 'Plan a trip' })).toBe(true);
    expect((await s.store.moveTask(A, 'trip', B)).placement).toBe('queued');
    s.online();
    for (const uid of SUBTREE) s.todos.objects.delete(`${A}${uid}.ics`);
    await s.store.refresh();
    await s.store.flush();
    await s.store.runQueued();
    const listConflict = conflictId({ kind: 'list', url: A }, 'trip', 'editedDeleted');
    expect(s.conflicts.getSnapshot().conflicts.map((c) => c.id)).toEqual([listConflict]);

    await s.conflicts.resolve(listConflict, { kind: 'option', option: 'accept' });
    await s.store.flush();
    await s.store.runQueued();
    expect(s.conflicts.getSnapshot().conflicts).toEqual([]);
    expect(await queued(s.records)).toEqual([]);
    expect(s.store.pendingCount()).toBe(0);
    expect(view(s.store)).toEqual(['A:Milk', 'B:Report', 'B:Mail', 'R:Shared']);
  });
});

describe('Queued moves: moving again', () => {
  it('moving the queued subtree again retargets the record; moving it back cancels it', async () => {
    const { store, todos, records } = await queuedTrip();

    expect(await store.moveTask(B, 'trip', C)).toEqual({ moved: [], remaining: [], placement: 'queued' });
    expect(await queued(records)).toEqual([
      { key: transferKey(A, 'trip', C), value: expect.objectContaining({ from: A, to: C, state: 'queued' }) },
    ]);
    expect(view(store)).toEqual(['A:Milk', 'B:Report', 'B:Mail', 'R:Shared', ...TRIP_MOVING_IN('C')]);

    expect(await store.moveTask(C, 'trip', A)).toEqual({ moved: [], remaining: [], placement: 'done' });
    expect(await queued(records)).toEqual([]);
    expect(store.controllerFor(A).isMoving('trip')).toBe(false);
    expect(view(store)).toEqual([
      'A:Plan trip',
      'A:Book hotel',
      'A:Compare prices',
      'A:Pack bags',
      'A:Milk',
      'B:Report',
      'B:Mail',
      'R:Shared',
    ]);
    expect(store.pendingCount()).toBe(0);
    expect(todos.calls).toEqual([]);
  });

  it('moving it again to its own target changes nothing', async () => {
    const { store, records } = await queuedTrip();
    expect((await store.moveTask(B, 'trip', B)).placement).toBe('none');
    expect((await store.moveTask(A, 'trip', B)).placement).toBe('queued');
    expect(await queued(records)).toHaveLength(1);
  });

  it('retargeting to a read-only list is refused and keeps the queued move', async () => {
    const { store, records } = await queuedTrip();
    expect((await store.moveTask(B, 'trip', RO)).failed?.message).toBe('This list is read-only.');
    expect((await queued(records)).map((r) => r.value.to)).toEqual([B]);
  });
});

describe('Queued moves: lists that go or move', () => {
  it('deleting the source list of a queued move: its delete waits until the move has landed', async () => {
    const s = await sourceDeleted();
    await s.store.refresh(); // sends the lists' own changes first: not this delete yet
    expect(s.lists.deleted).toEqual([]);
    expect(s.store.collections.has(A)).toBe(true);

    await s.store.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
    expect(s.lists.deleted).toEqual([A]);
    expect(s.store.collections.has(A)).toBe(false);
    expect(await queued(s.records)).toEqual([]);
    expect(view(s.store)).toEqual(['B:Report', 'B:Mail', 'B:Plan trip', 'B:Book hotel', 'B:Compare prices', 'B:Pack bags', 'R:Shared']);
  });

  it('a move out of a deleted list sends the subtree\'s pending edits first', async () => {
    const s = queueSetup();
    await s.store.refresh();
    s.offline();
    s.store.dispatch(A, { type: 'rename', uid: 'hotel', title: 'Book a hotel' });
    expect((await s.store.moveTask(A, 'trip', B)).placement).toBe('queued');
    s.store.collections.remove(A);
    await s.store.flush();
    s.online();
    await s.store.refresh();
    await s.store.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B.map((t) => t.replace('Book hotel', 'Book a hotel')));
    expect(s.lists.deleted).toEqual([A]);
  });

  it('a move that fails on server trouble stays queued, and so does the delete of its source', async () => {
    const s = await sourceDeleted();
    await s.store.refresh();
    s.todos.failNext = (call) => call === 'MOVE trip.ics' && new HttpError('Server error', 503);
    await s.store.runQueued();
    expect(s.lists.deleted).toEqual([]);
    expect((await queued(s.records)).map((r) => r.value.state)).toEqual(['queued']);
    expect(await serverTree(s.todos, A)).toContain('Plan trip');

    await s.store.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
    expect(s.lists.deleted).toEqual([A]);
  });

  it('a move held on a conflict keeps the delete of its source waiting until it is resolved', async () => {
    const s = await sourceDeleted();
    for (const uid of SUBTREE) {
      const url = `${A}${uid}.ics`;
      await s.todos.moveTodo({ url, etag: s.todos.objects.get(url)!.etag }, C);
    }
    await s.store.refresh();
    await s.store.runQueued();
    const id = conflictId(owner(A, 'trip', B), 'trip', 'moveClash');
    expect(s.conflicts.getSnapshot().conflicts.map((c) => c.id)).toEqual([id]);
    expect(s.lists.deleted).toEqual([]);

    await s.conflicts.resolve(id, { kind: 'option', option: 'mine' });
    await s.store.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
    expect(s.lists.deleted).toEqual([A]);
  });

  it('forgetting the target list drops the queued move and unlocks the subtree', async () => {
    const s = await queuedTrip(C);
    s.online();
    s.setLists([listEntry(B, 'Work', { order: 2 }), listEntry(A, 'Home', { order: 1 }), listEntry(RO, 'Shared', { readOnly: true, order: 3 })]);
    await s.store.refresh();
    await s.store.collections.settled();
    await s.store.runQueued();
    expect(await queued(s.records)).toEqual([]);
    expect(s.store.controllerFor(A).isMoving('trip')).toBe(false);
    expect(view(s.store)).toEqual([
      'A:Plan trip',
      'A:Book hotel',
      'A:Compare prices',
      'A:Pack bags',
      'A:Milk',
      'B:Report',
      'B:Mail',
      'R:Shared',
    ]);
    expect(s.store.pendingCount()).toBe(0);
  });

  const WORK = 'memory://demo/work/';
  const HOME = 'memory://demo/home/';

  /** A list created offline (its create not sent yet) that Report was moved to, queued. */
  async function createdOffline() {
    const todos = instrument(new MemoryTodoStore(WORK, [HOME]));
    todos.seed('report', createTodoIcs(task('report', 'Report', 1), NOW), WORK);
    class Lists extends MemoryListCollections {
      offline = false;
      refuseCreate = false;
      override async listTaskLists() {
        if (this.offline) throw OFFLINE();
        return super.listTaskLists();
      }
      override async createList(...args: Parameters<MemoryListCollections['createList']>) {
        if (this.offline) throw OFFLINE();
        if (this.refuseCreate) {
          this.refuseCreate = false;
          throw new HttpError('taken', 409);
        }
        return super.createList(...args);
      }
    }
    const lists = new Lists(
      [
        { url: WORK, displayName: 'Work', readOnly: false, order: 1 },
        { url: HOME, displayName: 'Home', readOnly: false, order: 2 },
      ],
      (url) => todos.addList(url)
    );
    const records = new MemorySyncStore();
    const conflicts = new ConflictCenter(new MemorySyncStore(), () => NOW);
    const network = new ManualConnectivity(true);
    const store = new AccountStore({
      todos,
      lists,
      local: new MemoryKeyValueStore(),
      records,
      conflicts,
      connectivity: network,
      now: () => NOW,
    });
    await store.refresh();
    lists.offline = true;
    network.set(false);
    const url = store.collections.create({ displayName: 'Trip', color: '#34C759' });
    expect((await store.moveTask(WORK, 'report', url)).placement).toBe('queued');

    return { todos, lists, records, conflicts, network, store, url };
  }

  it('a list created offline that gets another URL takes its queued moves along', async () => {
    const { todos, lists, records, network, store, url } = await createdOffline();
    lists.offline = false;
    lists.refuseCreate = true;
    network.set(true);
    await store.sync();
    const moved = store.getSnapshot().lists.find((l) => l.displayName === 'Trip')!.url;
    expect(moved).not.toBe(url);
    expect((await queued(records)).map((r) => r.value.to)).toEqual([moved]);

    await store.runQueued();
    expect(todos.icsOf('report', moved)).toContain('SUMMARY:Report');
    expect(await queued(records)).toEqual([]);
  });

  it('a held queued move that follows its list to another URL is held no more: the queue looks again', async () => {
    const { todos, lists, records, conflicts, network, store, url } = await createdOffline();
    store.dispose();
    // Held on the cloud's deletion, with its conflict.
    const key = transferKey(WORK, 'report', url);
    await records.batch([{ key, value: { ...(await records.get<object>(key)), held: { kind: 'editedDeleted' } } }]);
    const transfer = owner(WORK, 'report', url);
    await conflicts.record({
      id: conflictId(transfer, 'report', 'editedDeleted'),
      owner: transfer,
      object: { type: 'task', key: 'report', title: 'Report', where: 'Trip' },
      kind: 'editedDeleted',
      options: [],
    });
    const again = new AccountStore({ todos, lists, local: new MemoryKeyValueStore(), records, conflicts, connectivity: network, now: () => NOW });
    lists.offline = false;
    lists.refuseCreate = true;
    network.set(true);
    await again.sync();
    const moved = again.getSnapshot().lists.find((l) => l.displayName === 'Trip')!.url;
    expect((await queued(records)).map((r) => r.value)).toEqual([
      expect.not.objectContaining({ held: expect.anything() }),
    ]);
    expect(conflicts.getSnapshot().conflicts).toEqual([]);

    await again.runQueued();
    expect(todos.icsOf('report', moved)).toContain('SUMMARY:Report');
    expect(await queued(records)).toEqual([]);
  });

  it('a queued move stored as held without its conflict is held no more after a restart', async () => {
    const s = await queuedTrip();
    s.store.dispose();
    const key = transferKey(A, 'trip', B);
    await s.records.batch([{ key, value: { ...(await s.records.get<object>(key)), held: { kind: 'moveClash', list: C } } }]);
    s.online();
    const again = s.reopen();
    await again.refresh();
    expect((await queued(s.records)).map((r) => r.value)).toEqual([expect.not.objectContaining({ held: expect.anything() })]);
    await again.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
  });
});

describe('Queued moves: refusals and failures that last', () => {
  const FORBIDDEN = () => new HttpError('Forbidden', 403);
  const BUSY = () => new HttpError('Server error', 503);
  const ids = (s: { conflicts: ConflictCenter }) => s.conflicts.getSnapshot().conflicts.map((c) => c.id);
  const optionsOf = (s: { conflicts: ConflictCenter }) => s.conflicts.getSnapshot().conflicts.map((c) => c.options?.map((o) => o.id));
  const trip = (kind: Parameters<typeof conflictId>[2]) => conflictId(owner(A, 'trip', B), 'trip', kind);

  it('a refused queued move ends with a notice; the subtree stays in its list', async () => {
    const s = await queuedTrip();
    s.online();
    s.todos.failWhen = (call) => call === 'MOVE trip.ics' && FORBIDDEN();
    await s.store.runQueued();
    expect(await queued(s.records)).toEqual([]);
    expect(s.store.getSnapshot().notice).toContain('HTTP 403');
    expect(s.store.controllerFor(A).isMoving('trip')).toBe(false);
    expect(await serverTree(s.todos, A)).toContain('Plan trip');
  });

  it('a refused move out of a list waiting to be deleted holds the delete: Keep List keeps the list and the subtree', async () => {
    const s = await sourceDeleted();
    await s.store.refresh();
    s.todos.failWhen = (call) => call === 'MOVE trip.ics' && FORBIDDEN();
    await s.store.runQueued();
    expect(s.lists.deleted).toEqual([]);
    expect(ids(s)).toEqual([trip('containerDeleteChanged')]);
    expect(optionsOf(s)).toEqual([['keep', 'delete']]);

    await s.conflicts.resolve(trip('containerDeleteChanged'), { kind: 'option', option: 'keep' });
    await s.store.runQueued();
    expect(s.lists.deleted).toEqual([]);
    expect(s.store.isBrowseable(A)).toBe(true);
    expect(s.store.controllerFor(A).isMoving('trip')).toBe(false);
    expect(await queued(s.records)).toEqual([]);
    expect(view(s.store)).toEqual([
      'A:Plan trip',
      'A:Book hotel',
      'A:Compare prices',
      'A:Pack bags',
      'A:Milk',
      'B:Report',
      'B:Mail',
      'R:Shared',
    ]);
  });

  it('… Delete Anyway drops the move and lets the delete go out', async () => {
    const s = await sourceDeleted();
    await s.store.refresh();
    s.todos.failWhen = (call) => call === 'MOVE trip.ics' && FORBIDDEN();
    await s.store.runQueued();
    await s.conflicts.resolve(trip('containerDeleteChanged'), { kind: 'option', option: 'delete' });
    await s.store.runQueued();
    expect(s.lists.deleted).toEqual([A]);
    expect(await queued(s.records)).toEqual([]);
    expect(ids(s)).toEqual([]);
  });

  it('server trouble says why; after 5 attempts the move is held: Try Again runs it again', async () => {
    const s = await queuedTrip();
    s.online();
    s.todos.failWhen = (call) => call === 'MOVE trip.ics' && BUSY();
    for (let attempt = 1; attempt < 5; attempt++) {
      await s.store.runQueued();
      expect(s.store.getSnapshot().notice).toContain('HTTP 503');
      s.store.clearNotice();
      expect(ids(s)).toEqual([]);
    }
    await s.store.runQueued();
    expect(ids(s)).toEqual([trip('readOnly')]);
    expect(optionsOf(s)).toEqual([['retry', 'cancel']]);
    expect(s.store.getSnapshot().notice).toContain('HTTP 503');
    await s.store.runQueued(); // held: not tried again
    expect(s.todos.calls.filter((c) => c === 'MOVE trip.ics')).toHaveLength(5);

    s.todos.failWhen = undefined;
    await s.conflicts.resolve(trip('readOnly'), { kind: 'option', option: 'retry' });
    await s.store.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
    expect(await queued(s.records)).toEqual([]);
  });

  it('a move waiting on server trouble stalls the account (the sync backoff retries) until it is held', async () => {
    const s = await queuedTrip();
    expect(s.store.stalled()).toBe(false); // offline: the scheduler waits for the network instead
    s.online();
    s.todos.failWhen = (call) => call === 'MOVE trip.ics' && BUSY();
    for (let attempt = 1; attempt < 5; attempt++) {
      await s.store.runQueued();
      expect(s.store.stalled()).toBe(true);
    }
    await s.store.runQueued();
    expect(ids(s)).toEqual([trip('readOnly')]);
    expect(s.store.stalled()).toBe(false); // held: it waits for the user
    s.todos.failWhen = undefined;
    await s.conflicts.resolve(trip('readOnly'), { kind: 'option', option: 'retry' });
    await s.store.runQueued();
    expect(s.store.stalled()).toBe(false);
  });

  it('a local failure counts too; Cancel Move ends the move and the subtree stays in its list', async () => {
    const s = await queuedTrip();
    s.online();
    s.todos.failWhen = (call) => call === 'MOVE trip.ics' && new Error('local failure');
    for (let attempt = 1; attempt <= 5; attempt++) await s.store.runQueued();
    expect(ids(s)).toEqual([trip('readOnly')]);

    await s.conflicts.resolve(trip('readOnly'), { kind: 'option', option: 'cancel' });
    expect(await queued(s.records)).toEqual([]);
    expect(s.store.controllerFor(A).isMoving('trip')).toBe(false);
    expect(view(s.store)[0]).toBe('A:Plan trip');
  });

  it('lasting server trouble out of a list waiting to be deleted asks with Try Again, Keep List and Delete Anyway', async () => {
    const s = await sourceDeleted();
    await s.store.refresh();
    s.todos.failWhen = (call) => call === 'MOVE trip.ics' && BUSY();
    for (let attempt = 1; attempt <= 5; attempt++) await s.store.runQueued();
    expect(ids(s)).toEqual([trip('containerDeleteChanged')]);
    expect(optionsOf(s)).toEqual([['retry', 'keep', 'delete']]);
    expect(s.lists.deleted).toEqual([]);
  });

  it('a subtree that landed whole is not asked about when only its placement is refused: the delete goes out', async () => {
    const s = await sourceDeleted();
    await s.store.refresh();
    s.todos.failWhen = (call) => call === 'PUT trip.ics' && FORBIDDEN();
    await s.store.runQueued();
    expect(ids(s)).not.toContain(trip('containerDeleteChanged'));
    expect(await queued(s.records)).toEqual([]);
    expect(s.lists.deleted).toEqual([A]);
    expect(await serverTree(s.todos, B)).toEqual(expect.arrayContaining(['Plan trip', '  Book hotel']));
  });

  it('Keep List on one move releases the other moves from that list: they are queued again', async () => {
    const s = await queuedTrip();
    s.network.set(false);
    expect((await s.store.moveTask(A, 'milk', B)).placement).toBe('queued');
    s.store.collections.remove(A);
    await s.store.flush();
    s.online();
    await s.store.refresh();
    s.todos.failWhen = (call) => (call === 'MOVE trip.ics' || call === 'MOVE milk.ics') && FORBIDDEN();
    await s.store.runQueued();
    const milk = conflictId(owner(A, 'milk', B), 'milk', 'containerDeleteChanged');
    expect(ids(s).sort()).toEqual([milk, trip('containerDeleteChanged')].sort());

    await s.conflicts.resolve(trip('containerDeleteChanged'), { kind: 'option', option: 'keep' });
    expect(ids(s)).toEqual([]);
    const [milkRecord, ...others] = (await queued(s.records)).map((r) => r.value as unknown as { rootUid: string; state: string; held?: unknown });
    expect(others).toEqual([]);
    expect([milkRecord.rootUid, milkRecord.state, milkRecord.held]).toEqual(['milk', 'queued', undefined]);
    s.todos.failWhen = undefined;
    await s.store.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(['Report', 'Mail', 'Milk']);
    expect(s.lists.deleted).toEqual([]);
    expect(await serverTree(s.todos, A)).toContain('Plan trip');
  });

  it('Keep List on one move asks again about another that kept failing: Try Again or Cancel Move', async () => {
    const s = await queuedTrip();
    s.network.set(false);
    expect((await s.store.moveTask(A, 'milk', B)).placement).toBe('queued');
    s.store.collections.remove(A);
    await s.store.flush();
    s.online();
    await s.store.refresh();
    s.todos.failWhen = (call) => (call === 'MOVE trip.ics' ? FORBIDDEN() : call === 'MOVE milk.ics' && BUSY());
    for (let attempt = 1; attempt <= 5; attempt++) await s.store.runQueued();
    const milk = (kind: Parameters<typeof conflictId>[2]) => conflictId(owner(A, 'milk', B), 'milk', kind);
    expect(ids(s).sort()).toEqual([milk('containerDeleteChanged'), trip('containerDeleteChanged')].sort());
    expect(s.conflicts.getSnapshot().conflicts.find((c) => c.id === milk('containerDeleteChanged'))!.options!.map((o) => o.id))
      .toEqual(['retry', 'keep', 'delete']);

    await s.conflicts.resolve(trip('containerDeleteChanged'), { kind: 'option', option: 'keep' });
    // The list stays, so only the failures are left to ask about.
    expect(ids(s)).toEqual([milk('readOnly')]);
    expect(optionsOf(s)).toEqual([['retry', 'cancel']]);
    expect(s.store.controllerFor(A).isMoving('milk')).toBe(true);
    s.todos.failWhen = undefined;
    await s.conflicts.resolve(milk('readOnly'), { kind: 'option', option: 'retry' });
    await s.store.runQueued();
    expect(await serverTree(s.todos, B)).toEqual(['Report', 'Mail', 'Milk']);
    expect(s.lists.deleted).toEqual([]);
  });

  it('cancelled requests are not attempts', async () => {
    const s = await queuedTrip();
    s.online();
    s.todos.failWhen = (call) => call === 'MOVE trip.ics' && Object.assign(new Error('aborted'), { name: 'AbortError' });
    for (let attempt = 1; attempt <= 6; attempt++) await s.store.runQueued();
    expect(ids(s)).toEqual([]);
    expect((await queued(s.records)).map((r) => r.value)).toEqual([expect.not.objectContaining({ attempts: expect.anything() })]);
  });

  it('a list that stays unreadable while the task is missing counts too: after 5 runs, Try Again or Cancel Move', async () => {
    const s = await queuedTrip();
    s.online();
    for (const uid of SUBTREE) {
      const url = `${A}${uid}.ics`;
      await s.todos.moveTodo({ url, etag: s.todos.objects.get(url)!.etag }, C);
    }
    s.todos.failWhen = (call) => call === 'REPORT' && s.todos.reports.at(-1) === C && BUSY();
    await s.store.refresh();
    for (let attempt = 1; attempt < 5; attempt++) {
      await s.store.runQueued();
      expect(s.store.getSnapshot().notice).toContain("couldn't be read");
      s.store.clearNotice();
    }
    expect(ids(s)).toEqual([]);
    await s.store.runQueued();
    expect(ids(s)).toEqual([trip('readOnly')]);
  });

  it('list deletes wait until the queued moves could be read; the trouble is shown', async () => {
    const records = new MemorySyncStore();
    const scan = records.scan.bind(records);
    let broken = true;
    jest.spyOn(records, 'scan').mockImplementation(((prefix: string, options?: Parameters<typeof scan>[1]) =>
      broken && prefix === 'transfer/' ? Promise.reject(new Error('disk')) : scan(prefix, options)) as typeof records.scan);
    const s = setup({ options: { records, conflicts: new ConflictCenter(new MemorySyncStore(), () => NOW) } });
    await s.store.refresh();
    expect(s.store.getSnapshot().movesError).toBe("Moves made offline couldn't be read on this device. Deleted lists wait until they can.");
    s.store.collections.remove(A);
    await s.store.flush();
    await s.store.refresh();
    expect(s.lists.deleted).toEqual([]);

    broken = false;
    await s.store.refresh();
    expect(s.store.getSnapshot().movesError).toBeUndefined();
    expect(s.lists.deleted).toEqual([A]);
  });
});

describe('Transfer records: legacy migration (C5 follow-ups)', () => {
  const legacyKey = 'transfer.v1.' + JSON.stringify([A, 'trip', B]);

  /** A partial move without a SyncStore leaves a legacy record (`hotel` onwards still in A). */
  async function legacy() {
    const s = setup();
    await s.store.refresh();
    s.todos.failNext = (call) => call === 'MOVE hotel.ics' && new HttpError('Server error', 503);
    expect((await s.store.moveTask(A, 'trip', B)).placement).toBe('pending');
    s.store.dispose();
    return s;
  }

  it('a SyncStore batch that fails during migration keeps the legacy record; a retry migrates and finishes', async () => {
    const { todos, lists, local } = await legacy();
    class Failing extends MemorySyncStore {
      failTransfer = true;
      override async batch(puts: { key: string; value: unknown }[], deletes?: string[]) {
        if (this.failTransfer && puts.some((p) => p.key.startsWith('transfer/'))) {
          this.failTransfer = false;
          throw new Error('disk full');
        }
        return super.batch(puts, deletes);
      }
    }
    const records = new Failing();
    const store = new AccountStore({ todos, lists, local, records });
    await store.refresh();
    await expect(store.moveTask(A, 'trip', B)).rejects.toThrow('disk full');
    expect(await local.get(legacyKey)).not.toBeNull();
    expect(await records.scan('transfer/')).toEqual([]);

    expect(await store.moveTask(A, 'trip', B)).toEqual({ moved: ['hotel', 'prices', 'bags'], remaining: [], placement: 'done' });
    expect(await local.get(legacyKey)).toBeNull();
    expect(await records.scan('transfer/')).toEqual([]);
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
  });

  it('a crash between the copy and the legacy remove: the stale legacy key is removed later', async () => {
    const { todos, lists, local } = await legacy();
    const records = new MemorySyncStore();
    const stale = JSON.parse((await local.get(legacyKey))!);
    await records.batch([
      { key: transferKey(A, 'trip', B), value: { from: A, to: B, rootUid: 'trip', ...stale, state: 'running' } },
    ]);
    const store = new AccountStore({ todos, lists, local, records });
    await store.refresh();
    expect((await store.moveTask(A, 'trip', B)).placement).toBe('done');
    expect(await local.get(legacyKey)).toBeNull();
    expect(await records.scan('transfer/')).toEqual([]);
  });

  it.each([
    ['not JSON', '{'],
    ['the wrong shape', JSON.stringify({ uids: 'trip' })],
    ['a non-string uid', JSON.stringify({ uids: ['trip', 7] })],
  ])('a legacy record that is %s is reported and dropped, not crashed on', async (_, raw) => {
    const log = jest.fn();
    const s = setup({ log, options: { records: new MemorySyncStore() } });
    await s.store.refresh();
    await s.local.set(legacyKey, raw);
    expect((await s.store.moveTask(A, 'trip', B)).placement).toBe('done');
    expect(log).toHaveBeenCalledWith('move: an invalid transfer record was dropped');
    expect(await s.local.get(legacyKey)).toBeNull();
    expect(await serverTree(s.todos, B)).toEqual(TRIP_IN_B);
  });
});
