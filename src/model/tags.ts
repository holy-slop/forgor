import { foldText } from './fold';
import type { Task, TaskMap } from './types';

/**
 * How tags are matched everywhere (queries, combobox, Home's My Tags, recent tags, Deck labels):
 * trimmed, lower case. Otherwise exact: diacritics count.
 */
export const tagKey = (tag: string) => tag.trim().toLowerCase();

/** `#Home Office,` becomes `Home-Office`: no '#', no commas (CATEGORIES separator), no spaces. */
export function normalizeTag(input: string): string {
  return input.replace(/^[#\s]+/, '').replace(/,/g, '').trim().replace(/\s+/g, '-');
}

/**
 * What renaming `tag` to the typed `name` writes, cleaned like the tag field (`normalizeTag`):
 * - `null` when nothing changes: the name left as it is, or one that cleans to the tag's own
 *   spelling (`#work`, `work,` for `work`);
 * - `''` when it cleans to nothing: there is no rename;
 * - else the cleaned name. A case-only change (`Work` for `work`) is a rename.
 * Commas are dropped as in the tag field, so a rename never makes several tags (`a, b` → `a-b`).
 */
export function tagRenameTarget(tag: string, name: string): string | null {
  if (name.trim() === tag.trim()) return null;
  const to = normalizeTag(name);
  return to === tag.trim() ? null : to;
}

/** Whether `tags` holds `tag`, by `tagKey`. */
export function hasTag(tags: readonly string[], tag: string): boolean {
  return tags.some((t) => tagKey(t) === tagKey(tag));
}

/**
 * Adds a tag unless it is blank or already there. A typed name is normalised and matched ignoring
 * case. An `existing` spelling (picked from a list) is matched exactly, so names that differ only
 * in case stay distinct (Deck allows such labels). The combobox never picks a case variant of an
 * applied task tag: its options leave applied ones out and `findTag` finds the applied one first.
 */
export function addTag(tags: readonly string[], input: string, existing = false): string[] {
  const tag = existing ? input : normalizeTag(input);
  if (!tag || (existing ? tags.includes(tag) : hasTag(tags, tag))) return [...tags];
  return [...tags, tag];
}

/**
 * The tag a typed name means, in its existing spelling: the same `tagKey` first, else the same
 * once case and diacritics are folded. A leading `#` is ignored, and the `normalizeTag` form
 * (`home office` → `home-office`) matches too.
 */
export function findTag(tags: readonly string[], typed: string): string | undefined {
  const names = [typed.replace(/^[#\s]+/, ''), normalizeTag(typed)].map(tagKey).filter(Boolean);
  if (!names.length) return undefined;
  const folded = names.map(foldText);
  return tags.find((t) => names.includes(tagKey(t))) ?? tags.find((t) => folded.includes(foldText(tagKey(t))));
}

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
