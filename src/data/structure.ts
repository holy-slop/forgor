import { compareSiblings, type Task, type TaskMap } from '../model';

/**
 * The structural checks after a task list refresh (docs/behaviour-rules.md, "Sync and conflicts",
 * docs/conflicts.md #17–#20). Pure: the sync engine turns the result into conflicts (`taskConflicts.ts`).
 */
export interface StructuralConflicts {
  /** #17: tasks created or moved here under a parent that is neither in the cloud nor here. */
  orphans: string[];
  /** #18: tasks deleted here (not sent yet) that got new children in the cloud, with those children. */
  deletedWithNewChildren: { uid: string; children: string[] }[];
  /** #20: `[task, parent]` for each parent link made here that closes a cycle with the cloud's links. */
  cycles: [string, string][];
}

/**
 * `base` holds the server versions before the refresh, `local` the tasks after it (unsent local
 * changes kept over the cloud's), `cloud` the refreshed listing and `deleted` the unsent local
 * deletes with their reason. #19 (a parent completed here, an open child added in the cloud) is
 * never reported: the child stays as the cloud has it.
 */
export function structuralConflicts(
  base: TaskMap,
  local: TaskMap,
  cloud: TaskMap,
  deleted: ReadonlyMap<string, 'user' | 'clear'>,
): StructuralConflicts {
  return {
    orphans: orphans(base, local, cloud),
    deletedWithNewChildren: deletedWithNewChildren(base, local, cloud, deleted),
    cycles: cycles(base, local, cloud),
  };
}

/** The task's parent link was made here: the server had another one, and the cloud has another one. */
function linkedHere(uid: string, parentUid: string | undefined, base: TaskMap, cloud: TaskMap): boolean {
  return (base[uid]?.parentUid ?? '') !== (parentUid ?? '') && (cloud[uid]?.parentUid ?? '') !== (parentUid ?? '');
}

function orphans(base: TaskMap, local: TaskMap, cloud: TaskMap): string[] {
  const out: string[] = [];
  for (const uid in local) {
    const parentUid = local[uid].parentUid;
    // Only the current state counts, so a case missed once (a task in flight, or held on another
    // conflict) is found again. A parent kept here has a pending change of its own, whose write decides.
    if (!parentUid || cloud[parentUid] || local[parentUid]) continue;
    // A task gone from the cloud itself is decided by its own write (editedDeleted).
    if (base[uid] && !cloud[uid]) continue;
    if (linkedHere(uid, parentUid, base, cloud)) out.push(uid);
  }
  return out;
}

function deletedWithNewChildren(
  base: TaskMap,
  local: TaskMap,
  cloud: TaskMap,
  deleted: ReadonlyMap<string, 'user' | 'clear'>,
): { uid: string; children: string[] }[] {
  const out: { uid: string; children: string[] }[] = [];
  for (const [uid, reason] of deleted) {
    // Gone from the cloud too: deleted on both sides (#16).
    if (!cloud[uid]) continue;
    const children = Object.values(local).filter((t) => t.parentUid === uid).sort(compareSiblings);
    const added = children.filter((t) => base[t.uid]?.parentUid !== uid);
    if (!added.length) continue;
    // A Clear never removes a task with an open subtask: its write skips it with a notice (#24).
    if (reason === 'clear' && children.some((t) => !t.completed)) continue;
    out.push({ uid, children: added.map((t) => t.uid) });
  }
  return out;
}

function cycles(base: TaskMap, local: TaskMap, cloud: TaskMap): [string, string][] {
  const out: [string, string][] = [];
  const done = new Set<string>();
  for (const start in local) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let cursor: string | undefined = start;
    while (cursor && local[cursor] && !done.has(cursor) && !onPath.has(cursor)) {
      path.push(cursor);
      onPath.add(cursor);
      cursor = local[cursor].parentUid;
    }
    path.forEach((uid) => done.add(uid));
    if (!cursor || !onPath.has(cursor)) continue;
    for (const uid of path.slice(path.indexOf(cursor))) {
      const task: Task = local[uid];
      if (cloud[uid] && linkedHere(uid, task.parentUid, base, cloud)) out.push([uid, task.parentUid!]);
    }
  }
  return out;
}
