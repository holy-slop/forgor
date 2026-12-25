import type { AccountStore } from './data/accountStore';
import type { AccountSource } from './features/sources';

/**
 * Root's account source over the old account store, for the task screens and the details sheet;
 * deleted when Root moves to the workspace. Kept out of `Root.tsx` so tests can use it.
 * A move that did not complete (refused, partial or unverified) rejects with the store's notice.
 */
export function accountSourceFor(store: AccountStore): AccountSource {
  return {
    subscribe: (listener) => store.subscribe(listener),
    lists: () => store.getSnapshot().lists,
    tasks: () => store.getSnapshot().tasks,
    listSource: (url) => store.controllerFor(url),
    task: (url, uid) => store.task(url, uid),
    async moveTask(from, uid, to) {
      const result = await store.moveTask(from, uid, to);
      // Queued offline: it moves once the app is back online.
      if ((result.placement !== 'done' && result.placement !== 'queued') || result.remaining.length || result.failed) {
        const message = store.getSnapshot().notice ?? result.failed?.message ?? 'The move is incomplete. Tap Done to retry.';
        store.clearNotice();
        throw new Error(message);
      }
      return { uid };
    },
  };
}
