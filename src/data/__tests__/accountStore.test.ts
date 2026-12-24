import { createTodoIcs, homeCounts, parseTodo, todayList, type SmartListFilter } from '../../model';
import { AccountStore } from '../accountStore';
import { CollectionController } from '../collections';
import type { DueItem } from '../dueItems';
import { AuthError, HttpError } from '../errors';
import type { SmartListDefinition } from '../local';
import { ConflictCenter, conflictId, type Conflict } from '../sync/conflicts';
import { MemorySyncStore } from '../sync/store';
import { ManualConnectivity } from '../sync/connectivity';
import { SyncScheduler } from '../sync/scheduler';
import { MemoryTodoStore } from '../memoryStore';
import { TaskListController } from '../taskListController';
import { TransferRunner } from '../transfers';
import { changedNames } from '../../model/__tests__/icsDiff';
import { listEntry, todoIcs } from './helpers/caldav';
import { A, B, gate, HOME, MARKER, NOW, OFFLINE, RO, SEEDED, serverTree, setup, task, tick, titlesOf } from './helpers/account';

const COLLECTIONS = { kind: 'collections' } as const;
/** The list-level conflict of this kind, once the conflict writes have finished. */
async function listConflict(store: AccountStore, url: string, kind: Conflict['kind']) {
  await store.collections.settled();
  return store.conflicts.getSnapshot().conflicts.find((c) => c.id === conflictId(COLLECTIONS, url, kind));
}
const resolveList = (store: AccountStore, url: string, kind: Conflict['kind'], option: string) =>
  store.conflicts.resolve(conflictId(COLLECTIONS, url, kind), { kind: 'option', option });

describe('AccountStore: loading', () => {
  it('loads every list in parallel and merges them in list order, each in tree order', async () => {
    const { todos, store } = setup();
    let open!: () => void;
    todos.reportGate = new Promise((resolve) => (open = resolve));
    const done = store.refresh();
    await tick();
    expect(todos.reports).toEqual([A, B, RO]); // all three REPORTs started before any finished
    expect(store.getSnapshot().loading).toBe(true);
    open();
    await done;
    const snap = store.getSnapshot();
    expect(snap.lists.map((l) => l.displayName)).toEqual(['Home', 'Work', 'Shared']);
    expect(titlesOf(store)).toEqual([
      'A:Plan trip',
      'A:Book hotel',
      'A:Compare prices',
      'A:Pack bags',
      'A:Milk',
      'B:Report',
      'B:Mail',
      'R:Shared',
    ]);
    expect(snap).toMatchObject({ loading: false, loadedOnce: true, offline: false, signedOut: false, pending: 0 });
  });

  it('refreshes only lists whose ctag changed; a full refresh refetches everything', async () => {
    const { todos, store } = setup();
    await store.refresh();
    todos.reports.length = 0;

    await store.refresh();
    expect(todos.reports).toEqual([]);

    todos.tamper(`${B}mail.ics`, (ics) => ics.replace('SUMMARY:Mail', 'SUMMARY:Mail (web)'));
    await store.refresh();
    expect(todos.reports).toEqual([B]);
    expect(titlesOf(store)).toContain('B:Mail (web)');

    // Our own writes change the ctag too: that list is fetched again next time.
    todos.reports.length = 0;
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat milk' });
    await store.flush();
    await store.refresh();
    expect(todos.reports).toEqual([A]);

    todos.reports.length = 0;
    await store.refresh({ full: true });
    expect(todos.reports).toEqual([A, B, RO]);
  });

  it('a full refresh requested during an incremental one runs as its own pass afterwards', async () => {
    const { todos, store, holdLists } = setup();
    await store.refresh();
    todos.reports.length = 0;
    const listing = gate();
    holdLists(listing.promise);
    const incremental = store.refresh();
    const full = store.refresh({ full: true });
    holdLists(undefined);
    listing.open();
    await Promise.all([incremental, full]);
    expect(todos.reports).toEqual([A, B, RO]); // the incremental pass skipped all (unchanged ctags)
  });

  it('a fresh full refresh during a full one runs again afterwards; a plain full request still joins', async () => {
    const { todos, store, holdLists } = setup();
    await store.refresh();
    todos.reports.length = 0;
    const listing = gate();
    holdLists(listing.promise);
    // A pull's full refresh is reading; a write lands; Home asks for a refresh that reads after it.
    const pulled = store.refresh({ full: true });
    const joined = store.refresh({ full: true });
    const fresh = store.refresh({ full: true, fresh: true });
    expect(joined).toBe(pulled);
    expect(fresh).not.toBe(pulled);
    holdLists(undefined);
    listing.open();
    await Promise.all([pulled, joined, fresh]);
    expect(todos.reports).toEqual([A, B, RO, A, B, RO]); // two passes, not one
  });

  it('fresh requests during a run coalesce into one follow-up pass', async () => {
    const { todos, store, holdLists } = setup();
    await store.refresh();
    todos.reports.length = 0;
    const listing = gate();
    holdLists(listing.promise);
    const running = store.refresh({ full: true });
    const first = store.refresh({ full: true, fresh: true });
    const second = store.refresh({ full: true, fresh: true });
    expect(second).toBe(first);
    holdLists(undefined);
    listing.open();
    await Promise.all([running, first, second]);
    expect(todos.reports).toEqual([A, B, RO, A, B, RO]);
  });

  it('a queued fresh refresh still runs after the in-flight run rejects, and later fresh requests work', async () => {
    const { store } = setup();
    const inFlight = gate();
    const internals = store as unknown as { load: (full: boolean) => Promise<void> };
    const real = internals.load.bind(store);
    const calls: boolean[] = [];
    jest.spyOn(internals, 'load').mockImplementation((full: boolean) => {
      calls.push(full);
      if (calls.length === 1) return inFlight.promise.then(() => Promise.reject(new Error('boom')));
      return real(full);
    });
    const running = store.refresh();
    const queued = store.refresh({ full: true, fresh: true });
    inFlight.open();
    await expect(running).rejects.toThrow('boom');
    await queued;
    expect(calls).toEqual([false, true]);
    await store.refresh({ full: true, fresh: true });
    expect(calls).toEqual([false, true, true]);
  });

  it('a fresh request during an incremental run waits for it and then reads every list', async () => {
    const { todos, store, holdLists } = setup();
    await store.refresh();
    todos.reports.length = 0;
    const listing = gate();
    holdLists(listing.promise);
    const incremental = store.refresh();
    const fresh = store.refresh({ full: true, fresh: true });
    holdLists(undefined);
    listing.open();
    await Promise.all([incremental, fresh]);
    expect(todos.reports).toEqual([A, B, RO]);
  });

  it('a screen refresh and the account refresh never let an older REPORT win', async () => {
    const { todos, store } = setup();
    await store.refresh();
    const slow = gate();
    // The screen's pull to refresh takes the old data now and answers late.
    todos.reportGate = slow.promise;
    const screen = store.controllerFor(B).refresh();
    await tick();
    todos.reportGate = undefined;
    todos.tamper(`${B}mail.ics`, (ics) => ics.replace('SUMMARY:Mail', 'SUMMARY:Mail (web)'));
    const account = store.refresh();
    await tick();
    slow.open();
    await Promise.all([screen, account]);
    expect(titlesOf(store)).toContain('B:Mail (web)');
    todos.reports.length = 0;
    await store.refresh(); // unchanged ctags: nothing is fetched, and the newer data stays
    expect(todos.reports).toEqual([]);
    expect(titlesOf(store)).toContain('B:Mail (web)');
  });

  it('without ctags every refresh refetches every list', async () => {
    const { todos, store } = setup({ withCtags: false });
    await store.refresh();
    await store.refresh();
    expect(todos.reports).toEqual([A, B, RO, A, B, RO]);
  });

  it('a list that failed to load is retried even when its ctag did not change', async () => {
    const { todos, store } = setup();
    todos.failNext = (call) => (call === 'REPORT' ? new HttpError('Request failed (HTTP 500)', 500) : false);
    await store.refresh(); // A's REPORT fails
    expect(store.getSnapshot().listErrors).toEqual({ [A]: 'The server refused the request (HTTP 500).' });
    expect(titlesOf(store).filter((t) => t.startsWith('A:'))).toEqual([]);
    todos.reports.length = 0;
    await store.refresh();
    expect(todos.reports).toEqual([A]);
    expect(store.getSnapshot().listErrors).toEqual({});
    expect(titlesOf(store)).toContain('A:Milk');
  });

  it('drops lists that disappeared and adds new ones', async () => {
    const { todos, store, setLists } = setup();
    await store.refresh();
    const work = store.controllerFor(B);
    todos.addList(`${HOME}new/`);
    todos.seed('n', createTodoIcs(task('n', 'New', 1024), SEEDED), `${HOME}new/`);
    setLists([
      { url: A, displayName: 'Home', readOnly: false, order: 1 },
      { url: `${HOME}new/`, displayName: 'New', readOnly: false, order: 5 },
    ]);
    await store.refresh();
    expect(store.getSnapshot().lists.map((l) => l.displayName)).toEqual(['Home', 'New']);
    expect(titlesOf(store).filter((t) => !t.startsWith('A:'))).toEqual(['R:New']);
    expect(store.controllerFor(B)).not.toBe(work);
  });

  it('keeps one controller per list (read-only from the list info) and the merged tasks stable', async () => {
    const { store } = setup();
    await store.refresh();
    expect(store.controllerFor(A)).toBe(store.controllerFor(A));
    expect(store.controllerFor(RO).getSnapshot().readOnly).toBe(true);
    expect(store.controllerFor(A).getSnapshot().readOnly).toBe(false);
    const before = store.getSnapshot().tasks;
    store.controllerFor(A).dispatch({ type: 'toggleCollapsed', uid: 'trip' }); // UI-only change
    expect(store.getSnapshot().tasks).toBe(before);
  });

  it('applies permission changes from the listing to the existing controllers', async () => {
    const { todos, store, setLists } = setup();
    const home = store.controllerFor(A); // created before the first listing: writable
    const shared = store.controllerFor(RO);
    expect(shared.getSnapshot().readOnly).toBe(false);
    await store.refresh();
    expect(shared.getSnapshot().readOnly).toBe(true);

    setLists([
      { url: A, displayName: 'Home', readOnly: true, order: 1 },
      { url: B, displayName: 'Work', readOnly: false, order: 2 },
      { url: RO, displayName: 'Shared', readOnly: false, order: 3 },
    ]);
    await store.refresh();
    expect(store.controllerFor(A)).toBe(home);
    expect(store.controllerFor(RO)).toBe(shared);
    todos.calls.length = 0;
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat milk' });
    await store.flush();
    expect(todos.calls).toEqual([]); // now read-only: refused locally
    expect(home.getSnapshot().ui.tasks.milk.title).toBe('Milk');

    const result = await store.moveTask(B, 'report', RO); // now writable: the move places the task
    expect(result).toMatchObject({ moved: ['report'], placement: 'done' });
    expect(todos.calls).toEqual(['MOVE report.ics', 'PUT report.ics']);
  });
});

