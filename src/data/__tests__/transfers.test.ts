import { createTodoIcs, parseTodo, todayList } from '../../model';
import { AccountStore } from '../accountStore';
import { PreconditionFailedError, type TodoStore } from '../caldav';
import { HttpError } from '../errors';
import { MemoryTodoStore } from '../memoryStore';
import { MemoryKeyValueStore } from '../local';
import { TransferRunner, type TransferHost } from '../transfers';
import { MemorySyncStore } from '../sync/store';
import { A, B, gate, NOW, OFFLINE, RO, SEEDED, serverTree, setup, task, tick, titlesOf, TRIP_IN_B } from './helpers/account';

/** Moves between lists (`TransferRunner`), driven through the account store that hosts them. */

describe('Moves: a task with its subtasks to another list', () => {
  async function loaded(options?: Parameters<typeof setup>[0]) {
    const s = setup(options);
    await s.store.refresh();
    s.todos.calls.length = 0;
    return s;
  }

  it('moves parent first, then descendants; keeps UIDs and RELATED-TO; the parent goes last in the target top level', async () => {
    const { todos, store } = await loaded();
    const before = { hotel: todos.icsOf('hotel')!, prices: todos.icsOf('prices')!, bags: todos.icsOf('bags')! };
    const etags = ['trip', 'hotel', 'prices', 'bags'].map((uid) => todos.objects.get(`${A}${uid}.ics`)!.etag);

    const result = await store.moveTask(A, 'trip', B);

    expect(result).toEqual({ moved: ['trip', 'hotel', 'prices', 'bags'], remaining: [], placement: 'done' });
    expect(todos.calls).toEqual(['MOVE trip.ics', 'MOVE hotel.ics', 'MOVE prices.ics', 'MOVE bags.ics', 'PUT trip.ics']);
    // Subtasks are byte-identical (RELATED-TO by UID is unaffected by the move) and kept their ETags.
    expect(todos.icsOf('hotel', B)).toBe(before.hotel);
    expect(todos.icsOf('prices', B)).toBe(before.prices);
    expect(todos.icsOf('bags', B)).toBe(before.bags);
    expect(['hotel', 'prices', 'bags'].map((uid) => todos.objects.get(`${B}${uid}.ics`)!.etag)).toEqual(etags.slice(1));
    expect(parseTodo(todos.icsOf('trip', B)!)!.task.sortOrder).toBe(4096 + 1024);
    expect(todos.icsOf('trip')).toBeUndefined();
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);

    expect(titlesOf(store)).toEqual([
      'A:Milk',
      'B:Report',
      'B:Mail',
      'B:Plan trip',
      'B:Book hotel',
      'B:Compare prices',
      'B:Pack bags',
      'R:Shared',
    ]);
    expect(store.getSnapshot()).toMatchObject({ moving: false, pending: 0 });
    expect(store.getSnapshot().notice).toBeUndefined();
  });

  it('a subtask moved alone becomes a top-level task in the target', async () => {
    const { todos, store } = await loaded();
    const result = await store.moveTask(A, 'hotel', B);
    expect(result.moved).toEqual(['hotel', 'prices']);
    const hotel = parseTodo(todos.icsOf('hotel', B)!)!.task;
    expect(hotel.parentUid).toBeUndefined();
    expect(parseTodo(todos.icsOf('prices', B)!)!.task.parentUid).toBe('hotel');
    expect(titlesOf(store)).toEqual([
      'A:Plan trip',
      'A:Pack bags',
      'A:Milk',
      'B:Report',
      'B:Mail',
      'B:Book hotel',
      'B:Compare prices',
      'R:Shared',
    ]);
  });

  it('saves pending edits before moving', async () => {
    const { todos, store } = await loaded();
    store.dispatch(A, { type: 'rename', uid: 'hotel', title: 'Book a hotel' });
    await store.moveTask(A, 'trip', B);
    expect(todos.calls.slice(0, 2)).toEqual(['PUT hotel.ics', 'MOVE trip.ics']);
    expect(todos.icsOf('hotel', B)).toContain('SUMMARY:Book a hotel');
  });

  it('refuses edits to both lists while the move runs, from the account and from a list screen', async () => {
    const { todos, store } = await loaded();
    const held = gate();
    todos.holdMove = { name: 'prices.ics', until: held.promise };
    const moving = store.moveTask(A, 'trip', B);
    await tick();
    expect(todos.calls).toEqual(['MOVE trip.ics', 'MOVE hotel.ics']); // the third MOVE is held
    expect(store.getSnapshot().moving).toBe(true);
    expect(store.controllerFor(A).getSnapshot().reserved).toBe(true);
    expect(store.controllerFor(B).getSnapshot().reserved).toBe(true);

    store.dispatch(A, { type: 'rename', uid: 'trip', title: 'Renamed during the move' });
    store.controllerFor(A).dispatch({ type: 'rename', uid: 'hotel', title: 'Renamed during the move' });
    store.controllerFor(A).dispatch({ type: 'delete', uid: 'prices' });
    store.controllerFor(A).dispatch({ type: 'startEditing', uid: 'trip' });
    store.dispatch(B, { type: 'addAtEnd' });
    expect(store.controllerFor(A).getSnapshot().notice).toMatch(/being moved/);
    expect(store.controllerFor(B).getSnapshot().notice).toMatch(/being moved/);

    held.open();
    const result = await moving;
    expect(result).toEqual({ moved: ['trip', 'hotel', 'prices', 'bags'], remaining: [], placement: 'done' });
    expect(todos.calls).toEqual(['MOVE trip.ics', 'MOVE hotel.ics', 'MOVE prices.ics', 'MOVE bags.ics', 'PUT trip.ics']);
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B); // nothing renamed, deleted or left behind
    expect(await serverTree(todos, A)).toEqual(['Milk']);

    // Afterwards edits work again, against the new location.
    todos.calls.length = 0;
    store.dispatch(B, { type: 'rename', uid: 'hotel', title: 'Book a hotel' });
    await store.flush();
    expect(todos.calls).toEqual(['PUT hotel.ics']);
  });

  it('refuses without a request: same list, read-only lists, unknown task, UID already in the target', async () => {
    const { todos, store } = await loaded();
    const refused = (message: string) => ({ moved: [], remaining: [], placement: 'none', failed: { message } });
    expect(await store.moveTask(A, 'trip', A)).toEqual({ moved: [], remaining: [], placement: 'none' });
    expect(await store.moveTask(A, 'trip', RO)).toEqual(refused('This list is read-only.'));
    expect(await store.moveTask(RO, 'shared', A)).toEqual(refused('This list is read-only.'));
    expect(await store.moveTask(A, 'nope', B)).toEqual(refused('The task no longer exists.'));
    todos.seed('hotel', createTodoIcs(task('hotel', 'Duplicate', 1024), SEEDED), B);
    await store.refresh();
    todos.calls.length = 0;
    expect(await store.moveTask(A, 'trip', B)).toEqual(
      refused('The target list already has a task with the same identity.')
    );
    expect(todos.calls).toEqual([]);
    expect(store.getSnapshot().notice).toBe('The target list already has a task with the same identity.');
    store.clearNotice();
    expect(store.getSnapshot().notice).toBeUndefined();
  });

  it('refuses when an edit could not be saved first', async () => {
    const { todos, store } = await loaded();
    const offline = (call: string) => (call === 'PUT hotel.ics' ? OFFLINE() : false);
    todos.failNext = offline;
    store.dispatch(A, { type: 'rename', uid: 'hotel', title: 'Book a hotel' });
    await store.flush();
    todos.failNext = offline; // the move saves first (one more attempt): that fails too
    const result = await store.moveTask(A, 'trip', B);
    expect(result).toEqual({
      moved: [],
      remaining: [],
      placement: 'none',
      failed: { message: 'Changes to this task are not saved yet. Try again.' },
    });
    expect(todos.calls.filter((c) => c.startsWith('MOVE'))).toEqual([]);
  });

  it('loads lists that were never loaded before moving', async () => {
    const { todos, store } = setup();
    const result = await store.moveTask(A, 'milk', B);
    expect(result.moved).toEqual(['milk']);
    expect(todos.icsOf('milk', B)).toBeDefined();
    expect(store.controllerFor(B).getSnapshot().ui.tasks.milk.sortOrder).toBe(4096 + 1024);
  });

  it('runs moves one after another', async () => {
    const { todos, store } = await loaded();
    const [first, second] = await Promise.all([store.moveTask(A, 'milk', B), store.moveTask(B, 'report', A)]);
    expect(first.moved).toEqual(['milk']);
    expect(second.moved).toEqual(['report']);
    expect(todos.calls).toEqual(['MOVE milk.ics', 'PUT milk.ics', 'MOVE report.ics', 'PUT report.ics']);
  });

  it('works with any TodoStore implementation of moveTodo (interface check)', () => {
    const store: TodoStore = new MemoryTodoStore(A);
    expect(typeof store.moveTodo).toBe('function');
  });
});

