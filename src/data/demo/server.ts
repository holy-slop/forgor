import { createDemoAdapter } from '../backends/demo';
import type { BackendAdapter } from '../backends/types';
import { MemoryDeckServer, type DeckServerState } from '../deck/memoryServer';
import { HttpError } from '../errors';
import { errorCategory } from '../errorText';
import { defaultNewUid } from '../../model/tree';
import { MemoryTodoStore, type TodoStoreState } from '../memoryStore';
import type { SyncStore } from '../sync/store';
import { realTimers, type Timers } from '../timers';
import type { Workspace } from '../workspace';
import { MemoryListCollections, type ListCollectionsState } from './collections';
import { seedConflicts } from './conflictSeed';
import { createDemoDeckStore } from './deckBoard';
import { DEMO_LIST, DEMO_LISTS, demoEvent, WORK } from './sampleTasks';
import { createDemoStore } from './store';

/** The records the demo server's state lives in: the task store, the list collections, the Deck server. */
export const DEMO_RECORDS = { todos: 'demo/todos', lists: 'demo/lists', deck: 'demo/deck', instance: 'demo/instance' } as const;

/**
 * A change made outside a request (the seeded conflicts' cloud edits, which also save when they
 * are done) is saved this long after it (later ones join that save). A served request saves
 * before it answers.
 */
export const SAVE_DELAY_MS = 300;

/**
 * The Demo menu's controls over the demo server (docs/development.md, "Demo menu"), so offline
 * edits and recoveries can be tried on the phone without an account (the conflicts come with a
 * fresh demo server, `seedConflicts`). Faults are not the server's state: a restart comes back
 * online, with no move failing and every list listed.
 */
export interface DemoFaults {
  /** The network of all three servers: off, every request fails as `fetch` does offline. */
  readonly online: boolean;
  /** Turns the network on or off (`online`). */
  setOnline(online: boolean): void;
  /** Calls `listener` after any change made here (the Demo menu redraws); returns the undo. */
  subscribe(listener: () => void): () => void;
  /** The server refuses the next move of a task between lists (HTTP 403), once. */
  failNextMove(): void;
  /** The list (by its URL, `lists()`'s id) leaves the listings until the demo server is rebuilt, as if unshared elsewhere. */
  hideList(id: string): void;
  /**
   * Another app adds what Forgor doesn't show: a calendar event to the list Work (else the first
   * listed one), and to the first board (Launch Plan) an archived card with a comment and an
   * attachment, an attachment, a person and a start date on its first card, and someone it is shared with. Each call adds more.
   */
  addUnseen(): void;
  /** The lists Hide a List can hide: the listed ones, in listing order. */
  lists(): { id: string; name: string }[];
}

export interface DemoServer {
  /** The demo backend over these servers, with both parts (lists and boards). */
  adapter: BackendAdapter;
  faults: DemoFaults;
  /** Saves the servers' state now (it also saves by itself after each change). Never rejects: a failure is logged. */
  save(): Promise<void>;
  /** Deletes the demo records: the next `createDemoServer` seeds again. Nothing is saved after it. */
  clear(): Promise<void>;
  /**
   * The saved state was there but couldn't be read, so the sample data was seeded again (and
   * saved). The account shows that in Sync Issues, so it isn't replaced silently.
   */
  readonly restoreFailed: boolean;
  /**
   * The account key the workspace connects with (`'demo:<instance>'`): each seeded server has its
   * own instance id, kept through restores, so lists and boards kept at a Disconnect re-link only
   * to that same server, never to a fresh seed (docs/conflicts.md #54).
   */
  readonly account: string;
  /**
   * Seeded just now under a new instance id (not restored, nor seeded again after a failed
   * restore) and not asked for a clean start: the device that connects it first makes its
   * starting conflicts (`seedConflicts`).
   */
  readonly startsWithConflicts: boolean;
  /**
   * The demo's starting conflicts (`conflictSeed.ts`): passes of `workspace` (connected to this
   * server's adapter), edits there, edits on these servers as another device makes them. Saves
   * the servers when done. Rejects when it couldn't make them; the caller starts a clean demo.
   */
  seedConflicts(workspace: Workspace): Promise<void>;
}

export interface DemoServerOptions {
  /** The sample data's "today", the Deck server's clock and the seeded cloud edits' stamps. */
  now: () => Date;
  /** The device's records: the servers' state goes in `demo/…`. */
  records: SyncStore;
  /** False: a fresh seed starts without its conflicts (`startsWithConflicts`); true by default. */
  conflicts?: boolean;
  /** The save delay (real timers by default). */
  timers?: Timers;
  /** Categories only: never names, titles, URLs or raw messages. */
  log?: (message: string) => void;
  /** A new seed's instance id (`defaultNewUid` by default). */
  newId?: () => string;
}

interface Servers {
  todos: MemoryTodoStore;
  lists: MemoryListCollections;
  deck: MemoryDeckServer;
  /** The seeded server's instance id (missing in records saved before it existed). */
  instance?: string;
}

/** The list collections wired to the task store as a real server is: a new list is known, a deleted one takes its tasks. */
const listsOver = (todos: MemoryTodoStore, seed: typeof DEMO_LISTS) =>
  new MemoryListCollections(seed, (url) => todos.addList(url), (url) => todos.removeList(url));

function seed(now: () => Date): Servers {
  const todos = createDemoStore(now());
  return { todos, lists: listsOver(todos, DEMO_LISTS), deck: createDemoDeckStore(now(), now).server };
}

