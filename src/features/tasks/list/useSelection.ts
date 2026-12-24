import { useState } from 'react';
import type { TaskListController } from '../../../data/taskListController';
import { bulkEdit, clearVerified, type Bulk } from '../listLogic';

/** Multi-select state: undefined while not selecting. */
export function useSelection() {
  const [selection, setSelection] = useState<Set<string>>();
  function toggle(uid: string) {
    setSelection((prev) => {
      if (!prev) return prev;
      const next = new Set(prev);
      if (!next.delete(uid)) next.add(uid);
      return next;
    });
  }
  return { selection, setSelection, toggle };
}

/**
 * Applies a bulk action to the selected reminders: Clear is verified against the server's
 * state, the rest is one edit; a just-completed row lingers when completed rows are hidden.
 */
export function useBulkApply(
  controller: TaskListController,
  notify: (message: string) => void,
  linger: (uid: string) => void,
) {
  return function apply(targets: string[], action: Bulk) {
    if (action === 'clear') {
      void clearVerified(controller, targets, notify);
      return true;
    }
    const tasks = bulkEdit(controller.getSnapshot().ui.tasks, targets, action, new Date());
    if (!controller.dispatch({ type: 'setTasks', tasks })) return false;
    if (action === 'complete' && !controller.getSnapshot().ui.showCompleted)
      for (const id of targets) if (tasks[id]?.completed) linger(id);
    return true;
  };
}