describe('AccountStore: edits from smart lists', () => {
  it('routes an edit to the owning list and updates the merged snapshot', async () => {
    const { todos, store } = setup();
    await store.refresh();
    const seen: number[] = [];
    store.subscribe(() => seen.push(1));
    todos.calls.length = 0;
    store.dispatch(B, { type: 'setCompleted', uid: 'mail', completed: true, nowIso: NOW.toISOString() });
    expect(store.getSnapshot().tasks.find((t) => t.task.uid === 'mail')?.task.completed).toBe(true);
    expect(store.getSnapshot().pending).toBe(1);
    await store.flush();
    expect(todos.calls).toEqual(['PUT mail.ics']);
    expect(todos.icsOf('mail', B)).toContain('STATUS:COMPLETED');
    expect(store.getSnapshot().pending).toBe(0);
    expect(seen.length).toBeGreaterThan(0);
  });

  it('feeds the pure queries (a custom smart list filter is the local SmartListDefinition filter)', async () => {
    const { store } = setup();
    await store.refresh();
    const def: SmartListDefinition = { id: 's', name: 'S', icon: 'tag', color: '#000000', filter: { includeCompleted: false } };
    const filter: SmartListFilter = def.filter; // same shape, checked by the compiler
    expect(filter.includeCompleted).toBe(false);
    const today = todayList(store.getSnapshot().tasks, store.getSnapshot().dueItems, { now: NOW });
    expect(today.groups.flatMap((g) => g.items).map((i) => (i.kind === 'task' ? i.task.title : ''))).toEqual(['Milk']);
  });
});

