import type { AccountStore } from '../../data/accountStore';
import { withoutMoving } from '../../data/movingLocks';
import { clearIds, clearVerified } from '../tasks/listLogic';

/**
 * Clears completed reminders older than `months` (0: all) from every writable list. Returns the
 * message to show when it stopped early (a list with unsaved or refused edits, or a failed clear).
 */
export async function clearCompleted(store: AccountStore, months: number): Promise<string | undefined> {
  const timestamp = new Date();
  const candidates = store.getSnapshot().lists.flatMap((list) => {
    const snap = store.controllerFor(list.url).getSnapshot();
    if (snap.readOnly) return [];
    // A subtree a queued move takes away is not this list's to clear.
    const ids = clearIds(withoutMoving(snap.ui.tasks, snap.movingTo), months, timestamp);
    return ids.length ? [{ list, snap, ids }] : [];
  });
  for (const { list, snap, ids } of candidates) {
    if (snap.reserved || (snap.refusedEdit && ids.includes(snap.refusedEdit.uid))) {
      return 'Open ' + list.displayName + ' and resolve unsaved edits before clearing reminders.';
    }
  }
  let firstStop: string | undefined;
  for (const { list, ids } of candidates) {
    await clearVerified(store.controllerFor(list.url), ids, (message) => {
      firstStop ??= message;
    });
  }
  return firstStop;
}
