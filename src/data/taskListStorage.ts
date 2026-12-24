import { reducer, type Task } from '../model';
import { errorCategory } from './errorText';
import { CorruptRecordError, type SyncStore } from './sync/store';
import { WriteBehind, type Timers, type WriteBatch } from './sync/writeBehind';
import type { TaskListState } from './taskListState';
import { PERSIST_FAILED } from './sync/messages';
import { fromRecords, keptPrefix, keptSeqKey, taskKey, taskPrefix, toRecord, type TaskRecord } from './taskRecords';

/** A write waits because its records couldn't be stored; it is sent once the device store recovers. */
export class NotStoredError extends Error {
  constructor() {
    super('Records not stored');
    this.name = 'NotStoredError';
  }
}

/** A merge conflict couldn't be stored: nothing is held, and the write waits with an error. */
export class ConflictNotStoredError extends NotStoredError {}

export interface TaskListStorageHost {
  /** The device store recovered: the writes that waited for their records may go out. */
  recovered(): void;
  /** The unreadable records were discarded: idle writes may go out. */
  resumeWrites(): void;
}

/**
 * A task list's records on the device (docs/architecture.md, "Local storage"). Every change of a task's
 * base, local copy, dirty state or write bookkeeping is written behind to its `task/<list>/<uid>`
 * record (taskRecords.ts), one batch per microtask turn; kept titles go to `kept/<list>/<id>`.
 * `hydrate()` restores them into the state once. `stored()` lets the worker send a request only
 * after every recorded change is stored. A failed persist is retried with backoff (`WriteBehind`)
 * and `host.recovered` is told when it succeeds. A record that can't be read blocks sending for the
 * list and stays out of view; it is never overwritten. Without a `SyncStore` nothing is stored.
 */
export class TaskListStorage {
  private hydration: Promise<void> | null = null;
  /** Hydrating: the restored state is not written back. */
  private restoring = false;
  /** The records couldn't be scanned, or the list is retired: nothing is written. */
  private persistOff = false;
  /** The write-behind queue of the records (tokens: task keys, and the kept counter key for kept titles). */
  private readonly queue: WriteBehind | undefined;

  constructor(
    private readonly state: TaskListState,
    readonly records: SyncStore | undefined,
    timers: Timers | undefined,
    private readonly host: TaskListStorageHost,
  ) {
    if (records) {
      this.queue = new WriteBehind(records, {
        build: (tokens) => this.buildBatch(tokens),
        timers,
        onFailure: (err) => {
          if (err !== undefined) state.log(`persist failed: ${errorCategory(err)}`);
          const message = err === undefined ? undefined : PERSIST_FAILED;
          if (message !== state.persistError) {
            state.persistError = message;
            state.storageDismissed = false;
            state.set(state.errorState());
          }
          // Recovered: the writes that waited for their records go out now.
          if (err === undefined) host.recovered();
        },
      });
    }
  }

  /** Every marked change is stored (or nothing is stored at all). */
  get idle(): boolean {
    return !this.queue || this.queue.idle;
  }

  /** Changes are being stored: a PUT's payload is stored as uncertain before it is sent. */
  get storing(): boolean {
    return !!this.queue && !this.persistOff;
  }

  /** See `TaskListController.hydrate`. */
  hydrate(): Promise<void> {
    if (!this.records) return Promise.resolve();
    this.hydration ??= this.restore(this.records);
    return this.hydration;
  }

  /** Resolves when every change recorded so far is stored (waits through failed, retried persists). */
  persisted(): Promise<void> {
    return Promise.all([this.queue?.persisted(), this.state.holds.settled()]).then(() => {});
  }

  /**
   * Waits until every recorded change is stored, one write attempt at a time. Throws
   * `NotStoredError` when an attempt fails: the worker stops (the write stays dirty) instead of
   * waiting for the retry, and the queue's recovery resumes it. Callers decide synchronously after it.
   */
  async stored(): Promise<void> {
    const queue = this.queue;
    if (!queue) return;
    while (!queue.idle) if (!(await queue.settle())) throw new NotStoredError();
  }

