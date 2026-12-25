import { descendantsOf, type TaskMap } from '../../model';
import { ancestors, roots } from './treeLogic';

/** `Refused`: its move failed; the batch stopped there and Retry starts again with it. */
type MoveStatus = 'Waiting' | 'Moved' | 'Refused';
export interface MoveBatch {
  from: string;
  to: string;
  items: { uid: string; title: string; members: string[]; status: MoveStatus }[];
  message?: string;
}
export function planMove(tasks: TaskMap, ids: string[], from: string, to: string): MoveBatch {
  return {
    from,
    to,
    items: roots(tasks, ids).map((uid) => ({
      uid,
      title: tasks[uid].title,
      members: [uid, ...descendantsOf(tasks, uid)],
      status: 'Waiting',
    })),
  };
}
export function blocksMove(batch: MoveBatch, tasks: TaskMap, refused?: string) {
  return (
    !!refused &&
    batch.items.some(
      (i) =>
        i.status !== 'Moved' &&
        (i.members.includes(refused) || (tasks[refused] && ancestors(tasks, refused).includes(i.uid))),
    )
  );
}

/**
 * Moves each item not yet moved, a subtree at a time (`move` takes a root with its subtasks).
 * Ancestors go first, so a former root nested under another selected item meanwhile goes with
 * it. A failed move stops the batch with its message; running the result again retries from it.
 */
export async function moveBatch(
  batch: MoveBatch,
  move: (from: string, uid: string, to: string) => Promise<unknown>,
  current?: () => TaskMap,
): Promise<MoveBatch> {
  const { from, to } = batch;
  const items = batch.items.map((i) => ({ ...i }));
  const tasks = current?.();
  const rank = (item: MoveBatch['items'][number]) => (tasks?.[item.uid] ? ancestors(tasks, item.uid).length : 0);
  for (const item of [...items].sort((a, b) => rank(a) - rank(b))) {
    if (item.status === 'Moved') continue;
    const before = current?.();
    const subtree = new Set([item.uid, ...(before?.[item.uid] ? descendantsOf(before, item.uid) : [])]);
    try {
      await move(from, item.uid, to);
    } catch (e) {
      item.status = 'Refused';
      return { from, to, items, message: e instanceof Error && e.message ? e.message : 'Could not move. Try again.' };
    }
    for (const other of items) if (subtree.has(other.uid)) other.status = 'Moved';
  }
  return { from, to, items };
}
