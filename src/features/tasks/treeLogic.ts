import { effectiveParent, type TaskMap } from '../../model';

export function ancestors(tasks: TaskMap, uid: string) {
  const seen = new Set<string>();
  let parent = effectiveParent(tasks, tasks[uid]);
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    parent = effectiveParent(tasks, tasks[parent]);
  }
  return [...seen];
}

// Moves, completion and deletion already recurse. Never advance a recurring child twice.
export function roots(tasks: TaskMap, ids: string[]) {
  const selected = new Set(ids);
  return ids.filter((id) => tasks[id] && !ancestors(tasks, id).some((p) => selected.has(p)));
}