  /**
   * Waits until every recorded change is stored, or until one write attempt failed (the queue's
   * retry takes it from there). Unlike `stored`, it never throws.
   */
  async drain(): Promise<void> {
    const queue = this.queue;
    if (queue) while (!queue.idle && (await queue.settle()));
  }

  /** Nothing more is stored (the list is retired, or the account is gone). */
  stop() {
    this.persistOff = true;
    this.queue?.dispose();
  }

  /** The task's persisted state changed: its record is written with the next batch. */
  changed(uid: string) {
    if (this.restoring || this.persistOff) return;
    if (this.state.holds.deferring(uid)) return; // written once its conflict is stored
    this.queue?.mark(taskKey(this.state.listUrl, uid));
  }

  /** The kept titles changed (token: the counter's key). */
  keptMoved() {
    if (this.restoring || this.persistOff) return;
    this.queue?.mark(keptSeqKey(this.state.listUrl));
  }

  /** Records that couldn't be read (tasks and kept titles): counted as pending, never sent. */
  unreadableRecords(): number {
    return this.state.unreadable.size + this.state.kept.unreadable;
  }

  /** See `TaskListController.discardUnreadable`. */
  async discardUnreadable(): Promise<void> {
    const { records, state } = this;
    if (!records || !this.unreadableRecords()) return;
    const uids = [...state.unreadable];
    const keys = [...uids.map((uid) => taskKey(state.listUrl, uid)), ...state.kept.unreadableKeys];
    await records.batch([], keys);
    for (const uid of uids) state.unreadable.delete(uid);
    state.kept.forgetUnreadable();
    if (!this.persistOff) state.blocked = false;
    state.log(`discarded ${keys.length} unreadable records`);
    state.set(state.errorState());
    this.host.resumeWrites();
  }

  /** Something couldn't be read: send nothing, and (`stopWrites`) overwrite nothing. */
  private blockUnreadable(stopWrites: boolean) {
    if (stopWrites) this.persistOff = true;
    this.state.blocked = true;
    this.state.storageDismissed = false;
  }

  private async restore(records: SyncStore): Promise<void> {
    const { state } = this;
    const taskRows: { key: string; value: unknown }[] = [];
    const keptRows: { key: string; value: unknown }[] = [];
    const corruptTasks: string[] = [];
    const corruptKept: string[] = [];
    let storedSeq: unknown;
    try {
      const tasks = taskPrefix(state.listUrl);
      const kept = keptPrefix(state.listUrl);
      taskRows.push(...await records.scan<unknown>(tasks, { onCorrupt: (key) => corruptTasks.push(key.slice(tasks.length)) }));
      keptRows.push(...await records.scan<unknown>(kept, { onCorrupt: (key) => corruptKept.push(key.slice(kept.length)) }));
      try {
        storedSeq = (await records.get<unknown>(keptSeqKey(state.listUrl))) ?? 0;
      } catch (err) {
        if (!(err instanceof CorruptRecordError)) throw err;
        storedSeq = undefined;
      }
    } catch (err) {
      this.blockUnreadable(true);
      state.log(`hydrate failed: ${errorCategory(err)}`);
      state.set(state.errorState());
      return;
    }
    this.restoring = true;
    try {
      this.apply(taskRows, keptRows, corruptTasks, corruptKept, storedSeq);
    } catch (err) {
      // A record passed the checks but can't be used: treat the list like an unreadable store.
      this.blockUnreadable(true);
      state.log(`hydrate failed: ${errorCategory(err)}`);
      state.set(state.errorState());
    } finally {
      this.restoring = false;
    }
  }

