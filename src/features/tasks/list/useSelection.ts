import { useCallback, useState } from 'react';
import type { ListSource } from '../../sources';
import { bulkEdit, clearTasks, type Bulk } from '../listLogic';

/** Multi-select state: undefined while not selecting. */
export function useSelection() {
  const [selection, setSelection] = useState<Set<string>>();
  const toggle = useCallback((uid: string) => {
    setSelection((prev) => {
      if (!prev) return prev;
      const next = new Set(prev);
      if (!next.delete(uid)) next.add(uid);
      return next;
    });
  }, []);
  return { selection, setSelection, toggle };
}

/**
 * Applies a bulk action to the selected reminders: Clear deletes the cleared reminders as a Clear
 * (their open subtasks stay), the rest is one edit; a just-completed row lingers when completed
 * rows are hidden.
 */
export function useBulkApply(controller: ListSource, linger: (uid: string) => void) {
  return function apply(targets: string[], action: Bulk) {
    if (action === 'clear') return clearTasks(controller, targets);
    const tasks = bulkEdit(controller.getSnapshot().ui.tasks, targets, action, new Date());
    if (!controller.dispatch({ type: 'setTasks', tasks })) return false;
    if (action === 'complete' && !controller.getSnapshot().ui.showCompleted)
      for (const id of targets) if (tasks[id]?.completed) linger(id);
    return true;
  };
}
