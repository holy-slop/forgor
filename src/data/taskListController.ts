import { runInSession, type WriteSession } from './session';
import {
  defaultNewUid,
  effectiveParent,
  initialState,
  parseTodo,
  reducer,
  reparent,
  createTodoIcs,
  updateTodoIcs,
  type Action,
  type State,
  type Task,
  type TaskMap,
} from '../model';
import { PreconditionFailedError, withSlash, type TodoObject, type TodoStore } from './caldav';
import { errorCategory, errorText } from './errorText';

/**
 * One task list, backed by a CalDAV collection. UI-agnostic: the screen subscribes with
 * useSyncExternalStore; the Node integration script drives it directly.
 *
 * Model actions go through the existing reducer. Afterwards every task whose object identity
 * changed (the model keeps identity for unchanged tasks) is marked dirty, and a single
 * sequential worker reconciles dirty tasks with the server:
 *   local only      -> PUT If-None-Match:* (skipped while the title is still empty)
 *   server only     -> DELETE If-Match
 *   both, differing -> PUT If-Match with only the changed properties (updateTodoIcs)
 * A 412 takes the server version unless it confirms a transport-failed PUT.
 *
 * Reads (`refresh`) run one at a time, in call order. A REPORT never replaces the server base
 * (ETag + text) of a task that has an unsynced edit, is being written, or was written while the
 * REPORT was out: the local edit then meets the server's change as a 412, never as a blind
 * overwrite, and an older answer never reverts a newer write.
 *
 * Moves between lists (driven by the account store) reserve the list: `reserve()` waits for the
 * running read and drains the worker, then hands out a `TransferLease`. While reserved, edits are
 * refused with a notice (`snapshot.reserved` lets the UI disable them) and refreshes wait.
 */

export interface ServerEntry {
  url: string;
  etag: string;
  ics: string;
  task: Task;
}

export interface ControllerSnapshot {
  ui: State;
  loading: boolean;
  /** Dirty + in-flight task writes. */
  pending: number;
  /** Last user-facing message (conflict, refused action, error); cleared by `clearNotice`. */
  notice?: string;
  /** Last refused title commit, available even if its editor was unmounted. */
  refusedEdit?: Extract<Action, { title: string }>;
  /** Why the last read or write failed: safe display text (never the raw exception message). */
  error?: string;
  readOnly: boolean;
  /** A move between lists holds this list: edits are refused until it ends. */
  reserved: boolean;
  loadedOnce: boolean;
}

/** Exclusive access to a reserved list for a move. Only the holder reads while it lasts. */
export interface TransferLease {
  /** Fetches the list now (refreshes requested by others wait for `end`). */
  refresh(): Promise<void>;
  /** The tasks moved away: forget them without any request. */
  release(uids: readonly string[]): void;
  /** Objects moved in: take them as the server has them (no request). */
  adopt(objects: readonly TodoObject[]): void;
  /**
   * Makes the task the last top-level task (written by the worker). Returns the sort order it
   * gets, or undefined when the task is missing or the list is read-only.
   */
  placeAtEnd(uid: string): { sortOrder: number } | undefined;
  /** Resolves when the worker is idle. */
  flush(): Promise<void>;
  end(): void;
}

export interface ControllerOptions {
  session?: WriteSession;
  /** The list cannot be edited (e.g. read-only on the server). Default false. */
  readOnly?: boolean;
  now?: () => Date;
  /** Called with a message for logs; never receives task contents or credentials. */
  log?: (message: string) => void;
  /** Every failed refresh or write, as thrown by the store (the account store classifies them). */
  onError?: (err: unknown) => void;
}

const READ_ONLY_NOTICE = 'This list is read-only.';
const MOVING_NOTICE = 'Tasks are being moved. Try again when the move has finished.';

function depthOf(tasks: TaskMap, uid: string): number {
  let depth = 0;
  let cursor = effectiveParent(tasks, tasks[uid]);
  while (cursor) {
    depth++;
    cursor = effectiveParent(tasks, tasks[cursor]);
  }
  return depth;
}

