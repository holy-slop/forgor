import type { DueInfo } from './queryDates';
import type { Task } from './types';

/** A task and the list (CalDAV collection URL) that owns it. UIDs are unique only per list. */
export interface ListTask {
  listUrl: string;
  task: Task;
}

export interface TaskItem {
  kind: 'task';
  /** Unique across lists: see `taskKey`. */
  key: string;
  listUrl: string;
  task: Task;
  /** Tree depth in All (0 = top level); 0 in every flat result. */
  depth: number;
  /** All only: the task has open subtasks. */
  hasChildren?: boolean;
  /** Today and Scheduled only. */
  due?: DueInfo;
}

/** Stable key of a task across lists (list URLs never contain a space). */
export function taskKey(listUrl: string, uid: string): string {
  return `${listUrl} ${uid}`;
}


export function taskItem(t: ListTask, extra: Partial<TaskItem> = {}): TaskItem {
  return { kind: 'task', key: taskKey(t.listUrl, t.task.uid), listUrl: t.listUrl, task: t.task, depth: 0, ...extra };
}
