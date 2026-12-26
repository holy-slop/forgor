import type { DueInfo } from './queryDates';
import type { Task } from './types';

/** A task and the list (its local id) that owns it. UIDs are unique only per list. */
export interface ListTask {
  listId: string;
  task: Task;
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
}

/** Stable key of a task across lists (list ids never contain a space). */
export function taskKey(listId: string, uid: string): string {
  return `${listId} ${uid}`;
}

export function taskItem(t: ListTask, extra: Partial<TaskItem> = {}): TaskItem {
  return { kind: 'task', key: taskKey(t.listId, t.task.uid), listId: t.listId, task: t.task, depth: 0, ...extra };
}
