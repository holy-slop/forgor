import { createTodoIcs, parseTodo, todayList, type SmartListFilter, type Task } from '../../model';
import { AccountStore } from '../accountStore';
import type { TaskListInfo, TodoStore } from '../caldav';
import type { DueItem, DueItemsSource } from '../dueItems';
import { AuthError, HttpError } from '../errors';
import type { SmartListDefinition } from '../local';
import { MemoryTodoStore } from '../memoryStore';

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');
const HOME = 'memory://test/';
const A = `${HOME}home/`;
const B = `${HOME}work/`;
const RO = `${HOME}shared/`;

function task(uid: string, title: string, sortOrder: number, extra: Partial<Task> = {}): Task {
  return { uid, title, tags: [], completed: false, sortOrder, ...extra };
}

/** Records which list each REPORT was for. */
class RecordingStore extends MemoryTodoStore {
  readonly reports: string[] = [];
  gate?: Promise<void>;
  override async listTodos(listUrl: string) {
    this.reports.push(listUrl);
    await this.gate;
    return super.listTodos(listUrl);
  }
}

function setup({ withCtags = true, dueItems }: { withCtags?: boolean; dueItems?: DueItemsSource } = {}) {
  const todos = new RecordingStore(A, [B, RO]);
  todos.seed('trip', createTodoIcs(task('trip', 'Plan trip', 1024, { tags: ['travel'] }), SEEDED));
  todos.seed('hotel', createTodoIcs(task('hotel', 'Book hotel', 1024, { parentUid: 'trip' }), SEEDED));
  todos.seed('prices', createTodoIcs(task('prices', 'Compare prices', 1024, { parentUid: 'hotel' }), SEEDED));
  todos.seed('bags', createTodoIcs(task('bags', 'Pack bags', 2048, { parentUid: 'trip', completed: true }), SEEDED));
  todos.seed('milk', createTodoIcs(task('milk', 'Milk', 2048, { due: '2026-12-15' }), SEEDED));
  todos.seed('report', createTodoIcs(task('report', 'Report', 1024), SEEDED), B);
  todos.seed('mail', createTodoIcs(task('mail', 'Mail', 4096), SEEDED), B);
  todos.seed('shared', createTodoIcs(task('shared', 'Shared', 1024), SEEDED), RO);

  let infos: TaskListInfo[] = [
    { url: B, displayName: 'Work', readOnly: false, order: 2 },
    { url: A, displayName: 'Home', readOnly: false, order: 1 },
    { url: RO, displayName: 'Shared', readOnly: true, order: 3 },
  ];
  let listsFailure: unknown;
  const lists = {
    calls: 0,
    async listTaskLists() {
      lists.calls++;
      if (listsFailure) throw listsFailure;
      return infos.map((l) => (withCtags ? { ...l, ctag: todos.ctag(l.url) } : l));
    },
  };
  const store = new AccountStore({ todos, lists, dueItems, now: () => NOW });
  return {
    todos,
    lists,
    store,
    setLists: (next: TaskListInfo[]) => (infos = next),
    failLists: (err: unknown) => (listsFailure = err),
  };
}

