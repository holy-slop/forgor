import type { DueInfo } from './queryDates';
import type { Task } from './types';

/** A task and the list (CalDAV collection URL) that owns it. UIDs are unique only per list. */
export interface ListTask {
  listId: string;
  task: Task;
  /** A queued move is bringing the task to this list (it is still in its source): shown dimmed, not editable. */
  moving?: boolean;
}

export interface TaskItem {
  kind: 'task';
  /** Unique across lists: see `taskKey`. */
  key: string;
  listId: string;
  task: Task;
  /** Tree depth in All (0 = top level); 0 in every flat result. */
  depth: number;
  /** All only: the task has open subtasks. */
  hasChildren?: boolean;
  /** Today and Scheduled only. */
  due?: DueInfo;
  /** See `ListTask.moving`. */
  moving?: boolean;
}

/** Stable key of a task across lists (list URLs never contain a space). */
export function taskKey(listId: string, uid: string): string {
  return `${listId} ${uid}`;
}

export function taskItem(t: ListTask, extra: Partial<TaskItem> = {}): TaskItem {
  const item: TaskItem = { kind: 'task', key: taskKey(t.listId, t.task.uid), listId: t.listId, task: t.task, depth: 0, ...extra };
  return t.moving ? { ...item, moving: true } : item;
}
