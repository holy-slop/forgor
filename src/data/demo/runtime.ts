import { AccountStore } from '../accountStore';
import { BoardListController, DeckDueItemsSource, LiveBoards, type BoardControllerFor } from '../deck';
import { LocalMeta, MemoryKeyValueStore } from '../local';
import { ConflictCenter } from '../sync/conflicts';
import { ManualConnectivity } from '../sync/connectivity';
import { SyncScheduler } from '../sync/scheduler';
import { MemorySyncStore } from '../sync/store';
import { MemoryListCollections } from './collections';
import { createDemoDeckStore } from './deckBoard';
import { DemoFaults } from './faults';
import { DEMO_LISTS } from './sampleTasks';
import { createDemoStore } from './store';

export interface DemoOptions {
  /** The sample data's "today". */
  now?: Date;
  /** The Deck server's clock and the cloud edits' stamps. */
  clock?: () => Date;
}

/**
 * One demo session ("Try with sample data"): the sample lists and boards in memory, run like an
 * account (records, conflicts, connectivity and the sync scheduler in memory), with the Demo menu's
 * network switch and fault hooks (`faults`). Call `start` once mounted and `dispose` when the demo
 * is left. The board controllers are the screens' (`controllers`, filled by the signed-in screen's
 * factory): the scheduler flushes their queued ops when the demo goes back online.
 */
export class DemoRuntime {
  readonly local = new MemoryKeyValueStore();
  readonly meta = new LocalMeta(this.local);
  readonly todos;
  readonly lists;
  readonly deck;
  readonly store: AccountStore;
  readonly boards: BoardListController;
  /** The screens' board controllers (counted as the account's unsent work, as the runtime's). */
  readonly controllers = new LiveBoards();
  readonly connectivity = new ManualConnectivity(true);
  readonly sync: SyncScheduler;
  readonly faults: DemoFaults;
  /** Tag edits made without a board listing are planned again over the next one, on these controllers. */
  readonly replayTo = { set: (controllerFor: BoardControllerFor) => { this.controllerFor = controllerFor; } };
  private controllerFor: BoardControllerFor | undefined;
  private readonly undo: (() => void)[] = [];

  constructor(options: DemoOptions = {}) {
    const now = options.now ?? new Date();
    const network = { online: true };
    this.todos = createDemoStore(now);
    this.todos.network = network;
    this.lists = new MemoryListCollections(DEMO_LISTS, (url) => this.todos.addList(url));
    this.lists.network = network;
    this.deck = createDemoDeckStore(now, options.clock);
    this.deck.server.network = network;
    const records = new MemorySyncStore();
    this.store = new AccountStore({
      local: this.local,
      todos: this.todos,
      lists: this.lists,
      dueItems: new DeckDueItemsSource(this.deck),
      records,
      conflicts: new ConflictCenter(records),
      connectivity: this.connectivity,
    });
    this.boards = new BoardListController({ api: this.deck, conflicts: this.store.conflicts });
    this.undo.push(this.store.countPending(this.boards));
    this.undo.push(this.store.countPending(this.controllers));
    const boards = () => [...this.controllers.values()];
    this.sync = new SyncScheduler({
      collections: this.store.collections,
      store: {
        refresh: (o) => {
          this.faults.refreshing(o.full ?? false);
          return this.store.refresh(o);
        },
        flush: () => this.store.flush(),
        runQueued: () => this.store.runQueued(),
      },
      boards: this.boards,
      boardControllers: boards,
      replayTagEdits: (listing) => this.controllerFor ? this.store.tagEdits.replay(listing, this.controllerFor) : Promise.resolve(),
      refreshDue: () => this.store.refreshDueItems(),
      stalled: () => this.store.stalled() || this.boards.stalled() || boards().some((board) => board.stalled()),
      deckPending: () => this.boards.getSnapshot().pending > 0 || this.store.tagEdits.count > 0 ||
        boards().some((board) => board.getSnapshot().pending > 0),
    }, this.connectivity);
    this.undo.push(this.store.followSync(this.sync));
    this.faults = new DemoFaults({
      connectivity: this.connectivity,
      network,
      todos: this.todos,
      lists: this.lists,
      deck: this.deck.server,
      store: this.store,
      boards,
      sync: this.sync,
      now: options.clock,
    });
  }

  /** The launch pass, then the scheduler's triggers (going online, backoff). Call once. */
  start(): void {
    this.sync.start();
  }

  /** Stops the scheduler, the fault timers and the controllers: nothing runs after it. */
  dispose(): void {
    this.sync.dispose();
    this.faults.dispose();
    for (const undo of this.undo.splice(0)) undo();
    for (const controller of this.controllers.values()) controller.dispose();
    this.controllers.clear();
    this.boards.dispose();
    this.store.dispose();
  }
}

export function createDemo(options: DemoOptions = {}): DemoRuntime {
  return new DemoRuntime(options);
}