describe('Moves: failures and recovery', () => {
  async function loaded() {
    const s = setup();
    await s.store.refresh();
    s.todos.calls.length = 0;
    return s;
  }

  it('a failure mid-way reports what moved, reads both lists again, and a retry finishes under the moved parent', async () => {
    const { todos, store } = await loaded();
    todos.failNext = (call) => (call === 'MOVE prices.ics' ? OFFLINE() : false);

    const result = await store.moveTask(A, 'trip', B);

    expect(result).toEqual({
      moved: ['trip', 'hotel'],
      remaining: ['prices', 'bags'],
      placement: 'pending',
      failed: { uid: 'prices', message: 'Could not reach the server.' },
    });
    expect(todos.calls).toEqual(['MOVE trip.ics', 'MOVE hotel.ics', 'MOVE prices.ics', 'REPORT', 'REPORT']);
    expect(store.getSnapshot()).toMatchObject({
      moving: false,
      offline: true,
      notice: 'Partially moved: 2 of 4 tasks. Could not reach the server. Move the task again to finish.',
    });

    todos.calls.length = 0;
    const retry = await store.moveTask(A, 'trip', B);
    expect(retry).toEqual({ moved: ['prices', 'bags'], remaining: [], placement: 'done' });
    expect(todos.calls).toEqual(['MOVE prices.ics', 'MOVE bags.ics', 'PUT trip.ics']);
    expect(parseTodo(todos.icsOf('prices', B)!)!.task.parentUid).toBe('hotel'); // not promoted
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
    expect(await serverTree(todos, A)).toEqual(['Milk']);
  });

  it('a retry that stops part-way again reports the subtasks still left; the next retry finishes', async () => {
    const { todos, store } = await loaded();
    todos.failNext = (call) => (call === 'MOVE prices.ics' ? OFFLINE() : false);
    await store.moveTask(A, 'trip', B);
    todos.failNext = (call) => (call === 'MOVE bags.ics' ? OFFLINE() : false);

    const retry = await store.moveTask(A, 'trip', B);

    expect(retry).toEqual({
      moved: ['prices'],
      remaining: ['bags'],
      placement: 'pending',
      failed: { uid: 'bags', message: 'Could not reach the server.' },
    });
    expect(store.getSnapshot().notice).toBe(
      'Partially moved: 1 subtask is still in the old list. Could not reach the server. Move the task again to finish.'
    );
    expect(await store.moveTask(A, 'trip', B)).toEqual({ moved: ['bags'], remaining: [], placement: 'done' });
    expect(store.getSnapshot().notice).toBeUndefined();
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
  });

  it('offline recovery reads: confirmed moves leave the source locally, both lists are read again before the retry', async () => {
    const { todos, store } = await loaded();
    let offline = false;
    todos.failWhen = (call) => {
      if (call === 'MOVE prices.ics') offline = true;
      return offline ? OFFLINE() : false;
    };

    const result = await store.moveTask(A, 'trip', B);

    expect(result).toEqual({
      moved: ['trip', 'hotel'],
      remaining: ['prices', 'bags'],
      placement: 'pending',
      failed: { uid: 'prices', message: 'Could not reach the server.' },
    });
    expect(titlesOf(store)).toEqual([
      'A:Compare prices', // its parent moved: top level here until the move is finished
      'A:Pack bags',
      'A:Milk',
      'B:Report',
      'B:Plan trip',
      'B:Book hotel',
      'B:Mail',
      'R:Shared',
    ]);
    expect(store.controllerFor(A).getSnapshot().ui.tasks.trip).toBeUndefined(); // no longer editable in A

    todos.failWhen = undefined;
    todos.calls.length = 0;
    const retry = await store.moveTask(A, 'trip', B);
    expect(todos.calls).toEqual(['REPORT', 'REPORT', 'MOVE prices.ics', 'MOVE bags.ics', 'PUT trip.ics']);
    expect(retry).toEqual({ moved: ['prices', 'bags'], remaining: [], placement: 'done' });
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
    expect(await serverTree(todos, A)).toEqual(['Milk']);
  });

  it('a lost MOVE response: the re-read shows what really moved; the retry finishes', async () => {
    const { todos, store } = await loaded();
    todos.failAfter = (call) => (call === 'MOVE hotel.ics' ? OFFLINE() : false);

    const result = await store.moveTask(A, 'trip', B);

    expect(result).toEqual({
      moved: ['trip', 'hotel'],
      remaining: ['prices', 'bags'],
      placement: 'pending',
      failed: { uid: 'hotel', message: 'Could not reach the server.' },
    });
    const retry = await store.moveTask(A, 'trip', B);
    expect(retry).toEqual({ moved: ['prices', 'bags'], remaining: [], placement: 'done' });
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
    expect(await serverTree(todos, A)).toEqual(['Milk']);
  });

  it('the GET fallback for a missing ETag fails: the lists are read again and the move completes', async () => {
    const { todos, store } = await loaded();
    todos.returnEtags = false;
    todos.failNext = (call) => (call === 'GET' ? OFFLINE() : false);

    const result = await store.moveTask(A, 'trip', B);

    expect(result).toEqual({ moved: ['trip', 'hotel', 'prices', 'bags'], remaining: [], placement: 'done' });
    expect(todos.calls.slice(0, 7)).toEqual([
      'MOVE trip.ics',
      'MOVE hotel.ics',
      'MOVE prices.ics',
      'MOVE bags.ics',
      'GET',
      'REPORT',
      'REPORT',
    ]);
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
  });

  it('the GET fallback fails and the re-reads fail too: placement stays pending until a retry', async () => {
    const { todos, store } = await loaded();
    todos.returnEtags = false;
    let offline = false;
    todos.failWhen = (call) => {
      if (call === 'GET') offline = true;
      return offline ? OFFLINE() : false;
    };

    const result = await store.moveTask(A, 'trip', B);

    expect(result).toEqual({
      moved: ['trip', 'hotel', 'prices', 'bags'],
      remaining: [],
      placement: 'pending',
      failed: { message: 'Could not reach the server.' },
    });
    expect(store.getSnapshot().notice).toBe(
      'Partially moved: the task is not at the end of the list yet. Could not reach the server. Move the task again to finish.'
    );
    todos.failWhen = undefined;
    const retry = await store.moveTask(A, 'trip', B);
    expect(retry).toEqual({ moved: [], remaining: [], placement: 'done' });
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
  });

  it('merges a placement 412 and places the task', async () => {
    const { todos, store } = await loaded();
    todos.failNext = call => call === 'PUT trip.ics' && new PreconditionFailedError(`${B}trip.ics`);
    expect((await store.moveTask(A, 'trip', B)).placement).toBe('done');
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
  });

  it.each([
    ['offline', () => OFFLINE()],
    ['repeated 412s', () => new PreconditionFailedError(`${B}trip.ics`)],
  ])('placement fails (%s): reported as pending, never as done; a retry places it', async (_, failure) => {
    const { todos, store } = await loaded();
    todos.failWhen = (call) => (call === 'PUT trip.ics' ? failure() : false);

    const result = await store.moveTask(A, 'trip', B);

    expect(result).toMatchObject({ moved: ['trip', 'hotel', 'prices', 'bags'], remaining: [], placement: 'pending' });
    expect(result.failed?.message).toBeDefined();
    expect(store.getSnapshot().notice).toMatch(/^Partially moved: the task is not at the end of the list yet\./);
    expect(parseTodo(todos.icsOf('trip', B)!)!.task.sortOrder).toBe(1024); // not placed on the server

    todos.failWhen = undefined;
    const retry = await store.moveTask(A, 'trip', B);
    expect(retry).toEqual({ moved: [], remaining: [], placement: 'done' });
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
  });

  it('placement PUT without an ETag whose GET fails: pending; the retry confirms the written placement', async () => {
    const { todos, store } = await loaded();
    todos.returnEtags = false;
    todos.failNext = (call) => (call === 'GET' && todos.calls.at(-2) === 'PUT trip.ics' ? OFFLINE() : false);

    const result = await store.moveTask(A, 'trip', B);

    expect(result).toMatchObject({ moved: ['trip', 'hotel', 'prices', 'bags'], remaining: [], placement: 'pending' });
    const retry = await store.moveTask(A, 'trip', B);
    expect(retry).toEqual({ moved: [], remaining: [], placement: 'done' });
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
  });
});