describe('AccountStore: account-level errors', () => {
  it('a 401 from the lists means signed out; a network failure means offline until the next success', async () => {
    const { store, failLists } = setup();
    failLists(new HttpError('Request failed (HTTP 401)', 401));
    await store.refresh();
    expect(store.getSnapshot()).toMatchObject({ signedOut: true, error: 'Sign in again.' });

    const offline = setup();
    offline.failLists(OFFLINE());
    await offline.store.refresh();
    // Offline is a status (the quiet status line), not an error banner.
    expect(offline.store.getSnapshot()).toMatchObject({ offline: true, signedOut: false });
    expect(offline.store.getSnapshot().error).toBeUndefined();
    offline.failLists(undefined);
    await offline.store.refresh();
    expect(offline.store.getSnapshot()).toMatchObject({ offline: false });
    expect(offline.store.getSnapshot().error).toBeUndefined();
  });

  it('a Deck network failure in the same refresh as a successful listing leaves offline set', async () => {
    const deck = gate();
    let calls = 0;
    const { store } = setup({
      dueItems: {
        listDueItems: async () => {
          calls++;
          if (calls === 1) return [];
          await deck.promise; // rejects after the listing succeeded
          throw OFFLINE();
        },
      },
    });
    await store.refresh();
    const refreshing = store.refresh(); // unchanged ctags: no list is fetched
    await tick();
    deck.open();
    await refreshing;
    expect(store.getSnapshot()).toMatchObject({ offline: true });
    expect(store.getSnapshot().dueItemsError).toBeUndefined();
  });

  it('a failed write is classified too (offline flag, signed out on 401)', async () => {
    const { todos, store } = setup();
    await store.refresh();
    todos.failNext = (call) => (call === 'PUT milk.ics' ? OFFLINE() : false);
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat milk' });
    await store.flush();
    expect(store.getSnapshot().offline).toBe(true);
    todos.failNext = (call) => (call === 'PUT milk.ics' ? new HttpError('Saving the task failed (HTTP 401)', 401) : false);
    await store.flush();
    expect(store.getSnapshot().signedOut).toBe(true);
  });

  it('never passes raw exception messages to the logger, errors or notices', async () => {
    const logs: string[] = [];
    const leak = () => new Error(`https://host.example/remote.php/dav/calendars/${MARKER}/x.ics`);
    const { todos, store, failLists } = setup({
      log: (m) => logs.push(m),
      dueItems: {
        listDueItems: async () => {
          throw leak();
        },
      },
    });
    await store.refresh();
    todos.failNext = (call) => (call === 'PUT milk.ics' ? leak() : false);
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat milk' });
    await store.flush();
    todos.failNext = (call) => (call === 'MOVE mail.ics' ? leak() : false);
    await store.moveTask(B, 'mail', A);
    todos.failNext = (call) => (call === 'REPORT' ? leak() : false);
    await store.refresh({ full: true });
    failLists(leak());
    await store.refresh();

    const snap = store.getSnapshot();
    const shown = JSON.stringify({
      error: snap.error,
      listErrors: snap.listErrors,
      dueItemsError: snap.dueItemsError,
      notice: snap.notice,
    });
    expect(shown).not.toContain(MARKER);
    expect(logs.join('\n')).not.toContain(MARKER);
    expect(snap.error).toBe('Something went wrong.');
    expect(snap.dueItemsError).toBe('Something went wrong.');
    expect(Object.values(snap.listErrors)).toContain('Something went wrong.');
    expect(logs.length).toBeGreaterThan(0);
  });
});

describe('AccountStore: Deck due items', () => {
  const card: DueItem = {
    kind: 'deckCard',
    boardId: 1,
    boardTitle: 'Board',
    cardId: 9,
    stackId: 2,
    title: 'Card',
    due: '2026-12-15T09:00:00+00:00',
    done: null,
  };

  it('are loaded with the lists and merged into Today', async () => {
    const { store } = setup({ dueItems: { listDueItems: async () => [card] } });
    await store.refresh();
    expect(store.getSnapshot().dueItems).toEqual([card]);
    const items = todayList(store.getSnapshot().tasks, store.getSnapshot().dueItems, { now: NOW }).groups.flatMap(
      (g) => g.items
    );
    expect(items.filter((i) => i.kind === 'deck').map((i) => i.key)).toEqual(['deck:9']);
  });

  it('a Deck failure leaves the tasks alone; the last items stay; 401 signs out', async () => {
    let fail: unknown;
    const { store } = setup({
      dueItems: {
        listDueItems: async () => {
          if (fail) throw fail;
          return [card];
        },
      },
    });
    await store.refresh();
    fail = new HttpError('Request failed (HTTP 500)', 500);
    await store.refreshDueItems();
    expect(store.getSnapshot()).toMatchObject({
      dueItems: [card],
      dueItemsError: 'The server refused the request (HTTP 500).',
      signedOut: false,
    });
    expect(store.getSnapshot().tasks.length).toBe(8);
    fail = new AuthError();
    await store.refreshDueItems();
    expect(store.getSnapshot().signedOut).toBe(true);
  });
});

describe('AccountStore: lease and write regressions', () => {
  it('wakes blocked reads even if publishing release throws', async () => {
    const { store } = setup();
    const src = store.controllerFor(A);
    const lease = await src.reserve();
    const waiting = src.refresh();
    await tick();
    const unsubscribe = src.subscribe(() => { throw new Error('listener'); });
    expect(() => lease.end()).toThrow('listener');
    unsubscribe();
    await waiting;
    expect(src.getSnapshot().loadedOnce).toBe(true);
  });


  it('retries a REPORT skipped while the PUT response was in flight', async () => {
    const { store, todos } = setup();
    await store.refresh();
    const pause = gate();
    const update = todos.updateTodo.bind(todos);
    todos.updateTodo = async (...args) => {
      const result = await update(...args);
      await pause.promise;
      return result;
    };
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Local' });
    await tick();
    todos.tamper(A + 'milk.ics', (ics) => ics.replace('Local', 'Remote'));
    await store.refresh();
    pause.open();
    await store.flush();
    todos.reports.length = 0;
    await store.refresh();
    expect(todos.reports).toEqual([A]);
    expect(store.task(A, 'milk')?.title).toBe('Remote');
  });
});

it('retains a newer accepted title when another client moves the task during the PUT fallback GET', async () => {
  const { store, todos } = setup();
  await store.refresh();
  todos.returnEtags = false;
  const started = gate();
  const resume = gate();
  const get = todos.getTodo.bind(todos);
  todos.getTodo = async (url) => {
    started.open();
    await resume.promise;
    return get(url);
  };
  const update = todos.updateTodo.bind(todos);
  todos.updateTodo = (obj, ics) => {
    if (!obj.etag) throw new Error('Missing ETag');
    return update(obj, ics);
  };
  store.dispatch(A, { type: 'rename', uid: 'milk', title: 'First' });
  await started.promise;
  await todos.moveTodo((await get(A + 'milk.ics'))!, B);
  const edit = { type: 'rename', uid: 'milk', title: 'Newer' } as const;
  expect(store.dispatch(A, edit)).toBe(true);
  expect(store.task(A, 'milk')?.title).toBe('Newer');
  resume.open();
  await store.flush();
  expect(store.controllerFor(A).getSnapshot()).toMatchObject({
    refusedEdit: edit, notice: expect.stringMatching(/not saved/i),
  });
  expect(store.task(A, 'milk')).toBeUndefined();
  expect(await serverTree(todos, B)).toContain('First');
});

