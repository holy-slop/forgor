import { foldText } from './fold';
import { taskItem, type ListTask, type TaskItem } from './queryItems';
import { tagKey } from './tags';

export { foldText };

export interface TagCount {
  /** The first spelling met in input order. */
  tag: string;
  /** Open tasks carrying the tag (tags only on completed tasks count 0). */
  count: number;
}

export interface SearchResult {
  open: TaskItem[];
  completed: TaskItem[];
  count: number;
}

/** Every tag in use, sorted case- and diacritic-insensitively, with its open-task count. */
export function tagIndex(tasks: readonly ListTask[]): TagCount[] {
  const index = new Map<string, TagCount>();
  for (const { task } of tasks) {
    const seen = new Set<string>();
    for (const tag of task.tags) {
      const key = tagKey(tag);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      let entry = index.get(key);
      if (!entry) {
        entry = { tag: tag.trim(), count: 0 };
        index.set(key, entry);
      }
      if (!task.completed) entry.count++;
    }
  }
  const sortKey = (t: TagCount) => foldText(t.tag);
  return [...index.values()].sort((a, b) => {
    const ka = sortKey(a);
    const kb = sortKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

/**
 * Search over title, notes, tags and URL. Every word of the query must match somewhere; a word
 * starting with "#" matches tags only. Open tasks first, then completed ones, each in input order.
 */
export function searchTasks(tasks: readonly ListTask[], query: string): SearchResult {
  const words = foldText(query).split(/\s+/).filter((w) => w !== '' && w !== '#');
  const open: TaskItem[] = [];
  const completed: TaskItem[] = [];
  if (words.length === 0) return { open, completed, count: 0 };

  for (const t of tasks) {
    const { task } = t;
    const tags = task.tags.map(foldText);
    const text = [task.title, task.notes ?? '', task.url ?? ''].map(foldText);
    const hit = words.every((w) =>
      w.startsWith('#') ? tags.some((tag) => tag.includes(w.slice(1))) : tags.some((tag) => tag.includes(w)) || text.some((s) => s.includes(w))
    );
    if (hit) (task.completed ? completed : open).push(taskItem(t));
  }
  return { open, completed, count: open.length + completed.length };
}