describe('Moves: regressions', () => {
  it('unwinds both reservations if a worker rejects while acquiring one', async () => {
    let throwing = false;
    const { store, todos } = setup({ log(message) {
      if (throwing && message.startsWith('write failed')) throw new Error('logger');
    } });
    await store.refresh();
    todos.failWhen = (call) => call.startsWith('PUT');
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Local' });
    await store.flush();
    throwing = true;
    await expect(store.moveTask(A, 'milk', B)).rejects.toThrow('logger');
    for (const url of [A, B]) expect(store.controllerFor(url).getSnapshot().reserved).toBe(false);
    todos.failWhen = undefined;
    await store.refresh({ full: true });
    expect((await store.moveTask(A, 'milk', B)).placement).toBe('done');
  });


  it('refuses and preserves a queued title after source release', async () => {
    const { store, todos } = setup();
    await store.refresh();
    const src = store.controllerFor(A);
    src.dispatch({ type: 'startEditing', uid: 'milk' });
    const pause = gate();
    const update = todos.updateTodo.bind(todos);
    todos.updateTodo = async (...args) => { await pause.promise; return update(...args); };
    const moving = store.moveTask(A, 'milk', B);
    await tick();
    expect(store.task(A, 'milk')).toBeUndefined();
    const edit = { type: 'blurEdit', uid: 'milk', title: 'Draft' } as const;
    expect(src.dispatch(edit)).toBe(false);
    expect(src.getSnapshot()).toMatchObject({ notice: expect.stringMatching(/mov/i), refusedEdit: edit });
    pause.open();
    await moving;
    expect(store.dispatch(A, edit)).toBe(false);
    expect(store.task(B, 'milk')?.title).toBe('Milk');
  });

  it('never promotes an unrelated same-UID subtask after external deletion', async () => {
    const { store, todos } = setup();
    todos.seed('milk', createTodoIcs(task('milk', 'Other', 1, { parentUid: 'mail' }), SEEDED), B);
    await store.refresh();
    await todos.deleteTodo(store.controllerFor(A).serverEntry('milk')!);
    await store.refresh();
    todos.calls.length = 0;
    expect((await store.moveTask(A, 'milk', B)).failed).toBeDefined();
    expect(todos.calls).toEqual([]);
    expect(store.task(B, 'milk')?.parentUid).toBe('mail');
  });

  it('reports an unverified root after response loss and failed reads, then resumes', async () => {
    const { store, todos } = setup();
    await store.refresh();
    todos.failAfter = (call) => call === 'MOVE trip.ics' && OFFLINE();
    todos.failWhen = (call) => call === 'REPORT' && OFFLINE();
    const result = await store.moveTask(A, 'trip', B);
    expect(result.placement).toBe('unverified');
    expect(result.remaining).not.toContain('trip');
    expect(store.getSnapshot().notice).toMatch(/^Partially moved/);
    todos.failWhen = undefined;
    expect((await store.moveTask(A, 'trip', B)).placement).toBe('done');
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
  });

  it('preserves the failure when a child disappears from both lists', async () => {
    const { store, todos } = setup();
    await store.refresh();
    todos.failWhen = (call) => {
      if (call === 'MOVE prices.ics') todos.objects.delete(A + 'prices.ics');
      return false;
    };
    const result = await store.moveTask(A, 'hotel', B);
    expect(result.failed?.uid).toBe('prices');
    expect(result.placement).not.toBe('done');
  });

  it.each(['MOVE', 'PUT'])('reconciles both lists after a null %s fallback GET', async (operation) => {
    const { store, todos } = setup();
    await store.refresh();
    todos.reports.length = 0;
    todos.returnEtags = false;
    todos.failWhen = (call) => {
      if (call === 'GET' && todos.calls.at(-2) === operation + ' milk.ics') todos.objects.delete(B + 'milk.ics');
      return false;
    };
    const result = await store.moveTask(A, 'milk', B);
    expect(todos.reports).toEqual([A, B]);
    expect(result.failed).toBeDefined();
    expect(result.placement).not.toBe('done');
    expect(store.task(B, 'milk')).toBeUndefined();
  });

});

