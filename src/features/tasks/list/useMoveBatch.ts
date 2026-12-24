import { useRef, useState } from 'react';
import type { TaskListController } from '../../../data/taskListController';
import type { HomeServices } from '../../home/useHome';
import { blocksMove, moveBatch, type MoveBatch } from '../listLogic';

/**
 * The Move to List run of a list screen: the batch (kept for Retry), whether it is running and
 * one owner at a time.
 */
export function useMoveBatch(controller: TaskListController, store: HomeServices['store']) {
  const owner = useRef(false);
  const [moving, setMoving] = useState(false);
  const [batch, setBatch] = useState<MoveBatch>();
  async function run(plan: MoveBatch) {
    if (owner.current) return;
    owner.current = true;
    setMoving(true);
    setBatch(plan);
    try {
      const result = await moveBatch(
        plan,
        async (from, uid, to) => {
          const current = controller.getSnapshot();
          if (blocksMove(plan, current.ui.tasks, current.refusedEdit?.uid) || store.getSnapshot().moving)
            return {
              placement: 'none',
              remaining: [uid],
              moved: [],
              failed: { message: 'Resolve unsaved changes before moving.' },
            };
          const response = await store.moveTask(from, uid, to);
          const notice = store.getSnapshot().notice;
          // A queued move (offline) is pending, not failed: no notice belongs to it.
          const incomplete = response.failed || response.remaining.length || response.placement !== 'done';
          if (notice && response.placement !== 'queued' && incomplete) {
            store.clearNotice();
            return { ...response, failed: { message: notice } };
          }
          return response;
        },
        () => controller.getSnapshot().ui.tasks,
        () => store.controllerFor(plan.to).getSnapshot().ui.tasks,
      );
      setBatch(result);
    } finally {
      owner.current = false;
      setMoving(false);
    }
  }
  return { batch, setBatch, moving, run, running: () => owner.current };
}
