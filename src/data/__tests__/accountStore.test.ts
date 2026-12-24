import { createTodoIcs, parseTodo, todayList, type SmartListFilter, type Task } from '../../model';
import { AccountStore } from '../accountStore';
import { PreconditionFailedError, type TaskListInfo, type TodoStore } from '../caldav';
import type { DueItem, DueItemsSource } from '../dueItems';
import { AuthError, HttpError } from '../errors';
import { MemoryKeyValueStore, type SmartListDefinition } from '../local';
import { conflictId, type Conflict } from '../sync/conflicts';
import { MemoryTodoStore } from '../memoryStore';
import type { TaskListController } from '../taskListController';
import { changedNames } from '../../model/__tests__/icsDiff';
import { instrument, listEntry, todoIcs } from './helpers/caldav';

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');
const HOME = 'memory://test/';
const A = `${HOME}home/`;
const B = `${HOME}work/`;
const RO = `${HOME}shared/`;
const OFFLINE = () => new TypeError('Network request failed');
const MARKER = 'SENSITIVE-MARKER';

function task(uid: string, title: string, sortOrder: number, extra: Partial<Task> = {}): Task {
  return { uid, title, tags: [], completed: false, sortOrder, ...extra };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/** Records which list each REPORT was for; REPORTs and single MOVEs can be held. */
class RecordingStore extends MemoryTodoStore {
  readonly reports: string[] = [];
  reportGate?: Promise<void>;
  holdMove?: { name: string; until: Promise<void> };
  /** The answer carries the data of the moment it was sent, even when it is held. */
  override async listTodos(listUrl: string) {
    this.reports.push(listUrl);
    const data = await super.listTodos(listUrl);
    await this.reportGate;
    return data;
  }
  override async moveTodo(obj: { url: string; etag: string }, targetListUrl: string) {
    if (this.holdMove && obj.url.endsWith(`/${this.holdMove.name}`)) await this.holdMove.until;
    return super.moveTodo(obj, targetListUrl);
  }
}

function setup({
  withCtags = true,
  dueItems,
  log,
}: { withCtags?: boolean; dueItems?: DueItemsSource; log?: (m: string) => void } = {}) {
  const todos = instrument(new RecordingStore(A, [B, RO]));
  todos.seed('trip', createTodoIcs(task('trip', 'Plan trip', 1024, { tags: ['travel'] }), SEEDED));
  todos.seed('hotel', createTodoIcs(task('hotel', 'Book hotel', 1024, { parentUid: 'trip' }), SEEDED));
  todos.seed('prices', createTodoIcs(task('prices', 'Compare prices', 1024, { parentUid: 'hotel' }), SEEDED));
  todos.seed('bags', createTodoIcs(task('bags', 'Pack bags', 2048, { parentUid: 'trip', completed: true }), SEEDED));
  todos.seed('milk', createTodoIcs(task('milk', 'Milk', 2048, { due: '2026-12-15' }), SEEDED));
  todos.seed('report', createTodoIcs(task('report', 'Report', 1024), SEEDED), B);
  todos.seed('mail', createTodoIcs(task('mail', 'Mail', 4096), SEEDED), B);
  todos.seed('shared', createTodoIcs(task('shared', 'Shared', 1024), SEEDED), RO);

  let infos: TaskListInfo[] = [
    listEntry(B, 'Work', { order: 2 }),
    listEntry(A, 'Home', { order: 1 }),
    listEntry(RO, 'Shared', { readOnly: true, order: 3 }),
  ];
  let listsFailure: unknown;
  let listsGate: Promise<void> | undefined;
  const lists = {
    calls: 0,
    async listTaskLists() {
      lists.calls++;
      await listsGate;
      if (listsFailure) throw listsFailure;
      return infos.map((l) => (withCtags ? { ...l, ctag: todos.ctag(l.url) } : l));
    },
  };
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ local, todos, lists, dueItems, now: () => NOW, log });
  return {
    todos,
    lists,
    local,
    store,
    setLists: (next: TaskListInfo[]) => (infos = next),
    failLists: (err: unknown) => (listsFailure = err),
    holdLists: (until: Promise<void> | undefined) => (listsGate = until),
  };
}

const COLLECTIONS = { kind: 'collections' } as const;
/** The list-level conflict of this kind, once the conflict writes have finished. */
async function listConflict(store: AccountStore, url: string, kind: Conflict['kind']) {
  await store.collections.settled();
  return store.conflicts.getSnapshot().conflicts.find((c) => c.id === conflictId(COLLECTIONS, url, kind));
}
const resolveList = (store: AccountStore, url: string, kind: Conflict['kind'], option: string) =>
  store.conflicts.resolve(conflictId(COLLECTIONS, url, kind), { kind: 'option', option });

const titlesOf = (store: AccountStore) =>
  store.getSnapshot().tasks.map((t) => `${t.listUrl === A ? 'A' : t.listUrl === B ? 'B' : 'R'}:${t.task.title}`);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The persisted tree of a list: "title" per task, indented by depth, in sibling order. */
async function serverTree(todos: MemoryTodoStore, listUrl: string): Promise<string[]> {
  const tasks = (await todos.listTodos(listUrl)).map((o) => parseTodo(o.ics)!.task);
  const out: string[] = [];
  const walk = (parent: string | undefined, depth: number) => {
    const kids = tasks
      .filter((t) => (parent === undefined ? !t.parentUid || !tasks.some((p) => p.uid === t.parentUid) : t.parentUid === parent))
      .sort((x, y) => x.sortOrder - y.sortOrder || (x.uid < y.uid ? -1 : 1));
    for (const t of kids) {
      out.push(`${'  '.repeat(depth)}${t.title}${parent === undefined && t.parentUid ? ' (dangling parent)' : ''}`);
      walk(t.uid, depth + 1);
    }
  };
  walk(undefined, 0);
  return out;
}

const TRIP_IN_B = ['Report', 'Mail', 'Plan trip', '  Book hotel', '    Compare prices', '  Pack bags'];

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
    expect(offline.store.getSnapshot()).toMatchObject({
      offline: true,
      signedOut: false,
      error: 'Could not reach the server.',
    });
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
    expect(store.getSnapshot()).toMatchObject({ offline: true, dueItemsError: 'Could not reach the server.' });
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

describe('AccountStore: moving a task with its subtasks to another list', () => {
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

describe('AccountStore: move failures and recovery', () => {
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

describe('AccountStore transfer regressions', () => {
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

describe('AccountStore: the browseable inventory (FX6, W8g I1/I2)', () => {
  const refused = (uid: string) => (call: string) => call === `PUT ${uid}.ics` && new HttpError('Forbidden', 403);
  const withoutWork = [
    { url: A, displayName: 'Home', readOnly: false, order: 1 },
    { url: RO, displayName: 'Shared', readOnly: true, order: 3 },
  ];

  it('a removed list with pending work feeds only its containerGone conflict, not tasks or list errors', async () => {
    const { todos, store, setLists } = setup();
    await store.refresh();
    todos.failWhen = (call) => call === 'PUT mail.ics' && OFFLINE();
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
    failLists(OFFLINE()); // a later discovery error must not mask them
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