it('keeps the original failure when recovery confirms the root stayed in the source', async () => {
  const { store, todos } = setup();
  await store.refresh();
  todos.failNext = (call) => call === 'MOVE milk.ics' && OFFLINE();
  expect(await store.moveTask(A, 'milk', B)).toEqual({
    moved: [], remaining: ['milk'], placement: 'none',
    failed: { uid: 'milk', message: 'Could not reach the server.' },
  });
});

it('forgets a missing destination root before its URL is reused', async () => {
  const { store, todos } = setup();
  await store.refresh();
  todos.returnEtags = false;
  todos.failWhen = (call) => {
    if (call === 'GET') todos.objects.delete(B + 'milk.ics');
    return false;
  };
  await store.moveTask(A, 'milk', B);
  todos.failWhen = undefined;
  todos.seed('milk', createTodoIcs(task('milk', 'Other', 1, { parentUid: 'mail' }), SEEDED), B);
  await store.refresh({ full: true });
  expect((await store.moveTask(A, 'milk', B)).failed).toBeDefined();
  expect(store.task(B, 'milk')?.parentUid).toBe('mail');
});

it('resumes a lost root MOVE after another client edits the destination title', async () => {
  const { store, todos } = setup();
  await store.refresh();
  todos.failAfter = (call) => {
    if (call !== 'MOVE trip.ics') return false;
    todos.tamper(B + 'trip.ics', (ics) => ics.replace('Plan trip', 'Remote trip'));
    return OFFLINE();
  };
  await store.moveTask(A, 'trip', B);
  expect((await store.moveTask(A, 'trip', B)).placement).toBe('done');
  expect(await serverTree(todos, B)).toEqual(TRIP_IN_B.map(t => t === 'Plan trip' ? 'Remote trip' : t));
  expect(await serverTree(todos, A)).toEqual(['Milk']);
});

