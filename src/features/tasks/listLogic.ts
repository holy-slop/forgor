import type { MoveResult } from '../../data/accountStore';
import type { ListPrefs, Section } from '../../data/local';
import {
  compareSiblings,
  deleteTask,
  dueDate,
  effectiveParent,
  flattenVisible,
  setCompleted,
  type FlattenOptions,
  type Task,
  type TaskMap,
  type VisibleRow,
} from '../../model';
import { addTag, applyDraft, draftFromTask } from './details/draft';

export type Sort = ListPrefs['sort'];
function compare(sort: Sort, a: Task, b: Task) {
  if (sort === 'title') return a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
  if (sort === 'manual') return 0;
  const field = sort === 'due' ? 'due' : 'createdAt';
  const time = (task: Task) => (task[field] ? dueDate(task[field]).getTime() : Infinity);
  return time(a) - time(b);
}

export interface DraftPosition {
  uid: string;
  /** Return inserts after this sibling. The + button appends. */
  after?: string;
}

export function groupsFor(
  tasks: TaskMap,
  options: FlattenOptions,
  sort: Sort,
  sections: Section[],
  membership: Record<string, string>,
  draft?: DraftPosition,
) {
  // Sorted lists must not move a fresh editor away from the retiring field during handoff.
  const anchor = draft?.after ? tasks[draft.after] : undefined;
  const rows = flattenVisible(tasks, options, (a, b) => {
    if (sort !== 'manual' && draft) {
      if (a.uid === draft.uid) {
        if (!anchor || b === anchor) return 1;
        a = anchor;
      }
      if (b.uid === draft.uid) {
        if (!anchor || a === anchor) return -1;
        b = anchor;
      }
    }
    return compare(sort, a, b) || compareSiblings(a, b);
  });
  const buckets = new Map<string, VisibleRow[]>();
  const groups = [undefined, ...[...sections].sort((a, b) => a.order - b.order)].map((section) => {
    const rows: VisibleRow[] = [];
    if (section) buckets.set(section.id, rows);
    return { section, rows };
  });
  let bucket = groups[0].rows;
  for (const row of rows) {
    if (!row.depth) bucket = buckets.get(membership[row.uid]) ?? groups[0].rows;
    bucket.push(row);
  }
  return groups;
}

function ancestors(tasks: TaskMap, uid: string) {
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

export function clearIds(tasks: TaskMap, months: number, now: Date) {
  const cutoff = new Date(now);
  cutoff.setMonth(now.getMonth() - months + 1, 0);
  cutoff.setDate(Math.min(now.getDate(), cutoff.getDate()));
  const eligible = new Set(Object.keys(tasks));
  for (const t of Object.values(tasks)) {
    if (t.completed && (!months || (t.completedAt && Date.parse(t.completedAt) < cutoff.getTime()))) continue;
    eligible.delete(t.uid);
    for (const p of ancestors(tasks, t.uid)) eligible.delete(p);
  }
  return [...eligible];
}

export type Bulk = 'delete' | 'complete' | { due: string | undefined } | { tags: string[] };
export function bulkEdit(tasks: TaskMap, ids: string[], action: Bulk, now: Date) {
  const iso = now.toISOString();
  const targets = typeof action === 'string' ? roots(tasks, ids) : ids;
  for (const id of targets) {
    const t = tasks[id];
    if (!t) continue;
    if (action === 'delete') tasks = deleteTask(tasks, id);
    else if (action === 'complete') tasks = setCompleted(tasks, id, true, iso);
    else {
      const draft = draftFromTask(t);
      if ('tags' in action) for (const tag of action.tags) draft.tags = addTag(draft.tags, tag, true);
      else {
        draft.due = action.due;
        if (!draft.due) draft.recurrence = undefined;
      }
      tasks = applyDraft(tasks, id, draft, iso);
    }
  }
  return tasks;
}

// A partial root may already be absent from the source. Keep its UID for D2's resume path.
export async function moveBatch(queue: string[], move: (uid: string) => Promise<MoveResult>) {
  for (const [index, uid] of queue.entries()) {
    try {
      const result = await move(uid);
      if (result.failed || result.remaining.length || result.placement !== 'done') return queue.slice(index);
    } catch {
      return queue.slice(index);
    }
  }
  return [];
}