describe('AccountStore: the browseable inventory (FX6, W8g I1/I2)', () => {
  const refused = (uid: string) => (call: string) => call === `PUT ${uid}.ics` && new HttpError('Forbidden', 403);
  const withoutWork = [
    { url: A, displayName: 'Home', readOnly: false, order: 1 },
    { url: RO, displayName: 'Shared', readOnly: true, order: 3 },
  ];

  it('a removed list with pending work feeds only its containerGone conflict, not tasks or list errors', async () => {
    const { todos, store, setLists } = setup();
    await store.refresh();
    todos.failWhen = (call) => call === 'PUT mail.ics' && new HttpError('Server error', 500);
    store.dispatch(B, { type: 'rename', uid: 'mail', title: 'Post' });
    await store.flush();
    expect(store.getSnapshot().listErrors[B]).toBeDefined();
    setLists(withoutWork);
    await store.refresh();
    const snap = store.getSnapshot();
    expect(store.isBrowseable(B)).toBe(false);
    expect(store.isBrowseable(A)).toBe(true);
    expect(snap.tasks.filter((t) => t.listUrl === B)).toEqual([]);
    expect(snap.listErrors[B]).toBeUndefined();
    expect(await listConflict(store, B, 'containerGone')).toMatchObject({
      object: { type: 'list', key: B, title: 'Work' },
      options: [{ id: 'recreate' }, { id: 'discard' }],
      detail: { texts: ['Post'] },
    });
    expect(snap.pending).toBe(1);
    expect(store.pendingCount()).toBe(1);
    // The retained controller keeps the work for the conflict.
    expect(store.task(B, 'mail')?.title).toBe('Post');
    await resolveList(store, B, 'containerGone', 'discard');
    expect(await listConflict(store, B, 'containerGone')).toBeUndefined();
    expect(store.getSnapshot().pending).toBe(0);
  });

  it('Recreate List makes the list again and sends its tasks as creates (#28)', async () => {
    const { todos, store, lists, setLists } = setup();
    await store.refresh();
    todos.failWhen = (call) => call === 'PUT mail.ics' && OFFLINE();
    store.dispatch(B, { type: 'rename', uid: 'mail', title: 'Post' });
    await store.flush();
    setLists(withoutWork);
    await store.refresh();
    todos.failWhen = undefined;
    for (const uid of ['report', 'mail']) todos.objects.delete(`${B}${uid}.ics`);
    const created: string[] = [];
    // The listing serves what was created (the fake server's MKCALENDAR).
    Object.assign(lists, {
      createList: async (input: { displayName: string; order?: number }, slug: string) => {
        created.push(slug);
        const made = { url: `${HOME}${slug}/`, displayName: input.displayName, readOnly: false, order: input.order };
        setLists([...withoutWork, made]);
        return made;
      },
    });
    await resolveList(store, B, 'containerGone', 'recreate');
    await store.sync();
    expect(created).toEqual(['work']);
    expect(store.collections.exists(B)).toBe(true);
    expect(store.isBrowseable(B)).toBe(true);
    expect(todos.icsOf('mail', B)).toContain('SUMMARY:Post');
    expect(todos.icsOf('report', B)).toContain('SUMMARY:Report');
    expect(store.getSnapshot().pending).toBe(0);
  });

  it('a list that comes back is browseable again and its tasks return', async () => {
    const { todos, store, setLists } = setup();
    await store.refresh();
    todos.failWhen = (call) => call === 'PUT mail.ics' && OFFLINE();
    store.dispatch(B, { type: 'rename', uid: 'mail', title: 'Post' });
    await store.flush();
    setLists(withoutWork);
    await store.refresh();
    setLists([...withoutWork, { url: B, displayName: 'Work', readOnly: false, order: 2 }]);
    todos.failWhen = undefined;
    await store.refresh();
    expect(store.isBrowseable(B)).toBe(true);
    expect(titlesOf(store).filter((t) => t.startsWith('B:'))).toEqual(['B:Report', 'B:Post']);
  });

  it('the controller of a removed list without pending work is detached: it refuses edits and sends nothing', async () => {
    const { todos, store, setLists } = setup();
    await store.refresh();
    const held = store.controllerFor(B); // e.g. the open list screen
    setLists(withoutWork);
    await store.refresh();
    todos.calls.length = 0;
    expect(held.dispatch({ type: 'rename', uid: 'mail', title: 'Post' })).toBe(false);
    expect(held.dispatch({ type: 'addAtEnd' })).toBe(false);
    await held.flush();
    expect(todos.calls).toEqual([]);
    expect(held.getSnapshot().readOnly).toBe(true);
    expect(store.getSnapshot().pending).toBe(0);
  });

  it('every list with refused writes has a readOnly conflict (Try Again, Discard) until it is resolved (I4)', async () => {
    const { todos, store, failLists } = setup();
    await store.refresh();
    todos.failWhen = (call) => (call === 'PUT mail.ics' || call === 'PUT milk.ics') && new HttpError('Forbidden', 403);
    store.dispatch(B, { type: 'rename', uid: 'mail', title: 'Post' });
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat milk' });
    await store.flush();
    failLists(new HttpError('Server error', 500)); // a later discovery error must not mask them
    await store.refresh();
    expect(store.getSnapshot().error).toBeDefined();
    expect(await listConflict(store, A, 'readOnly')).toMatchObject({
      object: { title: 'Home' }, options: [{ id: 'retry' }, { id: 'discard' }], detail: { texts: ['Oat milk'] },
    });
    expect(await listConflict(store, B, 'readOnly')).toMatchObject({ detail: { texts: ['Post'] } });
    expect(store.getSnapshot().listErrors).toEqual({}); // read and write failures only
    await store.controllerFor(B).revert('mail');
    expect(await listConflict(store, B, 'readOnly')).toBeUndefined();
    expect(await listConflict(store, A, 'readOnly')).toBeDefined();
    // Discard gives the refused write up (the server's version).
    await resolveList(store, A, 'readOnly', 'discard');
    expect(store.task(A, 'milk')?.title).toBe('Milk');
    expect(await listConflict(store, A, 'readOnly')).toBeUndefined();
  });

  it('Try Again on a refused write sends it again', async () => {
    const { todos, store } = setup();
    await store.refresh();
    todos.failWhen = refused('mail');
    store.dispatch(B, { type: 'rename', uid: 'mail', title: 'Post' });
    await store.flush();
    todos.failWhen = undefined;
    await listConflict(store, B, 'readOnly');
    await resolveList(store, B, 'readOnly', 'retry');
    await store.flush();
    expect(todos.icsOf('mail', B)).toContain('SUMMARY:Post');
    expect(await listConflict(store, B, 'readOnly')).toBeUndefined();
  });

  it('sync() reads every list first, then resends refused writes', async () => {
    const { todos, store } = setup();
    await store.refresh();
    todos.failWhen = refused('mail');
    store.dispatch(B, { type: 'rename', uid: 'mail', title: 'Post' });
    await store.flush();
    todos.failWhen = undefined;
    todos.calls.length = 0;
    todos.reports.length = 0;
    await store.flush(); // a plain flush leaves a refusal alone
    expect(todos.calls).toEqual([]);
    await store.sync();
    expect(todos.calls.at(-1)).toBe('PUT mail.ics');
    expect(todos.calls.slice(0, -1).every((call) => call === 'REPORT')).toBe(true);
    expect([...todos.reports].sort()).toEqual([A, B, RO].sort());
    expect(todos.icsOf('mail', B)).toContain('SUMMARY:Post');
    expect(await listConflict(store, B, 'readOnly')).toBeUndefined();
  });

  it('clearNotice(id) acknowledges only the notice that was shown', async () => {
    const { store } = setup();
    await store.refresh();
    await store.moveTask(A, 'missing', B);
    const first = store.getSnapshot();
    expect(first.notice).toBeDefined();
    expect(first.noticeId).toEqual(expect.any(Number));
    await store.moveTask(A, 'gone', B);
    const second = store.getSnapshot().noticeId;
    expect(second).not.toBe(first.noticeId);
    store.clearNotice(first.noticeId);
    expect(store.getSnapshot().notice).toBeDefined();
    store.clearNotice(second);
    expect(store.getSnapshot().notice).toBeUndefined();
  });
});