it('resumes a confirmed root after account recreation and forgets the completed transfer', async () => {
  const { store, todos, lists, local } = setup();
  await store.refresh();
  todos.failNext = (call) => call === 'MOVE hotel.ics' && OFFLINE();
  expect((await store.moveTask(A, 'trip', B)).placement).toBe('pending');
  store.dispose();
  const retry = new AccountStore({ todos, lists, local });
  await retry.refresh();
  expect((await retry.moveTask(A, 'trip', B)).placement).toBe('done');
  expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
  expect(await serverTree(todos, A)).toEqual(['Milk']);
  const fresh = new AccountStore({ todos, lists, local });
  await fresh.refresh();
  expect((await fresh.moveTask(A, 'trip', B)).failed).toBeDefined();
});

it('remembers a missing planned descendant across account recreation', async () => {
  const { store, todos, lists, local } = setup();
  await store.refresh();
  todos.failNext = (call) => call === 'MOVE hotel.ics' && OFFLINE();
  expect((await store.moveTask(A, 'trip', B)).placement).toBe('pending');
  store.dispose();
  todos.objects.delete(A + 'prices.ics');
  const retry = new AccountStore({ todos, lists, local });
  await retry.refresh();
  expect((await retry.moveTask(A, 'trip', B)).failed?.message).toMatch(/expected task/i);
  expect(retry.task(A, 'hotel')).toBeDefined();
});

