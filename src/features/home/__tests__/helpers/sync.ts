import type { BoardListController } from '../../../../data/deck';
import { ManualConnectivity } from '../../../../data/sync/connectivity';
import { SyncScheduler } from '../../../../data/sync/scheduler';

/** A real scheduler over a stand-in store: its passes read the store and the board list. */
export function mockSync(store: { refresh(options: { full?: boolean }): Promise<void>; flush(): Promise<void> }, boards: BoardListController) {
  return new SyncScheduler({
    // The stand-in's collections are flushed by the writes themselves.
    collections: { flush: async () => {} },
    store: { refresh: (options) => store.refresh(options), flush: () => store.flush(), runQueued: async () => {} },
    boards,
    boardControllers: () => [],
    refreshDue: async () => {},
  }, new ManualConnectivity(true));
}
