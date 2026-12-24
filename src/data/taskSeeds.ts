import { createTodoIcs, parseTodo, updateTodoIcs, type Task, type TaskMap } from '../model';

/** What `TaskSeeds` needs to know about the list's tasks. */
export interface TaskSeedsHost {
  /** The local tasks. */
  tasks(): TaskMap;
  onServer(uid: string): boolean;
  /** The task has a write waiting or in flight. */
  pending(uid: string): boolean;
  held(uid: string): boolean;
  /** The task's record changed (the seed is part of it). */
  changed(uid: string): void;
}

/**
 * The texts creates start from (`TaskRecord.seed`, docs/conflicts.md #17): a parent the cloud
 * deleted under a task created or moved here keeps its last server text, so Restore Parent creates
 * it again with the properties Forgor doesn't edit. A seed is kept while a pending or held task is
 * under the parent, or while the restored parent waits to be created.
 */
export class TaskSeeds {
  private readonly seeds = new Map<string, string>();

  constructor(private readonly host: TaskSeedsHost) {}

  get(uid: string): string | undefined {
    return this.seeds.get(uid);
  }

  has(uid: string): boolean {
    return this.seeds.has(uid);
  }

  /** The seed from the task's record (no change to write). */
  restore(uid: string, ics: string) {
    this.seeds.set(uid, ics);
  }

  /** Keeps `ics` as the parent's seed (its record changes). */
  keep(uid: string, ics: string) {
    if (this.seeds.get(uid) === ics) return;
    this.seeds.set(uid, ics);
    this.host.changed(uid);
  }

  /** The seeded task as its text has it. */
  task(uid: string): Task | undefined {
    const seed = this.seeds.get(uid);
    return seed === undefined ? undefined : parseTodo(seed)?.task;
  }

  /** A create's payload: from the seed when there is one, else a new resource. */
  createIcs(uid: string, task: Task, now: Date): string {
    const seed = this.seeds.get(uid);
    const parsed = seed === undefined ? null : parseTodo(seed);
    return seed !== undefined && parsed ? updateTodoIcs(seed, parsed.task, task, now).ics : createTodoIcs(task, now);
  }

  /** Every seed goes (the list's pending changes were discarded). */
  clear() {
    const uids = [...this.seeds.keys()];
    this.seeds.clear();
    uids.forEach((uid) => this.host.changed(uid));
  }

  /** Drops the seeds nothing needs any more (see the class comment). */
  prune() {
    if (!this.seeds.size) return;
    const tasks = this.host.tasks();
    const children = new Map<string, Task[]>();
    for (const task of Object.values(tasks)) {
      if (task.parentUid && this.seeds.has(task.parentUid)) {
        children.set(task.parentUid, [...(children.get(task.parentUid) ?? []), task]);
      }
    }
    for (const uid of [...this.seeds.keys()]) {
      const needed = tasks[uid]
        ? !this.host.onServer(uid) && this.host.pending(uid)
        : (children.get(uid) ?? []).some((t) => this.host.pending(t.uid) || this.host.held(t.uid));
      if (needed) continue;
      this.seeds.delete(uid);
      this.host.changed(uid);
    }
  }
}
