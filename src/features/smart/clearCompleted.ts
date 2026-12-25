import type { AccountStore } from '../../data/accountStore';
import { withoutMoving } from '../../data/movingLocks';
import type { TaskListController } from '../../data/taskListController';
import { clearIds, withoutCleared } from '../tasks/listLogic';

/**
 * Clear on one of the old controllers, verified against the server: a flush can resolve after
 * taking a 412 server copy or leaving a failed PUT dirty, so the original parents stay until the
 * server confirms the lifted branches. Goes when smart results move to the account source.
 */
export async function clearVerified(
  controller: TaskListController,
  ids: string[],
  notice: (message: string) => void,
) {
  const before = controller.getSnapshot().ui.tasks;
  const stop = () => notice('Clear stopped. Could not verify the reminder hierarchy. Review and try again.');
  await controller.flush();
  if (controller.getSnapshot().pending || controller.getSnapshot().ui.tasks !== before) return stop();
  const result = withoutCleared(before, ids);
  const lifted = { ...before, ...result };
  const changed = Object.values(result).filter((task) => task.parentUid !== before[task.uid].parentUid);
  if (changed.length) {
    if (!controller.dispatch({ type: 'setTasks', tasks: lifted })) return stop();
    await controller.flush();
    const snap = controller.getSnapshot();
    if (
      snap.pending ||
      snap.ui.tasks !== lifted ||
      changed.some((task) => {
        const entry = controller.serverEntry(task.uid);
        return !entry || entry.task.parentUid !== task.parentUid;
      })
    )
      return stop();
  }
  // A Clear, not a user delete: the write skips a task the server reopened meanwhile (#24).
  if (!controller.deleteTasks(ids.filter((id) => !result[id] && before[id]), 'clear')) stop();
}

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