describe('AccountStore: typed titles at the membership transition (FX6 fix round 1, C1)', () => {
  const keptOf = (c: TaskListController) => c.getSnapshot().kept.map(({ uid, title }) => ({ uid, title }));
  const withoutWork = [
    { url: A, displayName: 'Home', readOnly: false, order: 1 },
    { url: RO, displayName: 'Shared', readOnly: true, order: 3 },
  ];

  it('a typed title with no queued write becomes work of the gone list and is never sent', async () => {
    const { todos, store, setLists } = setup();
    await store.refresh();
    const held = store.controllerFor(B);
    held.dispatch({ type: 'startEditing', uid: 'mail' });
    held.watchInput(() => ({ mail: 'Typed, not committed' })); // the screen's editor buffer
    expect(store.getSnapshot().pending).toBe(0);
    setLists(withoutWork);
    todos.calls.length = 0;
    await store.refresh();
    await held.flush();
    expect(todos.calls.filter((c) => !c.startsWith('REPORT'))).toEqual([]);
    expect(await listConflict(store, B, 'containerGone')).toMatchObject({ detail: { texts: ['Typed, not committed'] } });
    expect(store.getSnapshot().pending).toBe(1);
    expect(keptOf(held)).toEqual([{ uid: 'mail', title: 'Typed, not committed' }]);
    await resolveList(store, B, 'containerGone', 'discard');
    expect(await listConflict(store, B, 'containerGone')).toBeUndefined();
    expect(store.getSnapshot().pending).toBe(0);
  });

  it('a typed title on top of queued work is counted with it; blank or unchanged text is not', async () => {
    const { todos, store, setLists } = setup();
    await store.refresh();
    const held = store.controllerFor(B);
    todos.failWhen = (call) => call === 'PUT report.ics' && OFFLINE();
    store.dispatch(B, { type: 'rename', uid: 'report', title: 'Queued' });
    await store.flush();
    held.watchInput(() => ({ mail: 'Typed', report: 'Queued' }));
    held.watchInput(() => ({ mail: '   ' }));
    setLists(withoutWork);
    todos.calls.length = 0;
    await store.refresh();
    await held.flush();
    expect(todos.calls.filter((c) => !c.startsWith('REPORT'))).toEqual([]);
    expect(held.getSnapshot().pending).toBe(2);
    expect(await listConflict(store, B, 'containerGone')).toMatchObject({ detail: { texts: ['Queued', 'Typed'] } });
    expect(keptOf(held)).toEqual([{ uid: 'mail', title: 'Typed' }]);
  });

  const withWork = [...withoutWork, { url: B, displayName: 'Work', readOnly: false, order: 2 }];

  it('round 4: on rediscovery kept titles are never sent; queued writes are flushed as before (F3)', async () => {
    const { todos, store, setLists } = setup();
    await store.refresh();
    const held = store.controllerFor(B);
    todos.failWhen = (call) => call === 'PUT report.ics' && OFFLINE();
    store.dispatch(B, { type: 'rename', uid: 'report', title: 'Queued' });
    await store.flush();
    held.watchInput(() => ({ mail: 'Typed' }));
    setLists(withoutWork);
    await store.refresh();
    todos.failWhen = undefined;
    todos.tamper(`${B}mail.ics`, (ics) => ics.replace('SUMMARY:Mail', 'SUMMARY:Web mail')); // changed meanwhile
    todos.calls.length = 0;
    setLists(withWork);
    await store.refresh();
    await store.flush();
    await store.sync();
    expect(store.controllerFor(B)).toBe(held);
    expect(todos.calls.filter((c) => c.startsWith('PUT'))).toEqual(['PUT report.ics']);
    expect(todos.icsOf('report', B)).toContain('SUMMARY:Queued');
    expect(todos.icsOf('mail', B)).toContain('SUMMARY:Web mail');
    expect(store.task(B, 'mail')?.title).toBe('Web mail');
    expect(keptOf(held)).toEqual([{ uid: 'mail', title: 'Typed' }]);
    expect(store.getSnapshot().pending).toBe(1); // the kept title, until Copy/Discard
    held.discardKept(held.getSnapshot().kept[0].id);
    expect(store.getSnapshot().pending).toBe(0);
  });

  it('a second removal keeps both titles typed for the same task', async () => {
    const { todos, store, setLists } = setup();
    await store.refresh();
    const held = store.controllerFor(B);
    let stop = held.watchInput(() => ({ mail: 'First' }));
    setLists(withoutWork);
    await store.refresh();
    stop();
    setLists(withWork);
    await store.refresh();
    stop = held.watchInput(() => ({ mail: 'Second' })); // the list opened again, typed again
    setLists(withoutWork);
    todos.calls.length = 0;
    await store.refresh();
    await store.refresh();
    expect(keptOf(held)).toEqual([{ uid: 'mail', title: 'First' }, { uid: 'mail', title: 'Second' }]);
    expect(held.getSnapshot().pending).toBe(2);
    expect(await listConflict(store, B, 'containerGone')).toBeDefined();
    expect(todos.calls.filter((c) => !c.startsWith('REPORT'))).toEqual([]);
    stop();
  });

  it('staging happens once, as the list leaves: a later refresh neither repeats nor revives a discarded title', async () => {
    const { todos, store, setLists } = setup();
    await store.refresh();
    const held = store.controllerFor(B);
    todos.failWhen = (call) => call === 'PUT report.ics' && OFFLINE();
    store.dispatch(B, { type: 'rename', uid: 'report', title: 'Queued' });
    await store.flush();
    held.watchInput(() => ({ mail: 'Typed' })); // the unavailable screen still holds its buffer
    setLists(withoutWork);
    await store.refresh();
    expect(keptOf(held)).toEqual([{ uid: 'mail', title: 'Typed' }]);
    held.discardKept(held.getSnapshot().kept[0].id);
    await store.refresh();
    expect(keptOf(held)).toEqual([]);
    expect(held.getSnapshot().pending).toBe(1);
    expect(await listConflict(store, B, 'containerGone')).toMatchObject({ detail: { texts: ['Queued'] } });
  });

  it('round 5: Home can read and discard kept titles of an absent list, one or all, keeping queued work', async () => {
    const { todos, store, setLists } = setup();
    await store.refresh();
    const held = store.controllerFor(B);
    todos.failWhen = (call) => call === 'PUT report.ics' && OFFLINE();
    store.dispatch(B, { type: 'rename', uid: 'report', title: 'Queued' });
    await store.flush();
    held.watchInput(() => ({ mail: 'One', report: 'Two' }));
    setLists(withoutWork);
    await store.refresh();
    expect(store.keptTitles(B).map((k) => [k.listUrl, k.title])).toEqual([[B, 'One'], [B, 'Two']]);
    expect(store.getSnapshot().keptLists).toEqual([{ url: B, name: 'Work', count: 2 }]);
    expect(held.getSnapshot().pending).toBe(3);
    store.discardKept(B, store.keptTitles(B)[0].id);
    expect(store.keptTitles(B).map((k) => k.title)).toEqual(['Two']);
    store.discardKept(B); // all kept titles; the queued edit stays
    expect(store.keptTitles(B)).toEqual([]);
    expect(store.getSnapshot().keptLists).toEqual([]);
    expect(held.getSnapshot().pending).toBe(1);
    // An unknown list has none, and asking creates nothing.
    expect(store.keptTitles('https://cloud.test/nowhere/')).toEqual([]);
    store.discardKept('https://cloud.test/nowhere/');
    expect(store.getSnapshot().pending).toBe(1);
  });

  it('a list that stays listed never stages its editor text', async () => {
    const { store } = setup();
    await store.refresh();
    const held = store.controllerFor(B);
    held.watchInput(() => ({ mail: 'Typed' }));
    await store.refresh();
    expect(store.task(B, 'mail')?.title).toBe('Mail');
    expect(store.getSnapshot().pending).toBe(0);
  });
});