const titlesOf = (store: AccountStore) => store.getSnapshot().tasks.map((t) => `${t.listUrl === A ? 'A' : t.listUrl === B ? 'B' : 'R'}:${t.task.title}`);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('AccountStore: loading', () => {
  it('loads every list in parallel and merges them in list order, each in tree order', async () => {
    const { todos, store } = setup();
    let open!: () => void;
    todos.gate = new Promise((resolve) => (open = resolve));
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
    expect(store.getSnapshot().listErrors).toEqual({ [A]: 'Request failed (HTTP 500)' });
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
    expect(store.getSnapshot()).toMatchObject({ signedOut: true, error: 'Sign in again (HTTP 401)' });

    const offline = setup();
    offline.failLists(new TypeError('Network request failed'));
    await offline.store.refresh();
    expect(offline.store.getSnapshot()).toMatchObject({ offline: true, signedOut: false, error: 'Could not reach the server' });
    offline.failLists(undefined);
    await offline.store.refresh();
    expect(offline.store.getSnapshot()).toMatchObject({ offline: false, error: undefined });
  });

  it('a failed write is classified too (offline flag, signed out on 401)', async () => {
    const { todos, store } = setup();
    await store.refresh();
    todos.failNext = (call) => (call === 'PUT milk.ics' ? new TypeError('Network request failed') : false);
    store.dispatch(A, { type: 'rename', uid: 'milk', title: 'Oat milk' });
    await store.flush();
    expect(store.getSnapshot().offline).toBe(true);
    todos.failNext = (call) => (call === 'PUT milk.ics' ? new HttpError('Saving the task failed (HTTP 401)', 401) : false);
    await store.flush();
    expect(store.getSnapshot().signedOut).toBe(true);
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
    expect(store.getSnapshot()).toMatchObject({ dueItems: [card], dueItemsError: 'Request failed (HTTP 500)', signedOut: false });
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

    expect(result).toEqual({ moved: ['trip', 'hotel', 'prices', 'bags'] });
    expect(todos.calls).toEqual(['MOVE trip.ics', 'MOVE hotel.ics', 'MOVE prices.ics', 'MOVE bags.ics', 'PUT trip.ics']);
    // Subtasks are byte-identical (RELATED-TO by UID is unaffected by the move) and kept their ETags.
    expect(todos.icsOf('hotel', B)).toBe(before.hotel);
    expect(todos.icsOf('prices', B)).toBe(before.prices);
    expect(todos.icsOf('bags', B)).toBe(before.bags);
    expect(['hotel', 'prices', 'bags'].map((uid) => todos.objects.get(`${B}${uid}.ics`)!.etag)).toEqual(etags.slice(1));
    expect(parseTodo(todos.icsOf('trip', B)!)!.task.sortOrder).toBe(4096 + 1024);
    expect(todos.icsOf('trip')).toBeUndefined();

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

  it('a failure mid-way reports what moved and refetches both lists', async () => {
    const { todos, store } = await loaded();
    todos.failNext = (call) => (call === 'MOVE prices.ics' ? new TypeError('Network request failed') : false);
    todos.reports.length = 0;

    const result = await store.moveTask(A, 'trip', B);

    expect(result).toEqual({
      moved: ['trip', 'hotel'],
      failed: { uid: 'prices', message: 'Could not reach the server' },
    });
    expect(todos.calls).toEqual(['MOVE trip.ics', 'MOVE hotel.ics', 'MOVE prices.ics', 'REPORT', 'REPORT']);
    expect(todos.reports.sort()).toEqual([A, B].sort());
    expect(titlesOf(store)).toEqual([
      'A:Compare prices', // its parent is in the other list now: top level here
      'A:Pack bags',
      'A:Milk',
      'B:Report', // same sort order as "Plan trip": the uid decides
      'B:Plan trip',
      'B:Book hotel',
      'B:Mail',
      'R:Shared',
    ]);
    expect(store.getSnapshot()).toMatchObject({
      moving: false,
      offline: true,
      notice: 'Moved 2 of 4 tasks. Could not reach the server',
    });
  });

  it('refuses without a request: same list, read-only lists, unknown task, UID already in the target', async () => {
    const { todos, store } = await loaded();
    expect(await store.moveTask(A, 'trip', A)).toEqual({ moved: [] });
    expect(await store.moveTask(A, 'trip', RO)).toEqual({ moved: [], failed: { message: 'This list is read-only.' } });
    expect(await store.moveTask(RO, 'shared', A)).toEqual({ moved: [], failed: { message: 'This list is read-only.' } });
    expect(await store.moveTask(A, 'nope', B)).toEqual({ moved: [], failed: { message: 'The task no longer exists.' } });
    todos.seed('hotel', createTodoIcs(task('hotel', 'Duplicate', 1024), SEEDED), B);
    await store.refresh();
    todos.calls.length = 0;
    expect(await store.moveTask(A, 'trip', B)).toEqual({
      moved: [],
      failed: { message: 'The target list already has a task with the same identity.' },
    });
    expect(todos.calls).toEqual([]);
    expect(store.getSnapshot().notice).toBe('The target list already has a task with the same identity.');
    store.clearNotice();
    expect(store.getSnapshot().notice).toBeUndefined();
  });

  it('refuses when an edit could not be saved first', async () => {
    const { todos, store } = await loaded();
    const offline = (call: string) => (call === 'PUT hotel.ics' ? new TypeError('Network request failed') : false);
    todos.failNext = offline;
    store.dispatch(A, { type: 'rename', uid: 'hotel', title: 'Book a hotel' });
    await store.flush();
    todos.failNext = offline; // the move saves first (one more attempt): that fails too
    const result = await store.moveTask(A, 'trip', B);
    expect(result).toEqual({ moved: [], failed: { message: 'Changes to this task are not saved yet. Try again.' } });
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