export class TaskListController {
  private snapshot: ControllerSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly server = new Map<string, ServerEntry>();
  private readonly dirty = new Set<string>();
  private readonly failures = new Map<string, string>();
  private readonly acknowledged = new Map<string, Pick<ServerEntry, 'url' | 'task'>>();
  private readonly uncertain = new Map<string, Task[]>();
  private readonly filenames = new Map<string, string>();
  private discardedWrite = false;
  private working: Promise<void> | null = null;
  private readonly now: () => Date;
  private readOnly: boolean;
  private reservation: { ended: Promise<void> } | null = null;
  /** Tail of the queue of reads, and the read currently running. */
  private reads: Promise<unknown> = Promise.resolve();
  private currentRead: Promise<boolean> | null = null;
  /** The uid the worker is writing right now. */
  private writing: string | undefined;
  private editDuringWrite: ControllerSnapshot['refusedEdit'];
  /** Server writes, numbered: a REPORT sent before a task's last write must not touch that task. */
  private writeSeq = 0;
  private readonly lastWrite = new Map<string, number>();

  constructor(
    private readonly store: TodoStore,
    readonly listUrl: string,
    private readonly options: ControllerOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.readOnly = options.readOnly ?? false;
    this.snapshot = {
      ui: initialState({}),
      loading: false,
      pending: 0,
      readOnly: this.readOnly,
      reserved: false,
      loadedOnce: false,
    };
  }

  // -- store protocol (useSyncExternalStore) ---------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ControllerSnapshot => this.snapshot;

  private set(patch: Partial<ControllerSnapshot>) {
    const failed = this.failures.values().next().value;
    if (failed && !patch.error) patch.error = failed;
    const writing = this.writing !== undefined && !this.discardedWrite && !this.dirty.has(this.writing);
    this.snapshot = { ...this.snapshot, ...patch, pending: this.dirty.size + Number(writing) };
    for (const l of this.listeners) l();
  }

  private log(message: string) {
    this.options.log?.(message);
  }

  discardRefusedEdit(edit: NonNullable<ControllerSnapshot['refusedEdit']>) {
    if (edit === this.snapshot.refusedEdit) this.set({ refusedEdit: undefined });
  }

  clearNotice() {
    this.set({ notice: undefined, error: undefined });
  }

  serverEntry(uid: string): ServerEntry | undefined {
    return this.server.get(uid);
  }

  /** The task has a local change that is not on the server yet (e.g. after a failed write). */
  hasPendingWrite(uid: string): boolean {
    return (this.writing === uid && !this.discardedWrite) || this.isDirty(uid);
  }

  isDirty(uid: string): boolean {
    return this.dirty.has(uid);
  }

  /** The server's permissions changed (e.g. a share became read-only). Keeps this instance. */
  setReadOnly(readOnly: boolean, { preservePending = false } = {}): void {
    if (readOnly === this.readOnly) return;
    this.readOnly = readOnly;
    if (!readOnly || preservePending) return this.set({ readOnly });
    this.discardPending();
  }

  discardPending() {
    if (!this.readOnly) return;

    const tasks: Record<string, Task> = {};
    for (const [uid, entry] of this.server) tasks[uid] = entry.task;
    const pending = this.dirty.size || this.writing || this.snapshot.ui.editingUid;
    this.dirty.clear();
    this.failures.clear();
    this.acknowledged.clear();
    this.uncertain.clear();
    this.filenames.clear();
    this.discardedWrite = !!this.writing;
    this.set({
      readOnly: true,
      ui: { ...this.snapshot.ui, tasks, editingUid: undefined, draftUid: undefined },
      ...(pending ? { error: undefined, notice: 'This list is now read-only. Pending changes were discarded.' } : {}),
    });
  }

  private markWritten(uid: string) {
    this.lastWrite.set(uid, ++this.writeSeq);
  }

  // -- moving between lists (the account store drives these) ------------------------------------