describe('AccountStore: renaming and deleting a tag everywhere (spec 7)', () => {
  /** Tags in A (trip: travel), B and the read-only list, as the server has them. */
  function tagged() {
    const ctx = setup();
    ctx.todos.seed('fly', createTodoIcs(task('fly', 'Fly', 8192, { tags: ['TRAVEL', 'work'] }), SEEDED), B);
    ctx.todos.seed('ro-trip', createTodoIcs(task('ro-trip', 'Shared trip', 2048, { tags: [' Travel '] }), SEEDED), RO);
    return ctx;
  }
  const tagsOn = (todos: MemoryTodoStore, uid: string, list = A) => parseTodo(todos.icsOf(uid, list)!)!.task.tags;

  it('editTag rewrites matching tasks in writable lists only', async () => {
    const { todos, store } = tagged();
    await store.refresh();
    const untouched = Object.fromEntries([...todos.objects].filter(([url]) => !/\/(trip|fly)\.ics$/.test(url)));
    todos.calls.length = 0;
    const result = await store.editTag('travel', 'Holiday');
    expect(result).toEqual({ changed: 2, skippedReadOnly: 1, failedLists: [] });
    expect(todos.calls.filter((c) => c.startsWith('PUT')).sort()).toEqual(['PUT fly.ics', 'PUT trip.ics']);
    expect(tagsOn(todos, 'trip')).toEqual(['Holiday']);
    expect(tagsOn(todos, 'fly', B)).toEqual(['Holiday', 'work']);
    // Every other object, the read-only list's included, is byte for byte what it was.
    for (const [url, obj] of Object.entries(untouched)) expect(todos.objects.get(url)).toEqual(obj);
    expect(store.task(RO, 'ro-trip')?.tags).toEqual([' Travel ']);
    expect(store.getSnapshot().pending).toBe(0);

    // Delete: the tag goes from every writable task that has it.
    const removed = await store.editTag('HOLIDAY', null);
    expect(removed).toEqual({ changed: 2, skippedReadOnly: 0, failedLists: [] });
    expect(tagsOn(todos, 'trip')).toEqual([]);
    expect(tagsOn(todos, 'fly', B)).toEqual(['work']);
  });

  it('editTag preserves unknown properties and PRIORITY', async () => {
    const { todos, store } = setup();
    const raw = todoIcs({
      UID: 'odd', DTSTAMP: '20261201T100000Z', SUMMARY: 'Odd one', PRIORITY: '1', 'X-OTHER-CLIENT;FOO=bar': 'keep me',
      CATEGORIES: 'travel,home', 'X-APPLE-SORT-ORDER': '4096', STATUS: 'NEEDS-ACTION',
    });
    todos.seed('odd', raw);
    await store.refresh();
    const result = await store.editTag('Travel', 'Trips');
    expect(result.changed).toBe(2); // trip and odd
    const after = todos.icsOf('odd')!;
    expect(changedNames(raw, after)).toEqual(['CATEGORIES', 'DTSTAMP', 'LAST-MODIFIED']);
    expect(after).toContain('PRIORITY:1');
    expect(after).toContain('X-OTHER-CLIENT;FOO=bar:keep me');
    expect(tagsOn(todos, 'odd')).toEqual(['Trips', 'home']);
  });

  it('editTag reports a failed list and continues', async () => {
    const { todos, store } = tagged();
    await store.refresh();
    todos.failWhen = (call) => call === 'PUT fly.ics' && new HttpError('Saving the task failed (HTTP 500)', 500);
    const result = await store.editTag('travel', 'Holiday');
    expect(result).toEqual({ changed: 2, skippedReadOnly: 1, failedLists: [B] });
    expect(tagsOn(todos, 'trip')).toEqual(['Holiday']); // the other list was still written
    expect(tagsOn(todos, 'fly', B)).toEqual(['TRAVEL', 'work']);
    expect(store.task(B, 'fly')?.tags).toEqual(['Holiday', 'work']); // kept locally, pending a retry
    todos.failWhen = undefined;
    await store.flush();
    expect(tagsOn(todos, 'fly', B)).toEqual(['Holiday', 'work']);
  });
  // Final review 3: a list that never loaded has no tasks to retag, so success would be a lie.
  it('editTag counts a writable list that never loaded as failed', async () => {
    const { todos, store } = tagged();
    const read = todos.listTodos.bind(todos);
    jest.spyOn(todos, 'listTodos').mockImplementation(async (url) => {
      if (url === B) throw new HttpError('Loading the list failed (HTTP 500)', 500);
      return read(url);
    });
    await store.refresh();
    expect(store.controllerFor(B).getSnapshot().loadedOnce).toBe(false);
    const result = await store.editTag('travel', 'Holiday');
    expect(result).toEqual({ changed: 1, skippedReadOnly: 1, failedLists: [B] });
    expect(tagsOn(todos, 'trip')).toEqual(['Holiday']); // the loaded list is still written
    expect(tagsOn(todos, 'fly', B)).toEqual(['TRAVEL', 'work']);
  });

  it('editTag counts a writable list whose last read failed as failed, but still writes what it has', async () => {
    const { todos, store } = tagged();
    await store.refresh();
    const read = todos.listTodos.bind(todos);
    jest.spyOn(todos, 'listTodos').mockImplementation(async (url) => {
      if (url === B) throw new HttpError('Loading the list failed (HTTP 500)', 500);
      return read(url);
    });
    await store.refresh({ full: true });
    expect(store.getSnapshot().listErrors[B]).toBeDefined();
    const result = await store.editTag('travel', 'Holiday');
    expect(result).toEqual({ changed: 2, skippedReadOnly: 1, failedLists: [B] });
    expect(tagsOn(todos, 'fly', B)).toEqual(['Holiday', 'work']);
  });

  it('editTag does not count a read-only list that never loaded', async () => {
    const { todos, store } = tagged();
    const read = todos.listTodos.bind(todos);
    jest.spyOn(todos, 'listTodos').mockImplementation(async (url) => {
      if (url === RO) throw new HttpError('Loading the list failed (HTTP 500)', 500);
      return read(url);
    });
    await store.refresh();
    const result = await store.editTag('travel', 'Holiday');
    expect(result).toEqual({ changed: 2, skippedReadOnly: 0, failedLists: [] });
  });
});