/** The servers as last saved; undefined without saved records. Throws on records it can't read. */
async function restore(records: SyncStore, now: () => Date): Promise<Servers | undefined> {
  const [todosState, listsState, deckState, instance] = await Promise.all([
    records.get<TodoStoreState>(DEMO_RECORDS.todos),
    records.get<ListCollectionsState>(DEMO_RECORDS.lists),
    records.get<DeckServerState>(DEMO_RECORDS.deck),
    records.get<unknown>(DEMO_RECORDS.instance),
  ]);
  if (todosState === undefined && listsState === undefined && deckState === undefined) return undefined;
  const todos = new MemoryTodoStore(DEMO_LIST.url);
  todos.restore(todosState!);
  const lists = listsOver(todos, []);
  lists.restore(listsState!);
  const deck = new MemoryDeckServer({ user: { uid: 'demo', displayName: 'You' }, now });
  deck.restore(deckState!);
  return { todos, lists, deck, instance: typeof instance === 'string' && instance ? instance : undefined };
}

/**
 * The demo server ("Use Demo Server"): the sample lists, tasks and boards on the memory servers,
 * persisted in the `demo/…` records so a connected demo survives a restart and the device's stored
 * remote refs keep pointing at the same items (ids, ETags and ctags carry on). Restores the saved
 * state, or seeds the sample data (`DEMO_LISTS`, `createDemoDeckStore`) when there is none or it
 * can't be read (`restoreFailed`), and saves that seed at once (a later seed would have other dates
 * under the same ETags). After that, a served request that changed something answers only once
 * that change is saved (a failed save is logged and never fails the request), so the device never
 * stores a result the server could lose to a crash; the seeded cloud edits save when they are done.
 */
export async function createDemoServer(options: DemoServerOptions): Promise<DemoServer> {
  const { now, records } = options;
  const timers = options.timers ?? realTimers;
  const log = options.log ?? (() => undefined);
  let restored: Servers | undefined;
  let restoreFailed = false;
  try {
    restored = await restore(records, now);
  } catch (error) {
    restoreFailed = true;
    log(`demo: restoring failed: ${errorCategory(error)}`);
  }
  const { todos, lists, deck, instance: kept } = restored ?? seed(now);
  // A seed (or saved state without one) gets a new instance id, saved with the state at once.
  const instance = kept ?? (options.newId ?? defaultNewUid)();
  const network = { online: true };
  todos.network = network;
  lists.network = network;
  deck.network = network;

  let tail: Promise<void> = Promise.resolve();
  let cancelSave: (() => void) | undefined;
  let cleared = false;

  const write = async () => {
    if (cleared) return;
    try {
      await records.batch([
        { key: DEMO_RECORDS.todos, value: todos.snapshot() },
        { key: DEMO_RECORDS.lists, value: lists.snapshot() },
        { key: DEMO_RECORDS.deck, value: deck.snapshot() },
        { key: DEMO_RECORDS.instance, value: instance },
      ]);
    } catch (error) {
      log(`demo: saving failed: ${errorCategory(error)}`);
    }
  };
  const save = (): Promise<void> => {
    cancelSave?.();
    cancelSave = undefined;
    return (tail = tail.then(write));
  };
  const changed = () => {
    if (cleared || cancelSave) return;
    cancelSave = timers.set(() => {
      cancelSave = undefined;
      void save();
    }, SAVE_DELAY_MS);
  };
  /** A change waiting for its save is saved now; else the save in progress (if any) is waited for. */
  const saved = (): Promise<void> => (cancelSave ? save() : tail);
  if (!restored || !kept) await save();
  todos.changed = changed;
  lists.changed = changed;
  deck.changed = changed;

  const adapter = createDemoAdapter({ lists, todos, deck }, { served: saved });
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  const faults: DemoFaults = {
    get online() {
      return network.online;
    },
    setOnline(online) {
      network.online = online;
      tell();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    failNextMove() {
      todos.failNextMove = new HttpError('Moving the task failed (HTTP 403)', 403);
      tell();
    },
    hideList(id) {
      lists.hidden.add(id);
      tell();
    },
    addUnseen() {
      const listed = lists.all().filter((list) => !lists.hidden.has(list.url));
      const list = listed.find((l) => l.url === WORK.url) ?? listed[0];
      const uid = defaultNewUid();
      if (list) todos.seed(uid, demoEvent(uid, now()), list.url);
      const board = deck.snapshot().boards.find((b) => !b.deletedAt && !b.archived);
      if (board) deck.addUnseen(board.id);
      tell();
    },
    lists: () => lists.all().filter((list) => !lists.hidden.has(list.url)).map((list) => ({ id: list.url, name: list.displayName })),
  };

  return {
    adapter,
    faults,
    account: `demo:${instance}`,
    restoreFailed,
    startsWithConflicts: !restored && !restoreFailed && options.conflicts !== false,
    async seedConflicts(workspace) {
      try {
        await seedConflicts({ workspace, backend: adapter.id, todos, lists, deck, now: now() });
      } finally {
        await saved();
      }
    },
    save,
    clear() {
      cleared = true;
      cancelSave?.();
      cancelSave = undefined;
      const done = tail.then(() => records.batch([], Object.values(DEMO_RECORDS)));
      tail = done.catch(() => undefined);
      return done;
    },
  };
}
