import type { MoveResult } from '../../data/transfers';
import { descendantsOf, type ListTask, type TaskMap, type VisibleRow } from '../../model';
import { ancestors, roots } from './treeLogic';

/** `Pending`: queued offline; it moves when the app is back online (not a failure, not retried). */
type MoveStatus = 'Waiting' | 'Moved' | 'Refused' | 'Partial' | 'Pending';
export interface MoveBatch {
  from: string;
  to: string;
  items: { uid: string; title: string; members: string[]; transferred?: string[]; status: MoveStatus }[];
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

// Keep the original tuple even when D2 has already transferred the root.
export async function moveBatch(
  batch: MoveBatch,
  move: (from: string, uid: string, to: string) => Promise<MoveResult>,
  current?: () => TaskMap,
  destination?: () => TaskMap,
): Promise<MoveBatch> {
  const { from, to } = batch;
  const items = batch.items.map((i) => ({ ...i }));
  // Finish interrupted transfers first. For fresh attempts, a former root may
  // now belong to another selected subtree. Move that ancestor first.
  const tasks = current?.();
  const rank = (item: MoveBatch['items'][number]) =>
    item.status === 'Partial'
      ? -1
      : tasks?.[item.uid]
        ? ancestors(tasks, item.uid).length
        : 0;
  for (const item of [...items].sort((a, b) => rank(a) - rank(b))) {
    if (item.status === 'Moved' || item.status === 'Pending') continue;
    try {
      const result = await move(from, item.uid, to);
      if (result.placement === 'queued') {
        item.status = 'Pending';
        continue;
      }
      // Recovery can confirm a previous MOVE without returning that UID
      // in this attempt. Remember those arrivals for the next retry.
      const target = destination?.();
      const arrived = new Set([...(item.transferred ?? []), ...result.moved]);
      if (target) {
        for (const uid of roots(target, item.members)) {
          arrived.add(uid);
          for (const child of descendantsOf(target, uid)) arrived.add(child);
        }
      }
      item.transferred = [...arrived];
      const recovered =
        result.placement === 'none' &&
        target &&
        Object.hasOwn(target, item.uid) &&
        result.remaining.every((uid) => Object.hasOwn(target, uid));
      if (!recovered && (result.failed || result.remaining.length || result.placement !== 'done')) {
        item.status =
          result.placement === 'none' && !result.moved.length && item.status !== 'Partial'
            ? 'Refused'
            : 'Partial';
        const reason = result.failed?.message ?? 'Retry to finish.';
        return {
          from,
          to,
          items,
          message: result.placement === 'unverified' ? 'Move unverified. ' + reason : reason,
        };
      }
    } catch {
      item.status = 'Partial';
      return { from, to, items, message: 'Could not verify move. Retry to finish.' };
    }
    const moved = new Set([item.uid, ...(item.transferred ?? [])]);
    for (const other of items) {
      if (other !== item && moved.has(other.uid)) other.status = 'Moved';
    }
    item.status = 'Moved';
  }
  return { from, to, items };
}

/**
 * The rows a queued move brings to this list (`ListTask.moving`, still in their source list),
 * shown dimmed at its end: nested under their moving parents, completed ones only when shown.
 */
export function arrivingRows(tasks: readonly ListTask[], listUrl: string, showCompleted: boolean): VisibleRow[] {
  const arriving = tasks.filter((t) => t.listUrl === listUrl && t.moving && (showCompleted || !t.task.completed)).map((t) => t.task);
  const byUid = new Map(arriving.map((t) => [t.uid, t]));
  const depthOf = (uid: string) => {
    const seen = new Set([uid]);
    let depth = 0;
    for (let p = byUid.get(uid)?.parentUid; p !== undefined && byUid.has(p) && !seen.has(p); p = byUid.get(p)?.parentUid) {
      seen.add(p);
      depth++;
    }
    return depth;
  };
  return arriving.map((task) => ({
    uid: task.uid,
    task,
    depth: depthOf(task.uid),
    hasChildren: arriving.some((t) => t.parentUid === task.uid),
    isCollapsed: false,
  }));
}
