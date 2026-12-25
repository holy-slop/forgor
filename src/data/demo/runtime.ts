import type { MemoryDeckStore } from '../deck/memoryStore';
import { LocalMeta, MemoryKeyValueStore } from '../local';
import type { MemoryTodoStore } from '../memoryStore';
import { ManualConnectivity } from '../sync/connectivity';
import { MemorySyncStore } from '../sync/store';
import { SyncedAccount } from '../syncedAccount';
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
 * One demo session ("Try with sample data"): the sample lists and boards on memory servers, run
 * exactly as an account is (`SyncedAccount`: records, conflicts, the board cache and controllers,
 * connectivity and the sync scheduler, all in memory), with the Demo menu's network switch and fault
 * hooks (`faults`). Call `start` once mounted and `dispose` when the demo is left.
 */
interface DemoBackend {
  todos: MemoryTodoStore;
  lists: MemoryListCollections;
  deck: MemoryDeckStore;
}

export class DemoRuntime extends SyncedAccount<DemoBackend> {
  readonly local: MemoryKeyValueStore;
  readonly todos: MemoryTodoStore;
  readonly connectivity: ManualConnectivity;
  readonly faults: DemoFaults;

  constructor(options: DemoOptions = {}) {
    const now = options.now ?? new Date();
    // The memory servers read the Demo menu's network switch: off, they fail as `fetch` does.
    const network = { online: true };
    const todos = createDemoStore(now);
    todos.network = network;
    const lists = new MemoryListCollections(DEMO_LISTS, (url) => todos.addList(url));
    lists.network = network;
    const deck = createDemoDeckStore(now, options.clock);
    deck.server.network = network;
    const local = new MemoryKeyValueStore();
    const connectivity = new ManualConnectivity(true);
    const hooks: { faults?: DemoFaults } = {};
    super({ todos, lists, deck }, { local, meta: new LocalMeta(local), records: new MemorySyncStore(), connectivity }, {
      refreshing: (full) => hooks.faults?.refreshing(full),
    });
    this.local = local;
    this.todos = todos;
    this.connectivity = connectivity;
    this.faults = new DemoFaults({
      connectivity,
      network,
      todos,
      lists,
      deck: deck.server,
      store: this.store,
      boards: () => [...this.controllers.values()],
      sync: this.sync,
      now: options.clock,
    });
    hooks.faults = this.faults;
  }

  /** Stops the scheduler, the fault timers and the controllers: nothing runs after it. */
  override dispose(): void {
    super.dispose();
    this.faults.dispose();
  }
}

export function createDemo(options: DemoOptions = {}): DemoRuntime {
  return new DemoRuntime(options);
}