  /**
   * Reserves the list for a move: edits are refused from now on, then the running read finishes
   * and the worker is drained (a write that fails stays dirty; check `isDirty`).
   */
  async reserve(): Promise<TransferLease> {
    while (this.reservation) await this.reservation.ended;
    let finish!: () => void;
    this.reservation = { ended: new Promise<void>((resolve) => (finish = resolve)) };
    const releaseReservation = () => {
      this.reservation = null;
      finish();
      this.set({ reserved: false });
    };
    try {
      this.set({ reserved: true });
      if (this.currentRead) await this.currentRead.catch(() => {});
      await this.flush();
    } catch (error) {
      releaseReservation();
      throw error;
    }

    let ended = false;
    const live = () => {
      if (ended) throw new Error('The transfer lease has ended');
    };
    return {
      refresh: () => {
        live();
        return this.read().then(() => {});
      },
      release: (uids) => {
        live();
        this.release(uids);
      },
      adopt: (objects) => {
        live();
        this.adopt(objects);
      },
      placeAtEnd: (uid) => {
        live();
        return this.placeAtEnd(uid);
      },
      flush: () => this.flush(),
      end: () => {
        if (ended) return;
        ended = true;
        releaseReservation();
      },
    };
  }

  private release(uids: readonly string[]): void {
    const tasks: Record<string, Task> = { ...this.snapshot.ui.tasks };
    for (const uid of uids) {
      delete tasks[uid];
      this.server.delete(uid);
      this.dirty.delete(uid);
    }
    let ui = reducer(this.snapshot.ui, { type: 'setTasks', tasks });
    if (ui.editingUid && !tasks[ui.editingUid]) ui = { ...ui, editingUid: undefined };
    this.set({ ui });
  }

  private adopt(objects: readonly TodoObject[]): void {
    const tasks: Record<string, Task> = { ...this.snapshot.ui.tasks };
    for (const obj of objects) {
      const entry = this.entryFrom(obj);
      if (!entry) continue;
      this.server.set(entry.task.uid, entry);
      this.dirty.delete(entry.task.uid);
      tasks[entry.task.uid] = entry.task;
    }
    this.set({ ui: reducer(this.snapshot.ui, { type: 'setTasks', tasks }) });
  }

  private placeAtEnd(uid: string): { sortOrder: number } | undefined {
    const tasks = this.snapshot.ui.tasks;
    if (!tasks[uid] || this.readOnly) return undefined;
    const placed = reparent(tasks, uid, undefined, Number.MAX_SAFE_INTEGER);
    for (const key in placed) if (placed[key] !== tasks[key]) this.dirty.add(key);
    this.set({ ui: reducer(this.snapshot.ui, { type: 'setTasks', tasks: placed }) });
    void this.flush();
    return { sortOrder: placed[uid].sortOrder };
  }

  // -- loading ---------------------------------------------------------------------------------

  /**
   * Fetches the whole list. Local tasks with unsynced changes are kept. Reads run one after another
   * in call order and wait for moves. Returns false if protected writes prevented a full merge.
   */
  refresh(): Promise<boolean> {
    const run = this.reads.then(async () => {
      while (this.reservation) await this.reservation.ended;
      const read = this.read();
      this.currentRead = read;
      try {
        return await read;
      } finally {
        if (this.currentRead === read) this.currentRead = null;
      }
    });
    this.reads = run.catch(() => {});
    return run;
  }

