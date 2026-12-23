import type { Task, TaskMap } from './types';

/** How tags are matched everywhere (queries, combobox, Deck labels): trimmed, lower case. */
export const tagKey = (tag: string) => tag.trim().toLowerCase();

/**
 * Renames (`to`) or removes (`to === null`) a tag on every task carrying it, matched by `tagKey`.
 * - Several spellings of the tag on one task become one.
 * - A task that already has `to` (by key, under another spelling) keeps that copy and its
 *   spelling: the old tag is just removed (merge).
 * - A case-only rename (`to` has the key of `from`) replaces the spelling.
 * - Tasks whose tags would not change are kept as the same objects and are not listed in
 *   `changed`; when nothing changes, the map itself is returned.
 * A blank `to` changes nothing.
 */
export function retagTasks(
  tasks: TaskMap,
  from: string,
  to: string | null
): { tasks: TaskMap; changed: string[] } {
  const key = tagKey(from);
  const target = to === null ? null : to.trim();
  if (!key || target === '') return { tasks, changed: [] };
  const changed: string[] = [];
  let next: Record<string, Task> | undefined;
  for (const [uid, task] of Object.entries(tasks)) {
    const tags = retag(task.tags, key, target);
    if (!tags) continue;
    next ??= { ...tasks };
    next[uid] = { ...task, tags };
    changed.push(uid);
  }
  return next ? { tasks: next, changed } : { tasks, changed };
}

/** The new tag list, or undefined when it stays as it is. */
function retag(tags: readonly string[], key: string, to: string | null): string[] | undefined {
  if (!tags.some((t) => tagKey(t) === key)) return undefined;
  const merge = to !== null && tagKey(to) !== key && tags.some((t) => tagKey(t) === tagKey(to));
  const out: string[] = [];
  let placed = to === null || merge;
  for (const tag of tags) {
    if (tagKey(tag) !== key) out.push(tag);
    else if (!placed) {
      out.push(to!);
      placed = true;
    }
  }
  return out.length === tags.length && out.every((t, i) => t === tags[i]) ? undefined : out;
}
