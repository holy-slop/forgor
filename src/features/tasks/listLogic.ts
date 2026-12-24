import type { TaskListController } from '../../data/taskListController';
import type { ListPrefs } from '../../data/local';
import {
  compareSiblings,
  deleteTask,
  indentTargets,
  isAllDay,
  selectionDue,
  movedDue,
  type DayMovedTask,
  reparent,
  dueDate,
  effectiveParent,
  flattenVisible,
  addTag,
  foldText,
  hasTag,
  setCompleted,
  type FlattenOptions,
  type ListTask,
  type Task,
  type TaskMap,
  type VisibleRow,
} from '../../model';
import { applyDraft, draftFromTask } from './details/draft';
import { ancestors, roots } from './treeLogic';

export { ancestors, roots } from './treeLogic';
export * from './moveLogic';

/** A list left the browseable inventory while a screen or sheet showed it (W8g I1). */
export const LIST_UNAVAILABLE = 'This list was deleted or is no longer shared with you.';

export type Sort = ListPrefs['sort'];
function compare(sort: Sort, a: Task, b: Task) {
  if (sort === 'title')
    return a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
  if (sort === 'manual') return 0;
  const field = sort === 'due' ? 'due' : 'createdAt';
  const time = (task: Task) => (task[field] ? dueDate(task[field]).getTime() : Infinity);
  return time(a) - time(b);
}

export interface DraftPosition {
  uid: string;
  /** Return inserts after this sibling. The + button appends. */
  after?: string;
  order?: string[];
}

// Keep only the ancestor chains needed to reach open or lingering reminders.
export function completedContext(tasks: TaskMap, lingering?: ReadonlySet<string>) {
  const keep = new Set(lingering);
  for (const task of Object.values(tasks)) {
    if (task.completed && !lingering?.has(task.uid)) continue;
    let parent = effectiveParent(tasks, task);
    while (parent && tasks[parent].completed && !keep.has(parent)) {
      keep.add(parent);
      parent = effectiveParent(tasks, tasks[parent]);
    }
  }
  return keep;
}

/** A visible row; a collapsed parent carries how many open descendants it hides. */
export type ListRow = VisibleRow & { collapsedCount?: number };

export function listRows(tasks: TaskMap, options: FlattenOptions, sort: Sort, draft?: DraftPosition): ListRow[] {
  if (!options.showCompleted) options = { ...options, keepVisible: completedContext(tasks, options.keepVisible) };
  // Sorted lists must not move a fresh editor away from the retiring field during handoff.
  const sorted = (a: Task, b: Task) => compare(sort, a, b) || compareSiblings(a, b);
  const order =
    draft?.order ??
    (draft?.after && sort !== 'manual' ? flattenVisible(tasks, options, sorted).map((row) => row.uid) : []);
  const ranks = new Map(order.map((uid, i) => [uid, i]));
  if (draft) {
    const index = draft.after ? ranks.get(draft.after) : undefined;
    ranks.set(draft.uid, index === undefined ? Infinity : index + 0.5);
  }
  const rows = flattenVisible(tasks, options, (a, b) => {
    if (sort !== 'manual' && draft) {
      const diff =
        (ranks.get(a.uid) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(b.uid) ?? Number.MAX_SAFE_INTEGER);
      if (diff) return diff;
    }
    return sorted(a, b);
  });
  const counts = new Map<string, number>();
  if (options.collapsed.size) {
    for (const task of Object.values(tasks)) {
      if (!options.showCompleted && task.completed && !options.keepVisible?.has(task.uid)) continue;
      for (const ancestor of ancestors(tasks, task.uid)) {
        if (options.collapsed.has(ancestor)) counts.set(ancestor, (counts.get(ancestor) ?? 0) + 1);
      }
    }
  }
  return rows.map((row): ListRow => (row.isCollapsed ? { ...row, collapsedCount: counts.get(row.uid) } : row));
}

/**
 * Search this list: rows whose title or notes contain every word of the query (case and
 * diacritics folded, like Home search), plus their ancestors so the nesting stays readable.
 * `always` rows (the row being edited and the one handing off the keyboard) stay too, so a
 * fresh blank row opened with Return shows up under the result.
 */