  private apply(
    taskRows: { key: string; value: unknown }[],
    keptRows: { key: string; value: unknown }[],
    corruptTasks: string[],
    corruptKept: string[],
    storedSeq: unknown,
  ) {
    const { state } = this;
    const { tasks, corrupt } = fromRecords(state.listUrl, taskRows);
    const restoreKept = state.kept.restore(keptRows, corruptKept, storedSeq);
    for (const uid of [...corruptTasks, ...corrupt]) state.unreadable.add(uid);

    const map: Record<string, Task> = { ...state.snapshot.ui.tasks };
    let restored = 0;
    for (const r of tasks) {
      const { uid } = r;
      if (state.server.has(uid) || map[uid] || state.dirty.has(uid) || state.writing === uid) continue;
      restored++;
      if (r.base) state.server.set(uid, r.base);
      if (r.dirty) state.dirty.add(uid);
      if (r.rev) state.revisions.set(uid, r.rev);
      if (r.uncertain) state.uncertain.set(uid, r.uncertain);
      if (r.acknowledged) state.acknowledged.set(uid, r.acknowledged);
      if (r.filename !== undefined) state.filenames.set(uid, r.filename);
      if (r.held) state.holds.restore(uid);
      if (r.seed !== undefined) state.seeds.restore(uid, r.seed);
      if (r.acceptedParent !== undefined) state.holds.accept(uid, r.acceptedParent, true);
      if (r.deleted) state.deletedReasons.set(uid, r.deleted.reason);
      const task = r.dirty ? r.local : r.base?.task;
      if (task) map[uid] = task;
    }
    const restoredKept = restoreKept();

    if (state.unreadable.size || state.kept.unreadable) {
      this.blockUnreadable(false);
      state.log(`hydrate: ${state.unreadable.size + state.kept.unreadable} unreadable records`);
    }
    // The cache may be out of date: read before the next send.
    state.markStale();
    const any = restored > 0 || restoredKept > 0;
    const { ui: current } = state.snapshot;
    const ui = !any
      ? current
      : state.snapshot.loadedOnce || current.editingUid || current.draftUid
        ? reducer(current, { type: 'setTasks', tasks: map })
        : reducer(current, { type: 'load', tasks: map });
    state.set({ ui, ...(any ? { loadedOnce: true } : {}), ...state.errorState() });
    state.log(`hydrate: ${restored} tasks`);
  }

  /** The records for the marked tokens, from the current state. */
  private buildBatch(tokens: readonly string[]): WriteBatch {
    const puts: { key: string; value: unknown }[] = [];
    const deletes: string[] = [];
    const prefix = taskPrefix(this.state.listUrl);
    const keptToken = keptSeqKey(this.state.listUrl);
    let keptChanged = false;
    for (const token of tokens) {
      if (token === keptToken) {
        keptChanged = true;
        continue;
      }
      const uid = token.slice(prefix.length);
      if (this.state.unreadable.has(uid)) continue; // left as it is
      const record = this.recordOf(uid);
      if (record) puts.push({ key: token, value: record });
      else deletes.push(token);
    }
    if (!keptChanged) return { puts, deletes };
    const written = this.state.kept.batch(puts, deletes);
    return { puts, deletes, written };
  }

  private recordOf(uid: string): TaskRecord | undefined {
    const { state } = this;
    const inFlight = state.inFlight.get(uid);
    const local = state.snapshot.ui.tasks[uid];
    const dirty = state.dirty.has(uid) || (state.writing === uid && !state.discardedWrite);
    if (!dirty || local) state.deletedReasons.delete(uid); // no longer an unsent delete
    return toRecord({
      base: state.server.get(uid),
      local,
      dirty,
      rev: state.revisionOf(uid),
      uncertain: [...(state.uncertain.get(uid) ?? []), ...(inFlight ? [inFlight] : [])],
      acknowledged: state.acknowledged.get(uid),
      filename: state.filenames.get(uid),
      held: state.holds.has(uid) ? 'conflict' : undefined,
      seed: state.seeds.get(uid),
      acceptedParent: state.holds.acceptedParent(uid),
      deletedReason: state.deletedReasons.get(uid),
    });
  }
}
