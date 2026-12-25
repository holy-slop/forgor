import { useRef, useState } from 'react';
import type { AccountSource, ListSource } from '../../sources';
import { blocksMove, moveBatch, type MoveBatch } from '../listLogic';

/**
 * The Move to List run of a list screen: the batch (kept while its sheet is open, for Retry),
 * whether it is running and one owner at a time.
 */
export function useMoveBatch(controller: ListSource, account: AccountSource) {
  const owner = useRef(false);
  const [moving, setMoving] = useState(false);
  const [batch, setBatch] = useState<MoveBatch>();
  async function run(plan: MoveBatch): Promise<MoveBatch> {
    if (owner.current) return plan;
    owner.current = true;
    setMoving(true);
    setBatch(plan);
    try {
      const result = await moveBatch(
        plan,
        async (from, uid, to) => {
          const current = controller.getSnapshot();
          if (blocksMove(plan, current.ui.tasks, current.refusedEdit?.uid))
            throw new Error('Resolve unsaved changes before moving.');
          return account.moveTask(from, uid, to);
        },
        () => controller.getSnapshot().ui.tasks,
      );
      setBatch(result);
      return result;
    } finally {
      owner.current = false;
      setMoving(false);
    }
  }
  return { batch, setBatch, moving, run, running: () => owner.current };
}
