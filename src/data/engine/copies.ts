import { appendChild, effectiveParent, insertAfter, type Task, type TaskRecord } from '../../model';
import type { Row, Tx } from '../store/types';
import { withParent, type TaskSync } from './types';

/**
 * Decision 13 for reminders (docs/conflicts.md): the copy a complex conflict makes, created in the
 * transaction that rewrites the original, so a crash keeps both or neither. The merge that made it
 * no longer clashes once applied, so merging the row again makes no second copy.
 */

/**
 * Creates `copy` in the list as an ordinary new reminder: a row of its own without sync or origin,
 * so the engine sends it like any create (claimed address, `uncertain`, adoption). It goes right
 * after `originalUid` among its siblings; when its parent differs from the original's, at the end
 * under that parent. It never goes under a row with a MOVE that may have landed
 * (`remote.moving`): then it goes under the original's parent, or the nearest one that stays.
 * Siblings are renumbered where there is no gap, unless one of them is held, refused or moving:
 * then none is, and the copy takes the original's sort order + 1. Returns the copy's row id and
 * the row ids of the siblings renumbered (edits to send with it).
 */
export function addCopy(tx: Tx, listId: string, originalUid: string, copy: Task): { id: string; renumbered: string[] } {
  const { index } = tx.state();
  const map = index.tasksByList.get(listId) ?? {};
  const ids = index.taskIdByUid.get(listId);
  const rowOf = (uid: string): Row<TaskRecord> | undefined => {
    const id = ids?.get(uid);
    return id ? tx.raw('tasks', id) : undefined;
  };
  const syncOf = (uid: string) => rowOf(uid)?.sync as TaskSync | undefined;
  const moving = (uid: string) => !!syncOf(uid)?.remote?.moving;
  const original = map[originalUid];

  let parentUid = copy.parentUid;
  if (parentUid !== undefined && moving(parentUid)) {
    const seen = new Set<string>();
    parentUid = original && effectiveParent(map, original);
    while (parentUid !== undefined && moving(parentUid) && !seen.has(parentUid)) {
      seen.add(parentUid);
      parentUid = effectiveParent(map, map[parentUid]);
    }
  }
  const sibling = original !== undefined && original.parentUid === parentUid;
  const placed = sibling ? insertAfter(map, originalUid, copy) : appendChild(map, parentUid, copy);
  // `insertAfter` drops a link to a parent the list doesn't have: the copy keeps mine (#17 lifts it).
  let task = withParent(placed.tasks[copy.uid], parentUid);
  const changed = Object.keys(map).filter((uid) => placed.tasks[uid] !== map[uid]);
  const waits = (uid: string) => {
    const sync = syncOf(uid);
    return !!(sync?.held || sync?.refused || sync?.remote?.moving);
  };
  const renumbered: string[] = [];
  if (changed.some(waits)) {
    task = { ...task, sortOrder: original!.sortOrder + 1 };
  } else {
    for (const uid of changed) {
      const id = ids!.get(uid)!;
      const row = tx.raw('tasks', id)!;
      tx.put('tasks', id, { ...row.data, task: placed.tasks[uid] });
      renumbered.push(id);
    }
  }
  const id = tx.newId();
  tx.put('tasks', id, { id, listId, task });
  return { id, renumbered };
}