it('queries and moves a cyclic subtree once without writing on load', async () => {
  const { todos, store } = setup();
  for (const [uid, parentUid] of [['z', 'y'], ['y', 'z']]) {
    todos.seed(uid, createTodoIcs(task(uid, uid, 1, { parentUid, due: '2026-12-15' }), SEEDED));
  }
  await store.refresh();
  expect(titlesOf(store).slice(0, 2)).toEqual(['A:y', 'A:z']);
  expect(todayList(store.getSnapshot().tasks, [], { now: NOW }).count).toBe(3);
  expect(todos.calls.some(call => call.startsWith('PUT'))).toBe(false);
  expect((await store.moveTask(A, 'y', B)).moved).toEqual(['y', 'z']);
  expect(parseTodo(todos.icsOf('y', B)!)!.task.parentUid).toBeUndefined();
});
describe('Moves: transfer records', () => {
  const legacyKey = 'transfer.v1.' + JSON.stringify([A, 'trip', B]);
  const planned = ['trip', 'hotel', 'prices', 'bags'];

  it('a legacy transfer.v1 record resumes and is migrated into the SyncStore', async () => {
    const { store, todos, lists, local } = setup();
    await store.refresh();
    todos.failNext = (call) => call === 'MOVE hotel.ics' && OFFLINE();
    expect((await store.moveTask(A, 'trip', B)).placement).toBe('pending');
    // Without a SyncStore the record is where earlier versions kept it.
    expect(JSON.parse((await local.get(legacyKey))!)).toEqual({ uids: planned, url: `${B}trip.ics` });
    store.dispose();

    const records = new MemorySyncStore();
    const upgraded = new AccountStore({ todos, lists, local, records });
    await upgraded.refresh();
    // Not offline: with a SyncStore an offline failure would queue the rest instead (C6).
    todos.failNext = (call) => call === 'MOVE prices.ics' && new HttpError('Server error', 503);
    expect(await upgraded.moveTask(A, 'trip', B)).toMatchObject({
      moved: ['hotel'],
      remaining: ['prices', 'bags'],
      placement: 'pending',
    });
    expect(await local.get(legacyKey)).toBeNull();
    expect(await records.scan('transfer/')).toEqual([
      {
        key: expect.stringMatching(/^transfer\//),
        value: { from: A, to: B, rootUid: 'trip', uids: planned, url: `${B}trip.ics`, state: 'running' },
      },
    ]);
    upgraded.dispose();

    const later = new AccountStore({ todos, lists, local, records });
    await later.refresh();
    expect(await later.moveTask(A, 'trip', B)).toEqual({ moved: ['prices', 'bags'], remaining: [], placement: 'done' });
    expect(await records.scan('transfer/')).toEqual([]);
    expect(await local.get(legacyKey)).toBeNull();
    expect(await serverTree(todos, B)).toEqual(TRIP_IN_B);
    expect(await serverTree(todos, A)).toEqual(['Milk']);
  });
});

describe('TransferRunner without a ConflictCenter', () => {
  it('loads its queue: list deletes are not held', async () => {
    const runner = new TransferRunner({
      todos: new MemoryTodoStore(A),
      local: new MemoryKeyValueStore(),
      records: new MemorySyncStore(),
      host: {} as TransferHost,
    });
    expect(runner.isSource(A)).toBe(true); // not read yet
    await runner.hydrate();
    expect(runner.isSource(A)).toBe(false);
  });
});
