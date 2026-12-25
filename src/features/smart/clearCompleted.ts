import { clearIds, clearTasks } from '../tasks/listLogic';
import type { AccountSource } from '../sources';

/**
 * Clears completed reminders older than `months` (0: all) from every writable list, like each
 * list's own Clear Completed (`clearTasks`): surviving open subtasks move up first, then the
 * cleared reminders are deleted as a Clear.
 */
export function clearCompleted(account: AccountSource, months: number): void {
  const timestamp = new Date();
  for (const list of account.lists()) {
    const source = account.listSource(list.url);
    const snap = source.getSnapshot();
    if (snap.readOnly) continue;
    const ids = clearIds(snap.ui.tasks, months, timestamp);
    if (ids.length) clearTasks(source, ids);
  }
}