describe('AccountStore: offline cold start (C7)', () => {
  const DUE: DueItem[] = [
    { kind: 'deckCard', boardId: 1, boardTitle: 'Board', cardId: 7, stackId: 2, title: 'Card', due: '2026-12-15', done: null },
  ];
  const EMPTY = `${HOME}empty/`;
  const NEVER = `${HOME}never/`;
  const ALL = ['A:Plan trip', 'A:Book hotel', 'A:Compare prices', 'A:Pack bags', 'A:Milk', 'B:Report', 'B:Mail', 'R:Shared'];

  /**
   * A first session that read everything online (plus an empty list, and a list whose read
   * failed), then a new store over the same records while the network is gone.
   */
  async function restarted({ prepare }: { prepare?: (first: ReturnType<typeof setup>) => Promise<void> } = {}) {
    const records = new MemorySyncStore();
    let deckOffline = false;
    const dueItems = {
      listDueItems: jest.fn(async () => {
        if (deckOffline) throw OFFLINE();
        return DUE;
      }),
    };
    const first = setup({ dueItems, options: { records, conflicts: new ConflictCenter(records, () => NOW) } });
    first.todos.addList(EMPTY);
    first.todos.addList(NEVER);
    first.setLists([
      listEntry(B, 'Work', { order: 2 }),
      listEntry(A, 'Home', { order: 1 }),
      listEntry(RO, 'Shared', { readOnly: true, order: 3 }),
      listEntry(EMPTY, 'Empty', { order: 4 }),
      listEntry(NEVER, 'Never', { order: 5 }),
    ]);
    const read = first.todos.listTodos.bind(first.todos);
    jest.spyOn(first.todos, 'listTodos').mockImplementation(async (url) => {
      if (url === NEVER) throw new HttpError('Loading the list failed (HTTP 500)', 500);
      return read(url);
    });
    await first.store.refresh();
    await prepare?.(first);
    for (const url of [A, B, RO, EMPTY]) await first.store.controllerFor(url).persisted();
    const online = first.store.getSnapshot();
    first.store.dispose();

    first.failLists(OFFLINE());
    first.todos.failWhen = () => OFFLINE();
    deckOffline = true;
    const conflicts = new ConflictCenter(records, () => NOW);
    const store = new AccountStore({
      local: first.local, todos: first.todos, lists: first.lists, dueItems, now: () => NOW, records, conflicts,
    });
    return { ...first, online, records, conflicts, store };
  }

  it('shows the cached lists, tasks and due items (and Home counts) with no error text', async () => {
    const { store, online, lists } = await restarted();
    const calls = lists.calls;
    await store.hydrate();
    expect(lists.calls).toBe(calls); // from the device only
    let snap = store.getSnapshot();
    expect(snap.lists.map((l) => l.displayName)).toEqual(['Home', 'Work', 'Shared', 'Empty', 'Never']);
    expect(titlesOf(store)).toEqual(ALL);
    expect(snap.dueItems).toEqual(DUE);
    expect(snap.loadedOnce).toBe(true);
    expect(homeCounts(snap.tasks, snap.dueItems, { now: NOW })).toEqual(homeCounts(online.tasks, online.dueItems, { now: NOW }));

    await store.refresh();
    snap = store.getSnapshot();
    expect(snap).toMatchObject({ offline: true, signedOut: false, loading: false, loadedOnce: true, listErrors: {}, waitingCount: 0 });
    expect(snap.error).toBeUndefined();
    expect(snap.dueItemsError).toBeUndefined();
    expect(titlesOf(store)).toEqual(ALL);
    expect(snap.dueItems).toEqual(DUE);
  });

  it('an empty list that was read shows as loaded; a list never read does not', async () => {
    const { store } = await restarted();
    await store.hydrate();
    expect(store.controllerFor(EMPTY).getSnapshot()).toMatchObject({ loadedOnce: true, ui: { tasks: {} } });
    expect(store.controllerFor(NEVER).getSnapshot().loadedOnce).toBe(false);
  });

  it('counts the changes waiting while offline (the status line)', async () => {
    const { store } = await restarted();
    await store.refresh();
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat milk' });
    await store.flush();
    expect(store.getSnapshot()).toMatchObject({ offline: true, waitingCount: 1 });
    expect(store.getSnapshot().waitingCount).toBe(store.pendingCount());
    expect(store.getSnapshot().listErrors).toEqual({}); // the failed write is offline: no banner text
  });

  /** Milk renamed here and in the cloud: held on a `fields` conflict. */
  const overlap = async ({ store, todos }: ReturnType<typeof setup>) => {
    todos.tamper(`${A}milk.ics`, (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Soy Milk'));
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat Milk' });
    await store.flush();
    expect(store.controllerFor(A).isHeld('milk')).toBe(true);
  };

  it('a held task stays held over a restart, its conflict restored', async () => {
    const { store, conflicts } = await restarted({ prepare: overlap });
    await store.hydrate();
    expect(store.controllerFor(A).isHeld('milk')).toBe(true);
    expect(conflicts.has(conflictId({ kind: 'list', url: A }, 'milk', 'fields'))).toBe(true);
  });

  it('a hold whose conflict record was lost is released at startup', async () => {
    const { store, records } = await restarted({ prepare: overlap });
    const lost = await records.scan('conflict/');
    expect(lost).toHaveLength(1);
    await records.batch([], lost.map((r) => r.key));
    await store.hydrate();
    expect(store.controllerFor(A).isHeld('milk')).toBe(false);
    expect(store.getSnapshot().pending).toBe(1); // sent when back online
  });

  it('hydrates in order: conflicts, lists, queued moves and list records, orphan holds, then the first request', async () => {
    const { store, lists } = await restarted();
    const order: string[] = [];
    const track = <T extends object>(proto: T, name: keyof T & string, label: string) => {
      const original = proto[name] as unknown as (...args: unknown[]) => unknown;
      jest.spyOn(proto, name as never).mockImplementation(function (this: unknown, ...args: unknown[]) {
        order.push(label);
        const result = original.apply(this, args);
        if (result instanceof Promise) return result.then((value) => (order.push(label + ' done'), value));
        return result;
      } as never);
    };
    track(ConflictCenter.prototype, 'hydrate', 'conflicts');
    track(CollectionController.prototype, 'hydrate', 'collections');
    track(TransferRunner.prototype, 'hydrate', 'queue');
    track(TaskListController.prototype, 'hydrate', 'list');
    track(TaskListController.prototype, 'releaseOrphanHolds', 'orphans');
    const listing = lists.listTaskLists;
    lists.listTaskLists = () => (order.push('request'), listing());
    try {
      await store.refresh();
    } finally {
      jest.restoreAllMocks();
    }
    const first = (label: string) => order.indexOf(label);
    const last = (label: string) => order.lastIndexOf(label);
    expect(first('conflicts')).toBe(0);
    expect(last('conflicts done')).toBeLessThan(first('collections'));
    expect(first('collections done')).toBeLessThan(first('queue'));
    expect(first('queue done')).toBeLessThan(first('list'));
    expect(order.filter((l) => l === 'list done')).toHaveLength(5);
    expect(last('list done')).toBeLessThan(first('orphans'));
    expect(order.filter((l) => l === 'orphans')).toHaveLength(5);
    expect(last('orphans')).toBeLessThan(first('request'));
    expect(order.filter((l) => l === 'conflicts')).toHaveLength(1); // once per store
  });
  it("unreadable list records are a storage error on the account (sending list changes waits)", async () => {
    const { store, records } = await restarted();
    const scan = records.scan.bind(records);
    jest.spyOn(records, 'scan').mockImplementation(async (prefix, options) => {
      if (prefix === 'coll/') throw new Error('disk');
      return scan(prefix, options);
    });
    await store.hydrate();
    expect(store.getSnapshot().storageError).toBe("Saved list changes couldn't be read.");
    await store.refresh();
    expect(store.getSnapshot().storageError).toBe("Saved list changes couldn't be read."); // it stays: not an error to dismiss
  });

  it('a dispose during the cold start stops it: no list controller is made afterwards', async () => {
    const { store, records } = await restarted();
    const held = gate();
    const scan = records.scan.bind(records);
    jest.spyOn(records, 'scan').mockImplementation(async (prefix, options) => {
      if (prefix === 'conflict/') await held.promise;
      return scan(prefix, options);
    });
    const hydrate = jest.spyOn(TaskListController.prototype, 'hydrate');
    const dispose = jest.spyOn(TaskListController.prototype, 'dispose');
    const done = store.hydrate();
    await tick();
    store.dispose();
    held.open();
    await done;
    expect(hydrate).not.toHaveBeenCalled();
    // A controller asked for after dispose is disposed at once (no retry timer outlives the store).
    const late = store.controllerFor(A);
    expect(dispose.mock.contexts).toContain(late);
  });

  it('kept titles are not changes waiting: they never sync', async () => {
    const { store } = await restarted();
    await store.refresh();
    const controller = store.controllerFor(A);
    controller.watchInput(() => ({ milk: 'Typed' }));
    controller.setReadOnly(true, { preservePending: true });
    controller.stageInput();
    expect(store.keptCount()).toBe(1);
    expect(store.pendingCount()).toBe(1);
    expect(store.getSnapshot().waitingCount).toBe(0);
  });

  it('a Home write counts as waiting while it runs', async () => {
    const { store } = await restarted();
    const held = gate();
    const write = store.homeWrite(() => held.promise);
    expect(store.getSnapshot().waitingCount).toBe(1);
    held.open();
    await write;
    expect(store.getSnapshot().waitingCount).toBe(0);
  });

  it("a list's offline failure is the status line only while the account is offline", async () => {
    const { store, todos } = setup();
    await store.refresh();
    todos.failNext = (call) => (call === 'PUT milk.ics' ? OFFLINE() : false);
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat milk' });
    await store.flush();
    expect(store.getSnapshot()).toMatchObject({ offline: true, listErrors: {} });
    await store.refresh(); // the listing works again; the write still waits
    expect(store.getSnapshot().offline).toBe(false);
    expect(store.getSnapshot().listErrors[A]).toBe('Could not reach the server.');
  });
});

describe('AccountStore: the sync scheduler (E1)', () => {
  /** A stand-in for the scheduler's offline state. */
  function feed(offline = false) {
    const listeners = new Set<() => void>();
    const failures: unknown[] = [];
    const f = {
      offline,
      failures,
      getSnapshot: () => ({ offline: f.offline }),
      subscribe: (l: () => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      noteFailure: (err: unknown) => failures.push(err),
      set(value: boolean) {
        f.offline = value;
        for (const l of listeners) l();
      },
    };
    return f;
  }

  it("follows the scheduler's offline state (the one source) and reports its offline failures to it", async () => {
    const { store, failLists } = setup();
    const sync = feed(true);
    const undo = store.followSync(sync);
    expect(store.getSnapshot().offline).toBe(true);
    await store.refresh(); // a clean listing no longer clears it: the scheduler's pass does
    expect(store.getSnapshot().offline).toBe(true);
    sync.set(false);
    expect(store.getSnapshot().offline).toBe(false);
    failLists(OFFLINE());
    await store.refresh();
    expect(sync.failures).toHaveLength(1);
    expect(store.getSnapshot().offline).toBe(false); // until the scheduler says so
    expect(store.getSnapshot().error).toBeUndefined();
    sync.set(true);
    expect(store.getSnapshot().offline).toBe(true);
    undo();
    sync.set(false);
    expect(store.getSnapshot().offline).toBe(true);
  });

  it('a refresh without due items leaves them to the scheduler (step 6)', async () => {
    const listDueItems = jest.fn(async () => []);
    const { store } = setup({ dueItems: { listDueItems } });
    await store.refresh({ due: false });
    expect(listDueItems).not.toHaveBeenCalled();
    await store.refresh();
    expect(listDueItems).toHaveBeenCalledTimes(1);
  });

  it('notes local edits of tasks and of the lists themselves (`onEdit`), not views or loads', async () => {
    const onEdit = jest.fn();
    const { store } = setup({ options: { onEdit } });
    await store.refresh();
    expect(onEdit).not.toHaveBeenCalled();
    store.dispatch(A, { type: 'toggleCollapsed', uid: 'trip' });
    expect(onEdit).not.toHaveBeenCalled();
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat milk' });
    expect(onEdit).toHaveBeenCalledTimes(1);
    store.collections.update(A, { displayName: 'House' });
    expect(onEdit).toHaveBeenCalledTimes(2);
    store.collections.create({ displayName: 'New', color: '#FF0000' });
    expect(onEdit).toHaveBeenCalledTimes(3);
    store.collections.remove(B);
    expect(onEdit).toHaveBeenCalledTimes(4);
    await store.flush();
  });

  it('an edit whose conflict could not be stored is tried again by the backoff timer (review I1)', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    try {
      const conflictStore = new MemorySyncStore();
      const batch = conflictStore.batch.bind(conflictStore);
      const control = { fail: true };
      conflictStore.batch = (puts, deletes) => (control.fail ? Promise.reject(new Error('disk full')) : batch(puts, deletes));
      const conflicts = new ConflictCenter(conflictStore, () => NOW);
      const { store, todos } = setup({ options: { conflicts, records: new MemorySyncStore() } });
      const sync = new SyncScheduler({
        collections: store.collections, store,
        boards: { refresh: async () => ({ boards: [], since: 0 }), flush: async () => {} },
        boardControllers: () => [], refreshDue: async () => {}, stalled: () => store.stalled(),
      }, new ManualConnectivity(true));
      store.followSync(sync);
      sync.start();
      await jest.advanceTimersByTimeAsync(0); // the launch pass reads the lists
      await store.refresh();
      expect(store.stalled()).toBe(false);
      todos.tamper(A + 'milk.ics', (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Soy milk'));
      store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat milk' });
      await store.flush(); // the 412's merge conflicts; its record can't be stored
      expect(store.stalled()).toBe(true);
      await sync.run(); // still stalled: the backoff is armed
      expect(conflicts.getSnapshot().conflicts).toEqual([]);
      control.fail = false;
      await jest.advanceTimersByTimeAsync(5000);
      expect(conflicts.getSnapshot().conflicts).toHaveLength(1);
      expect(store.stalled()).toBe(false);
      sync.dispose();
      store.dispose();
    } finally {
      jest.useRealTimers();
    }
  });
});
