import { Task, TaskMap } from '../types';

/** Build a Task with sensible defaults for tests. */
export function mk(uid: string, over: Partial<Task> = {}): Task {
  return {
    uid,
    title: uid,
    completed: false,
    priority: 0,
    sortOrder: 0,
    ...over,
  };
}

/** Build a TaskMap from a list of tasks. */
export function map(...tasks: Task[]): TaskMap {
  const m: Record<string, Task> = {};
  for (const t of tasks) m[t.uid] = t;
  return m;
}

/** Deterministic uid generator for tests. */
export function seqUid(prefix = 'new'): () => string {
  let n = 0;
  return () => `${prefix}${n++}`;
}