export function filterRows(
  rows: ListRow[],
  tasks: TaskMap,
  query: string,
  always: Iterable<string | undefined> = [],
): ListRow[] {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  const pinned = new Set(always);
  const keep = new Set<string>();
  for (const { uid, task } of rows) {
    const fields = [task.title, task.notes ?? ''].map(foldText);
    if (!pinned.has(uid) && !words.every((word) => fields.some((field) => field.includes(word)))) continue;
    keep.add(uid);
    if (tasks[uid]) for (const ancestor of ancestors(tasks, uid)) keep.add(ancestor);
  }
  return rows.filter((row) => keep.has(row.uid));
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

export function clearIds(tasks: TaskMap, months: number, now: Date) {
  const cutoff = new Date(now);
  cutoff.setMonth(now.getMonth() - months + 1, 0);
  cutoff.setDate(Math.min(now.getDate(), cutoff.getDate()));
  return Object.values(tasks)
    .filter(
      (t) => t.completed && (!months || (t.completedAt && Date.parse(t.completedAt) < cutoff.getTime())),
    )
    .map((t) => t.uid);
}

// Clear is per reminder. Only Delete cascades. Lift surviving branches past removed parents.
function clearCompleted(tasks: TaskMap, ids: string[]) {
  const removed = new Set(ids.filter((id) => tasks[id]?.completed));
  let next = tasks;
  for (const t of Object.values(tasks)) {
    if (!removed.has(t.uid) && t.parentUid && removed.has(t.parentUid)) {
      const parent = ancestors(tasks, t.uid).find((id) => !removed.has(id));
      next = reparent(next, t.uid, parent, Number.MAX_SAFE_INTEGER);
    }
  }
  const result = { ...next };
  for (const id of removed) delete result[id];
  return result;
}

// A flush can resolve after taking a 412 server copy or leaving a failed PUT dirty.
// Keep the original parents live until the server confirms the surviving branches.
export async function clearVerified(
  controller: TaskListController,
  ids: string[],
  notice: (message: string) => void,
) {
  const before = controller.getSnapshot().ui.tasks;
  const stop = () => notice('Clear stopped. Could not verify the reminder hierarchy. Review and try again.');
  await controller.flush();
  if (controller.getSnapshot().pending || controller.getSnapshot().ui.tasks !== before) return stop();
  const result = clearCompleted(before, ids);
  const lifted = { ...before, ...result };
  const changed = Object.values(result).filter((task) => task.parentUid !== before[task.uid].parentUid);
  if (changed.length) {
    if (!controller.dispatch({ type: 'setTasks', tasks: lifted })) return stop();
    await controller.flush();
    const snap = controller.getSnapshot();
    if (
      snap.pending ||
      snap.ui.tasks !== lifted ||
      changed.some((task) => {
        const entry = controller.serverEntry(task.uid);
        return !entry || entry.task.parentUid !== task.parentUid;
      })
    )
      return stop();
  }
  // A Clear, not a user delete: the write skips a task the server reopened meanwhile (#24).
  if (!controller.deleteTasks(ids.filter((id) => !result[id] && before[id]), 'clear')) stop();
}

export function visibleList(all: ListRow[], ready: boolean) {
  const rows = ready ? all : [];
  return { rows, targets: indentTargets(rows) };
}

export function activePosition(position?: DraftPosition, editing?: string, retiring?: string) {
  return position && (position.uid === editing || position.uid === retiring) ? position : undefined;
}

export function datePatch(choice: string | null | undefined) {
  if (choice === undefined) return undefined;
  return choice && isAllDay(choice) ? { selectionDay: choice } : { due: choice };
}

export type Bulk = 'delete' | 'clear' | 'complete' | { selectionDay: string } | { due?: string | null } | { tags: string[] };
export function bulkEdit(tasks: TaskMap, ids: string[], action: Bulk, now: Date) {
  if (action === 'clear') return clearCompleted(tasks, ids);
  const iso = now.toISOString();
  const targets = typeof action === 'string' ? roots(tasks, ids) : ids;
  for (const id of targets) {
    const t = tasks[id];
    if (!t) continue;
    if (action === 'delete') tasks = deleteTask(tasks, id);
    else if (action === 'complete') tasks = setCompleted(tasks, id, true, iso);
    else {
      const draft = draftFromTask(t);
      if ('tags' in action) {
        for (const tag of action.tags) if (!hasTag(draft.tags, tag)) draft.tags = addTag(draft.tags, tag, true);
      } else if ('selectionDay' in action) {
        draft.due = selectionDue(t, action.selectionDay);
        if (draft.due === t.due) continue;
      } else if (action.due || (action.due === null && t.due)) {
        draft.due = action.due ?? undefined;
        if (!draft.due) draft.recurrence = undefined;
      }
      tasks = applyDraft(tasks, id, draft, iso);
      if ('selectionDay' in action && draft.due && !isAllDay(draft.due)) {
        const moved: DayMovedTask = { ...tasks[id], [movedDue]: draft.due };
        tasks = { ...tasks, [id]: moved };
      }
    }
  }
  return tasks;
}
