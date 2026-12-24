import type { Task, TaskMap } from '../model';

/**
 * Subtrees locked by a queued move between lists (decision 9, docs/conflicts.md). A list's
 * controller keeps the locked tasks (they are still in that list on the server) under
 * `ControllerSnapshot.movingTo`: locked UID -> the list it moves to. A locked task's descendants
 * are locked with it, also ones the cloud added meanwhile (#23). Views hide them in the list they
 * leave and show them, dimmed, at the end of the list they move to.
 */

export const STILL_MOVING = 'This reminder is still moving. You can edit it once it has synced.';

export type MovingLocks = Readonly<Record<string, string>>;

export const NO_LOCKS: MovingLocks = Object.freeze({});

/** After every real sort order; arriving subtrees keep their order among themselves. */
const LAST = 2 ** 52;

/** The locked task the UID moves with: itself or its nearest locked ancestor. */
export function movingRoot(tasks: TaskMap, locks: MovingLocks, uid: string): string | undefined {
  const seen = new Set<string>();
  for (let u: string | undefined = uid; u !== undefined && !seen.has(u); u = tasks[u]?.parentUid) {
    if (Object.hasOwn(locks, u)) return u;
    seen.add(u);
  }
  return undefined;
}

/** Every task of the map that is moving (locked itself or under a locked task). */
function movingUids(tasks: TaskMap, locks: MovingLocks): Set<string> {
  const moving = new Set<string>();
  if (Object.keys(locks).length === 0) return moving;
  for (const uid in tasks) if (movingRoot(tasks, locks, uid) !== undefined) moving.add(uid);
  return moving;
}

/** The tasks that stay in the list (the same map when nothing is moving). */
export function withoutMoving(tasks: TaskMap, locks: MovingLocks): TaskMap {
  const moving = movingUids(tasks, locks);
  if (moving.size === 0) return tasks;
  const staying: Record<string, Task> = {};
  for (const uid in tasks) if (!moving.has(uid)) staying[uid] = tasks[uid];
  return staying;
}

/**
 * An edit of a list with moving tasks, from `prev` to `next` (the reducer's result). Refused
 * (undefined) when it edits a moving task itself (`uid`, the action's own task), puts a task under
 * a moving one, or changes nothing else. Otherwise the moving tasks it changed along the way (a
 * cascade: completing or deleting their parent, a reorder renumbering their siblings) are put back
 * as they were: the tasks to apply.
 */
export function keepMoving(prev: TaskMap, next: TaskMap, locks: MovingLocks, uid?: string): TaskMap | undefined {
  const moving = (u: string) => movingRoot(prev, locks, u) !== undefined;
  if (uid !== undefined && moving(uid)) return undefined;
  const changed = [...new Set([...Object.keys(prev), ...Object.keys(next)])].filter((u) => prev[u] !== next[u]);
  const kept = changed.filter(moving);
  const rest = changed.filter((u) => !moving(u));
  for (const u of rest) {
    const parent = next[u]?.parentUid;
    if (parent !== undefined && parent !== prev[u]?.parentUid && moving(parent)) return undefined;
  }
  if (kept.length === 0) return next;
  if (rest.length === 0) return undefined;
  const tasks: Record<string, Task> = { ...next };
  for (const u of kept) {
    if (prev[u]) tasks[u] = prev[u];
    else delete tasks[u];
  }
  return tasks;
}

/**
 * The moving tasks per list they move to, as they will arrive: each moving subtree's top task is
 * top level and last (like the placement after the MOVE), its subtasks stay under it.
 */
export function arriving(tasks: TaskMap, locks: MovingLocks): Map<string, TaskMap> {
  const byTarget = new Map<string, Record<string, Task>>();
  for (const uid of movingUids(tasks, locks)) {
    const to = locks[movingRoot(tasks, locks, uid)!];
    const task = tasks[uid];
    const parent = task.parentUid;
    const under = parent !== undefined && tasks[parent] !== undefined && locks[movingRoot(tasks, locks, parent) ?? ''] === to;
    const map = byTarget.get(to) ?? {};
    map[uid] = under ? task : { ...task, parentUid: undefined, sortOrder: LAST + task.sortOrder };
    byTarget.set(to, map);
  }
  return byTarget;
}
