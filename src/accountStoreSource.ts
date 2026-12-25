import type { AccountStore } from './data/accountStore';
import type { LocalMeta } from './data/local';
import type { AccountSource } from './features/sources';

/**
 * Root's account source over the old account store, for the task screens, Home, smart results and
 * the details sheet; deleted when Root moves to the workspace. Kept out of `Root.tsx` so tests can
 * use it. A move that did not complete (refused, partial or unverified) rejects with the store's
 * notice. List changes are queued in the store's `CollectionController` (the sync scheduler sends
 * them); `meta` keeps a list's icon on the device too (some servers refuse the property) and
 * renames the recent tags after a tag edit.
 */
export function accountSourceFor(store: AccountStore, meta?: LocalMeta): AccountSource {
  const { collections } = store;
  const keepIcon = (url: string, icon: string | undefined) => {
    if (icon !== undefined) void meta?.setIcon(url, icon).catch(() => {});
  };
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
    createList({ name, color, icon }) {
      const url = collections.create({ displayName: name, color, ...(icon ? { icon } : {}) });
      keepIcon(url, icon);
      return url;
    },
    updateList(url, patch) {
      collections.update(url, patch);
      keepIcon(url, patch.icon);
    },
    reorderLists(urls) {
      const lists = store.getSnapshot().lists;
      urls.forEach((url, order) => {
        if (lists.find((l) => l.url === url)?.order !== order) collections.update(url, { order });
      });
    },
    // The store forgets the list's device data once its delete went out; a refusal rejects.
    async deleteList(url) {
      collections.remove(url);
      await collections.flush();
      const failure = collections.failure(url);
      if (failure) throw failure;
    },
    async editTag(from, to) {
      const { changed } = await store.editTag(from, to);
      await meta?.renameRecentTag(from, to).catch(() => {});
      return { changed };
    },
    dispatch: (url, action) => store.dispatch(url, action),
  };
}