  private async read(): Promise<boolean> {
    this.set({ loading: true, error: undefined });
    const sentAt = this.writeSeq;
    try {
      const objects = await runInSession(this.options.session, () => this.store.listTodos(this.listUrl));
      const fresh = new Map<string, ServerEntry>();
      for (const obj of objects) {
        const entry = this.entryFrom(obj);
        if (entry) fresh.set(entry.task.uid, entry);
      }
      // Tasks this answer may not touch: their local state and server base stay as they are.
      const keep = (uid: string) =>
        this.dirty.has(uid) || this.writing === uid || (this.lastWrite.get(uid) ?? 0) > sentAt;

      for (const uid of [...this.server.keys()]) if (!keep(uid)) this.server.delete(uid);
      for (const [uid, e] of fresh) if (!keep(uid)) this.server.set(uid, e);

      const current = this.snapshot.ui.tasks;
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
        else if (!fresh.has(uid) && !this.server.has(uid) && current[uid].title.trim() === '') next[uid] = current[uid];
      }
      const complete = !this.dirty.size && !this.writing && this.writeSeq === sentAt;
      for (const [uid, seq] of this.lastWrite) if (seq <= sentAt) this.lastWrite.delete(uid);

      const ui = this.snapshot.loadedOnce || this.snapshot.ui.editingUid || this.snapshot.ui.draftUid
        ? reducer(this.snapshot.ui, { type: 'setTasks', tasks: next })
        : reducer(this.snapshot.ui, { type: 'load', tasks: next });
      this.set({ ui, loading: false, loadedOnce: true });
      this.log(`refresh: ${fresh.size} tasks`);
      return complete;
    } catch (err) {
      this.set({ loading: false, error: errorText(err) });
      this.options.onError?.(err);
      throw err;
    }
  }

  private entryFrom(obj: TodoObject): ServerEntry | null {
    const parsed = parseTodo(obj.ics);
    if (!parsed || !parsed.task.uid) return null;
    return { url: obj.url, etag: obj.etag, ics: obj.ics, task: parsed.task };
  }

  // -- actions ---------------------------------------------------------------------------------

  /** False means the caller should retain the edit. */
  dispatch = (action: Action): boolean => {
    const prev = this.snapshot.ui;
    const refused = this.readOnly ? READ_ONLY_NOTICE : this.reservation ? MOVING_NOTICE : undefined;

    const missing = 'uid' in action && action.type !== 'toggleCollapsed' && !prev.tasks[action.uid];
    const mutation = !['toggleCollapsed', 'setShowCompleted', 'stopEditing', 'load'].includes(action.type);
    if (missing || (refused && mutation)) {
      this.set({
        notice: refused ?? 'This task is no longer in this list. Your change was not saved.',
        ...('title' in action ? { refusedEdit: action } : {}),
      });
      return false;
    }

    const next = reducer(prev, action);
    if (next.tasks !== prev.tasks && action.type !== 'load') {
      for (const uid of new Set([...Object.keys(prev.tasks), ...Object.keys(next.tasks)])) {
        if (prev.tasks[uid] !== next.tasks[uid]) this.dirty.add(uid);
      }
    }
    if ('title' in action && action.uid === this.writing) this.editDuringWrite = action;
    const reapplied = 'title' in action && this.snapshot.refusedEdit?.uid === action.uid;
    this.set({ ui: next, ...(reapplied ? { refusedEdit: undefined } : {}) });
    if (this.dirty.size > 0) void this.flush();
    return true;
  };

  /** A running worker already owns its retry. Only restart idle work left by other errors. */
  resumeWrites() {
    if (!this.working && this.dirty.size) void this.flush();
  }

  /** Resolves when every dirty task has been written (or failed). */
  flush(): Promise<void> {
    if (!this.working) {
      this.working = this.work().finally(() => {
        this.working = null;
        this.set({});
      });
    }
    return this.working;
  }

  private nextDirty(deferred: Set<string>): string | undefined {
    if (this.readOnly) return;
    const tasks = this.snapshot.ui.tasks;
    // Creates/updates parents-first, then deletes.
    const ready = [...this.dirty].filter(uid => !deferred.has(uid));
    const live = ready.filter((uid) => tasks[uid]);
    if (live.length > 0) {
      return live.sort((a, b) => depthOf(tasks, a) - depthOf(tasks, b))[0];
    }
    return ready[0];
  }

  private async work(): Promise<void> {
    const deferred = new Set<string>();
    for (let uid = this.nextDirty(deferred); uid !== undefined; uid = this.nextDirty(deferred)) {
      this.dirty.delete(uid);
      this.writing = uid;
      this.discardedWrite = false;
      this.set({});
      try {
        await runInSession(this.options.session, () => this.reconcile(uid));
        if (this.readOnly && this.dirty.has(uid)) return;
        this.uncertain.delete(uid);
        this.filenames.delete(uid);
        if (this.failures.delete(uid)) this.set({ error: undefined });
      } catch (err) {
        if (this.discardedWrite) continue;
        this.dirty.add(uid); // retry with the next flush (refresh, next edit)
        const createConflict = err instanceof PreconditionFailedError && !this.server.has(uid);
        const error = createConflict ? 'Could not save this task. Try again.' : errorText(err);
        this.failures.set(uid, error);
        this.set({ error });
        this.log(`write failed: ${errorCategory(err)}`);
        this.options.onError?.(err);
        if (createConflict) {
          deferred.add(uid);
          continue;
        }
        return;
      } finally {
        this.editDuringWrite = undefined;
        this.writing = undefined;
        // A request sent before revocation may still have committed.
        if (this.discardedWrite && !this.dirty.has(uid)) {
          const tasks = { ...this.snapshot.ui.tasks };
          const saved = this.server.get(uid);
          if (saved) tasks[uid] = saved.task;
          else delete tasks[uid];
          this.set({ ui: { ...this.snapshot.ui, tasks } });
        } else this.set({});
      }
    }
  }

  private async reconcile(uid: string, retry = true, vacancyRetries = 2): Promise<void> {
    if (this.discardedWrite) return;
    // Discovery may have revoked access while this worker waited for sign-in.
    if (this.readOnly) {
      this.dirty.add(uid);
      return;
    }
    if (this.acknowledged.has(uid)) {
      const confirmed = await this.readAcknowledged(uid);
      if (!confirmed || this.discardedWrite) return;
      if (this.readOnly) {
        this.dirty.add(uid);
        return;
      }
    }
    const local = this.snapshot.ui.tasks[uid];
    const srv = this.server.get(uid);
    const filename = this.filenames.get(uid) ?? uid;

    if (!local) {
      if (!srv) {
        if (this.uncertain.has(uid)) {
          const url = new URL(`${encodeURIComponent(filename)}.ics`, withSlash(this.listUrl)).href;
          await this.checkWrite(uid, url, true, retry);
        }
        return;
      }
      try {
        await this.store.deleteTodo(srv);
        this.server.delete(uid);
        this.markWritten(uid);
      } catch (err) {
        if (!(err instanceof PreconditionFailedError)) throw err;
        const fresh = await this.store.getTodo(srv.url);
        if (!this.discardedWrite) this.applyConflict(uid, fresh);
      }
      return;
    }

    if (!local.title.trim()) return;
    const now = this.now();
    const update = srv && updateTodoIcs(srv.ics, srv.task, local, now);
    if (srv && update && !update.changed.length) {
      // The user may have undone an edit whose response was lost.
      if (this.uncertain.has(uid)) await this.checkWrite(uid, srv.url, false, retry);
      return;
    }
    const ics = update?.ics ?? createTodoIcs(local, now);
    let result: { url: string; etag?: string };
    try {
      result = srv
        ? { url: srv.url, ...await this.store.updateTodo(srv, ics) }
        : await this.store.createTodo(this.listUrl, filename, ics);
    } catch (err) {
      if (err instanceof PreconditionFailedError && (retry || !srv)) {
        return this.checkWrite(uid, err.url, !srv, retry, vacancyRetries);
      }
      if (!this.discardedWrite && errorCategory(err) === 'offline') {
        const candidates = this.uncertain.get(uid) ?? [];
        candidates.push(parseTodo(ics)!.task);
        this.uncertain.set(uid, candidates);
      }
      throw err;
    }

    // A readback is a separate request. Its failure is never a lost PUT.
    this.uncertain.delete(uid);
    const task = parseTodo(ics)!.task;
    if (result.etag) {
      this.server.set(uid, { url: result.url, etag: result.etag, task, ics });
    } else {
      this.acknowledged.set(uid, { url: result.url, task });
      await this.readAcknowledged(uid);
      return;
    }
    this.markWritten(uid);
  }

  // Keep the acknowledged payload across GET failures. Never reuse the pre-PUT ETag.
  private async readAcknowledged(uid: string): Promise<boolean> {
    const sent = this.acknowledged.get(uid)!;
    const obj = await this.store.getTodo(sent.url);
    const fresh = obj && this.entryFrom(obj);
    this.acknowledged.delete(uid);
    if (!fresh || fresh.task.uid !== uid || !sameFields(sent.task, fresh.task)) {
      this.applyConflict(uid, obj);
      return false;
    }
    this.server.set(uid, { ...fresh, task: sent.task });
    this.markWritten(uid);
    return true;
  }

  private async checkWrite(uid: string, url: string, creating: boolean, retry: boolean, vacancyRetries = 2) {
    const obj = await this.store.getTodo(url);
    if (this.discardedWrite) return;
    if (creating && !obj && !this.uncertain.has(uid)) {
      if (!this.snapshot.ui.tasks[uid]) return;
      if (!vacancyRetries) throw new PreconditionFailedError(url);
      return this.reconcile(uid, retry, vacancyRetries - 1);
    }
    const fresh = obj && this.entryFrom(obj);
    if (creating && fresh && fresh.task.uid !== uid) {
      this.uncertain.delete(uid);
      if (!this.snapshot.ui.tasks[uid]) return;
      this.filenames.set(uid, defaultNewUid());
      if (!retry) throw new PreconditionFailedError(url);
      return this.reconcile(uid, false, vacancyRetries);
    }
    if (!fresh && creating && !this.snapshot.ui.tasks[uid]) return;
    const sent = fresh && this.uncertain.get(uid)?.find(task => sameFields(task, fresh.task));
    if (!fresh || fresh.task.uid !== uid || !sent) return this.applyConflict(uid, obj);

    this.server.set(uid, { ...fresh, task: sent });
    this.markWritten(uid);
    this.uncertain.delete(uid);
    if (retry) await this.reconcile(uid, false);
  }

  private applyConflict(uid: string, fresh: TodoObject | null) {
    const tasks: Record<string, Task> = { ...this.snapshot.ui.tasks };
    const title = this.server.get(uid)?.task.title || tasks[uid]?.title || 'A task';
    const candidate = fresh && this.entryFrom(fresh);
    const entry = candidate?.task.uid === uid ? candidate : null;
    if (entry) {
      this.server.set(uid, entry);
      tasks[uid] = entry.task;
    } else {
      this.server.delete(uid);
      delete tasks[uid];
    }
    this.dirty.delete(uid);
    this.markWritten(uid);
    this.set({
      ui: reducer(this.snapshot.ui, { type: 'setTasks', tasks }),
      ...(entry
        ? { notice: `"${title}" was changed on the server. Showing the latest version.` }
        : this.editDuringWrite
          ? { refusedEdit: this.editDuringWrite, notice: 'This task left the list. Your newer change was not saved.' }
          : { notice: `"${title}" was deleted on the server.` }),
    });
    this.log('conflict: took the server version');
  }
}

/** Equal for every field the codec writes (completedAt uses server precision). */
function sameFields(a: Task, b: Task): boolean {
  return (
    a.title === b.title &&
    (a.notes ?? '') === (b.notes ?? '') &&
    a.completed === b.completed &&
    (a.due ?? '') === (b.due ?? '') &&
    a.start === b.start && a.url === b.url &&
    a.createdAt === b.createdAt && a.modifiedAt === b.modifiedAt &&
    a.completedAt?.slice(0, 19) === b.completedAt?.slice(0, 19) &&
    JSON.stringify(a.tags) === JSON.stringify(b.tags) &&
    JSON.stringify(a.recurrence) === JSON.stringify(b.recurrence) &&
    (a.parentUid ?? '') === (b.parentUid ?? '') &&
    a.sortOrder === b.sortOrder
  );
}
