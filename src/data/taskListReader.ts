import { reducer, sameFields, type Task, type TaskMap } from '../model';
import type { TodoStore } from './caldav';
import { errorText } from './errorText';
import { runInSession } from './session';
import { entryFrom, type TaskListState } from './taskListState';
import type { TaskListStorage } from './taskListStorage';
import type { ControllerOptions, ServerEntry } from './taskListTypes';

export interface TaskListReaderHost {
  /** A move holds the list (`TaskListMoves.reservation`): requested reads wait for its end. */
  reservation(): { ended: Promise<void> } | null;
  /** The structural checks after a read (`TaskListConflicts.checkStructure`). */
  checkStructure(view: { base: TaskMap; cloud: TaskMap; current: TaskMap; next: TaskMap }): Promise<void>;
}

/**
 * Reads a task list from the server (REPORT) into its state. Reads run one at a time, in call
 * order. A REPORT never replaces the server base (ETag + text) of a task that has an unsynced
 * edit, is being written, or was written while the REPORT was out: the local edit then meets the
 * server's change as a 412, never as a blind overwrite, and an older answer never reverts a newer
 * write. Each read runs the structural checks while anything is pending or held.
 */
export class TaskListReader {
  /** Tail of the queue of reads, and the read currently running. */
  private reads: Promise<unknown> = Promise.resolve();
  /** The read running now. */
  currentRead: Promise<boolean> | null = null;
  /** A read succeeded (a hydrated cache alone may be out of date). */
  private readOnce = false;
  /** The last read failed. Unlike `readError`, dismissing the banner does not clear it. */
  private lastReadFailed = false;

  constructor(
    private readonly state: TaskListState,
    private readonly store: TodoStore,
    private readonly storage: TaskListStorage,
    private readonly options: Pick<ControllerOptions, 'session' | 'onError'>,
    private readonly host: TaskListReaderHost,
  ) {}

  /** See `TaskListController.unread`. */
  unread(): boolean {
    return !this.readOnce || this.lastReadFailed;
  }

  /** See `TaskListController.refresh`. */
  refresh(): Promise<boolean> {
    const run = this.reads.then(async () => {
      for (let r = this.host.reservation(); r; r = this.host.reservation()) await r.ended;
      return this.readAlone();
    });
    this.reads = run.catch(() => {});
    return run;
  }

  /** Reads once no other read runs (reads never overlap; the worker's own read doesn't queue behind a move). */
  async readAlone(): Promise<boolean> {
    while (this.currentRead) await this.currentRead.catch(() => {});
    const read = this.read();
    this.currentRead = read;
    try {
      return await read;
    } finally {
      if (this.currentRead === read) this.currentRead = null;
    }
  }

  private async read(): Promise<boolean> {
    const s = this.state;
    if (this.storage.records) await this.storage.hydrate();
    if (s.retired) return false;
    if (!s.exists()) {
      // Not on the server yet: it is new, so what is here is all there is.
      this.readOnce = true;
      this.lastReadFailed = false;
      s.set({ loading: false, loadedOnce: true });
      return true;
    }
    s.readError = undefined;
    s.set({ loading: true, ...s.errorState() });
    const sentAt = s.writeSeq;
    const staleMark = s.staleMark;
    try {
      const objects = await runInSession(this.options.session, () => this.store.listTodos(s.listUrl));
      const fresh = new Map<string, ServerEntry>();
      for (const obj of objects) {
        const entry = entryFrom(obj);
        // A task whose record couldn't be read stays out of view (its local state is unknown).
        if (entry && !s.unreadable.has(entry.task.uid)) fresh.set(entry.task.uid, entry);
      }
      // Tasks this answer may not touch: their local state and server base stay as they are.
      const keep = (uid: string) =>
        s.dirty.has(uid) || s.writing === uid || (s.lastWrite.get(uid) ?? 0) > sentAt;

      const current = s.snapshot.ui.tasks;
      const next: Record<string, Task> = {};
      for (const [uid, e] of fresh) {
        if (keep(uid)) continue;
        // Keep the identity of unchanged tasks so memoised rows don't re-render.
        const local = current[uid];
        next[uid] = local && sameFields(local, e.task) ? local : e.task;
      }
      for (const uid in current) {
        // Unsynced or just-written local state wins over this answer.
        if (keep(uid)) next[uid] = current[uid];
        // Brand-new local tasks (still empty, not created yet) stay.
        else if (!fresh.has(uid) && current[uid].title.trim() === '') next[uid] = current[uid];
      }
      // Before the bases change: an orphan keeps its deleted parent's last server text.
      const cloud: Record<string, Task> = {};
      for (const [uid, entry] of fresh) cloud[uid] = entry.task;
      const structure = this.host.checkStructure({ base: s.serverTasks(), cloud, current, next });

      // Unchanged entries stay (a re-set of an equal entry writes no record).
      for (const uid of [...s.server.keys()]) if (!keep(uid) && !fresh.has(uid)) s.server.delete(uid);
      // A dirty task keeps its base even when the server has a newer version: its write meets a
      // 412 and is merged there.
      for (const [uid, e] of fresh) if (!keep(uid)) s.server.set(uid, e);

      const complete = !s.dirty.size && !s.writing && s.writeSeq === sentAt;
      for (const [uid, seq] of s.lastWrite) if (seq <= sentAt) s.lastWrite.delete(uid);

      const ui = s.snapshot.loadedOnce || s.snapshot.ui.editingUid || s.snapshot.ui.draftUid
        ? reducer(s.snapshot.ui, { type: 'setTasks', tasks: next })
        : reducer(s.snapshot.ui, { type: 'load', tasks: next });
      this.lastReadFailed = false;
      this.readOnce = true;
      if (s.staleMark === staleMark) s.stale = false;
      s.set({ ui, loading: false, loadedOnce: true, ...s.errorState() });
      s.seeds.prune(); // e.g. a deleted parent is back
      s.log(`refresh: ${fresh.size} tasks`);
      await structure;
      return complete;
    } catch (err) {
      s.readError = errorText(err);
      this.lastReadFailed = true;
      s.set({ loading: false, ...s.errorState() });
      this.options.onError?.(err);
      throw err;
    }
  }
}
