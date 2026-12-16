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
import { AuthError, ConflictError, HttpError, toAppError } from './errors';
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
 * Failed writes. A transient failure (offline, sign-in, 5xx, 408, 429) stops the worker; the edit
 * stays dirty and `error` says why until the user dismisses it or the write succeeds. Any other
 * 4xx (but 412) is a refusal: the task stays dirty and is listed in `refused`, the rest of the
 * queue drains (children of a refused create wait for it), and it is not sent again until `sync`,
 * a new edit of that task, or `revert` (take the server version). One-off messages (conflicts,
 * refused actions) are a queue: `notice` is the oldest unseen one and `clearNotice` removes it.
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
  /** Oldest unseen one-off message (conflict, refused action); `clearNotice` shows the next one. */
  notice?: string;
  /** Identity of `notice`: pass it to `clearNotice` so only that event is acknowledged. */
  noticeId?: number;
  /** Last refused title commit, available even if its editor was unmounted. */
  refusedEdit?: Extract<Action, { title: string }>;
  /**
   * Why the last read failed, or why a write keeps failing (offline, server error): safe display
   * text, never the raw exception message. Cleared by `dismissError` or when the write succeeds.
   */
  error?: string;
  /** Writes the server refused (permanent 4xx). The edits are kept until `sync` or `revert`. */
  refused: readonly RefusedWrite[];
  /**
   * Titles typed while the list left the account (FX6 C1). Each is its own record, never task
   * state, so no server answer changes it. Sent when the list is writable again, conditional on
   * the version it was typed against; `kept` says why it could not be saved (Copy, Discard).
   */
  recovery: readonly RecoveryTitle[];
  /** Part of `pending` that is not sent until the user acts (refused writes and what waits on them). */
  waiting: number;
  readOnly: boolean;
  /** A move between lists holds this list: edits are refused until it ends. */
  reserved: boolean;
  loadedOnce: boolean;
}

export interface RecoveryTitle {
  uid: string;
  title: string;
  kept?: string;
}

/** A recovery title with the server version (URL, ETag, data) it was typed against. */
interface RecoveryRecord extends RecoveryTitle {
  base: ServerEntry;
}

const KEPT_CHANGED = 'Your title wasn’t saved because the reminder changed on the server.';
const KEPT_DELETED = 'Your title wasn’t saved because the reminder was deleted on the server.';

export interface RefusedWrite {
  uid: string;
  /** E.g. `Couldn't save "X": the server refused it.` */
  message: string;
  /** The server has a version to revert to (false: a refused create, revert discards it). */
  onServer: boolean;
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

/** Offline, sign-in, server errors and throttling are retried later; other 4xx (but 412) are refusals. */
function isRefusal(err: unknown): boolean {
  const e = toAppError(err);
  if (!(e instanceof HttpError) || e instanceof AuthError || e instanceof ConflictError) return false;
  return e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
}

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
  /** Failed writes by uid (display text). Kept until the write succeeds or is given up. */
  private readonly failures = new Map<string, string>();
  /** Refused writes, shown until their uid's outcome changes (written, failed otherwise, reverted). */
  private readonly refusals = new Set<string>();
  /** Refused writes the user asked to send again (`sync` or a new edit); cleared when attempted. */
  private readonly retryable = new Set<string>();
  /** Monotonic local edit revision per uid, bumped by every change of that task. */
  private readonly revisions = new Map<string, number>();
  /** Write attempts per uid: a Revert is void once the uid is sent again. */
  private readonly attempts = new Map<string, number>();
  /**
   * Errors thrown by a refused PUT/DELETE, with the local revision the refused payload was built
   * from (classified where the mutation is sent).
   */
  private readonly refusalErrors = new WeakMap<object, number>();
  private readonly notices: { id: number; message: string }[] = [];
  private noticeSeq = 0;
  /** Failures the user dismissed: hidden while they repeat unchanged. */
  private readonly dismissed = new Set<string>();
  private readError: string | undefined;
  /** The generic write banner and the uid whose failure it describes. */
  private writeError: { uid: string; message: string } | undefined;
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
      refused: [],
      recovery: [],
      waiting: 0,
    };
  }

  // -- store protocol (useSyncExternalStore) ---------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ControllerSnapshot => this.snapshot;

  private set(patch: Partial<ControllerSnapshot>) {
    const writing = this.writing !== undefined && !this.discardedWrite && !this.dirty.has(this.writing);
    const refused = this.refusedList();
    // Recovery titles are unsaved work of their own (a uid may also have a queued edit).
    const records = [...this.recovery.values()].filter((r) => !this.dirty.has(r.uid));
    const kept = records.filter((r) => r.kept).length;
    // Nothing is sent while the list is read-only: all of it waits on the user (Discard).
    const waiting = this.readOnly
      ? this.dirty.size + records.length
      : [...this.dirty].filter((uid) => this.waitsForUser(uid)).length + kept;
    const recovery = this.recoveryList();
    this.snapshot = {
      ...this.snapshot, ...patch, refused, recovery, waiting,
      pending: this.dirty.size + records.length + Number(writing),
    };
    for (const l of this.listeners) l();
  }

  private recoveryList(): readonly RecoveryTitle[] {
    const previous = this.snapshot.recovery;
    const next = [...this.recovery.values()].map(({ uid, title, kept }) => (kept ? { uid, title, kept } : { uid, title }));
    const same = previous.length === next.length &&
      next.every((r, i) => r.uid === previous[i].uid && r.title === previous[i].title && r.kept === previous[i].kept);
    return same ? previous : next;
  }

  private refusedList(): readonly RefusedWrite[] {
    const previous = this.snapshot.refused;
    const next = [...this.refusals].map((uid) => ({
      uid,
      message: this.failures.get(uid) ?? '',
      onServer: this.server.has(uid),
    }));
    const same = next.length === previous.length && next.every((r, i) =>
      r.uid === previous[i].uid && r.message === previous[i].message && r.onServer === previous[i].onServer);
    return same ? previous : next;
  }

  /** A refused write the user hasn't asked to send again: it is skipped by the worker. */
  private held(uid: string): boolean {
    return this.refusals.has(uid) && !this.retryable.has(uid);
  }

  /** Not sendable until the user acts: a held refusal, or under a held refused create. */
  private waitsForUser(uid: string): boolean {
    return this.held(uid) || this.underHeldCreate(uid, (p) => this.held(p));
  }

  /** An ancestor matching `held` has no server copy yet (subtasks would point at a missing parent). */
  private underHeldCreate(uid: string, held: (uid: string) => boolean): boolean {
    const tasks = this.snapshot.ui.tasks;
    if (!tasks[uid]) return false;
    for (let p = effectiveParent(tasks, tasks[uid]); p; p = effectiveParent(tasks, tasks[p])) {
      if (held(p) && !this.server.has(p)) return true;
    }
    return false;
  }

  private revisionOf(uid: string): number {
    return this.revisions.get(uid) ?? 0;
  }

  private attemptsOf(uid: string): number {
    return this.attempts.get(uid) ?? 0;
  }

  /**
   * A local change of the task. It is a new pending write: an older refusal of the uid (and its
   * Revert) no longer applies, and the edit is sent normally.
   */
  private touch(uid: string) {
    this.dirty.add(uid);
    this.revisions.set(uid, this.revisionOf(uid) + 1);
    if (this.refusals.delete(uid)) {
      this.retryable.delete(uid);
      this.failures.delete(uid);
      this.dismissed.delete(uid);
    }
  }

  /** Marks an error thrown by a PUT/DELETE as a refusal when it is a permanent 4xx. */
  private classifyMutation(err: unknown, revision: number) {
    if (isRefusal(err) && typeof err === 'object' && err) this.refusalErrors.set(err, revision);
  }

  /** The `error` patch: a read failure wins over a write failure. */
  private errorState(): Pick<ControllerSnapshot, 'error'> {
    return { error: this.readError ?? this.writeError?.message };
  }

  /**
   * Queues a one-off message; returns the `notice` patch. Each conflict is its own event; a
   * repeated refusal (`once`) is queued once while it is unseen.
   */
  private noticeState(message?: string, once = false): Pick<ControllerSnapshot, 'notice' | 'noticeId'> {
    if (message !== undefined && !(once && this.notices.some((n) => n.message === message))) {
      this.notices.push({ id: ++this.noticeSeq, message });
    }
    return { notice: this.notices[0]?.message, noticeId: this.notices[0]?.id };
  }

  /** The uid's failure state changed: a generic banner describing its old failure is superseded. */
  private supersede(uid: string) {
    if (this.writeError?.uid === uid) this.writeError = undefined;
  }

  /** A write of this uid is no longer failing (written, given up or released). */
  private forgetFailure(uid: string) {
    this.refusals.delete(uid);
    this.retryable.delete(uid);
    this.dismissed.delete(uid);
    this.failures.delete(uid);
    this.supersede(uid);
  }

  private log(message: string) {
    this.options.log?.(message);
  }

  discardRefusedEdit(edit: NonNullable<ControllerSnapshot['refusedEdit']>) {
    if (edit === this.snapshot.refusedEdit) this.set({ refusedEdit: undefined });
  }

  /**
   * The notice with this id (default: the current one) was seen; the next queued one becomes
   * `notice`. An id that is no longer queued clears nothing.
   */
  clearNotice(id = this.notices[0]?.id) {
    const index = this.notices.findIndex((n) => n.id === id);
    if (index >= 0) this.notices.splice(index, 1);
    this.set(this.noticeState());
  }

  /** Hides `error` until a read fails or a write fails anew. The failed edits stay pending. */
  dismissError() {
    this.readError = undefined;
    this.writeError = undefined;
    for (const uid of this.failures.keys()) this.dismissed.add(uid);
    this.set(this.errorState());
  }

  /**
   * Retry / Refresh: sends every pending write (refused ones too), then reads the list.
   * Rejects when the read fails (like `refresh`).
   */
  async sync(): Promise<boolean> {
    await this.retry();
    return this.refresh();
  }

  /** The write half of `sync`: sends every pending write (refused ones too), without a read. */
  retry(): Promise<void> {
    // Refusals stay shown until the worker actually reaches them.
    for (const uid of this.refusals) this.retryable.add(uid);
    this.dismissed.clear(); // asked for: show the outcome
    this.set({});
    return this.flush();
  }

  /**
   * Gives up a refused write: takes the server's version (a refused create is removed, its
   * subtasks move up to its parent). Rejects, keeping the edit, when the server copy can't be read.
   */
  async revert(uid: string): Promise<void> {
    if (!this.refusals.has(uid) || this.writing === uid) return;
    // Bound to the revision at the tap: a later edit (which also ends the refusal) or another
    // write attempt of the uid voids it, and its response is dropped silently.
    const revision = this.revisionOf(uid);
    const attempt = this.attemptsOf(uid);
    const current = () =>
      this.refusals.has(uid) && this.revisionOf(uid) === revision && this.attemptsOf(uid) === attempt &&
      this.writing !== uid;
    const srv = this.server.get(uid);
    if (srv) {
      let fresh: TodoObject | null;
      try {
        fresh = await runInSession(this.options.session, () => this.store.getTodo(srv.url));
      } catch (err) {
        if (!current()) return;
        this.writeError = { uid, message: errorText(err) };
        this.set(this.errorState());
        this.options.onError?.(err);
        throw err;
      }
      if (!current()) return;
      this.forgetFailure(uid);
      this.takeServer(uid, fresh);
      this.set(this.errorState());
      return;
    }
    this.forgetFailure(uid);
    this.dirty.delete(uid);
    const tasks: Record<string, Task> = { ...this.snapshot.ui.tasks };
    const parentUid = tasks[uid]?.parentUid;
    for (const child of Object.values(tasks)) {
      if (child.parentUid === uid) tasks[child.uid] = { ...child, parentUid };
    }
    delete tasks[uid];
    this.dispatchTasks(tasks);
  }

  /** Applies a task map like a user edit (changed tasks become dirty). */
  private dispatchTasks(tasks: TaskMap) {
    const prev = this.snapshot.ui;
    const next = reducer(prev, { type: 'setTasks', tasks });
    for (const key of new Set([...Object.keys(prev.tasks), ...Object.keys(next.tasks)])) {
      if (prev.tasks[key] !== next.tasks[key] && key in next.tasks) this.touch(key);
    }
    this.set({ ui: next, ...this.errorState() });
    if (this.dirty.size > 0) void this.flush();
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

  private readonly inputs = new Set<() => Readonly<Record<string, string>>>();
  private readonly recovery = new Map<string, RecoveryRecord>();

  /** Gives up one recovery title (Discard). */
  discardRecovery(uid: string) {
    if (this.recovery.delete(uid)) this.set({});
  }

  /**
   * Drops the blank draft locally (P10) when it was never written: the list is leaving, so the
   * screen's own cleanup can't remove it. Its subtasks move up. Returns whether one was dropped.
   */
  discardBlankDraft(): boolean {
    const { draftUid, tasks } = this.snapshot.ui;
    if (!draftUid || !tasks[draftUid] || tasks[draftUid].title.trim() || this.server.has(draftUid)) return false;
    const ui = reducer(this.snapshot.ui, { type: 'stopEditing' });
    for (const uid of Object.keys(ui.tasks)) if (ui.tasks[uid] !== tasks[uid]) this.touch(uid);
    this.dirty.delete(draftUid);
    this.set({ ui });
    return true;
  }

  /**
   * A screen's typed but uncommitted titles (uid -> text), e.g. an inline editor's buffer. Read
   * only by `stageInput`. Returns the unsubscribe function.
   */
  watchInput(source: () => Readonly<Record<string, string>>): () => void {
    this.inputs.add(source);
    return () => {
      this.inputs.delete(source);
    };
  }

  /**
   * The list is leaving (FX6 C1): typed titles become local pending edits so they are counted and
   * discardable with the other unsaved work. Only on a read-only list, so nothing is sent.
   * Blank or unchanged text is ignored. Returns how many tasks changed.
   */
  stageInput(): number {
    if (!this.readOnly) return 0;
    let ui = this.snapshot.ui;
    let staged = 0;
    for (const source of this.inputs) {
      for (const [uid, title] of Object.entries(source())) {
        const task = ui.tasks[uid];
        if (!task || !title.trim() || title === task.title) continue;
        const base = this.server.get(uid);
        if (base) {
          // On the server: a record tied to the version it was typed against (If-Match later).
          const known = this.recovery.get(uid);
          this.recovery.set(uid, { uid, title, base: known?.base ?? base });
        } else {
          // Never created: the typed text is its content (a create, sent when writable).
          ui = reducer(ui, { type: 'rename', uid, title });
          this.touch(uid);
        }
        staged++;
      }
    }
    if (staged) this.set({ ui });
    return staged;
  }

  /** The server's permissions changed (e.g. a share became read-only). Keeps this instance. */
  setReadOnly(readOnly: boolean, { preservePending = false } = {}): void {
    if (readOnly === this.readOnly) return;
    this.readOnly = readOnly;
    if (!readOnly && [...this.recovery.values()].some((r) => !r.kept)) void this.flush(); // send recovery
    if (!readOnly || preservePending) return this.set({ readOnly });
    this.discardPending();
  }

  discardPending() {
    if (!this.readOnly) return;
    this.recovery.clear();

    const tasks: Record<string, Task> = {};
    for (const [uid, entry] of this.server) tasks[uid] = entry.task;
    const pending = this.dirty.size || this.writing || this.snapshot.ui.editingUid;
    this.dirty.clear();
    this.failures.clear();
    this.refusals.clear();
    this.retryable.clear();
    this.dismissed.clear();
    this.writeError = undefined;
    this.acknowledged.clear();
    this.uncertain.clear();
    this.filenames.clear();
    this.discardedWrite = !!this.writing;
    this.set({
      readOnly: true,
      ui: { ...this.snapshot.ui, tasks, editingUid: undefined, draftUid: undefined },
      ...this.errorState(),
      ...(pending ? this.noticeState('This list is now read-only. Pending changes were discarded.', true) : {}),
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
      this.forgetFailure(uid);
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
      this.forgetFailure(entry.task.uid);
      tasks[entry.task.uid] = entry.task;
    }
    this.set({ ui: reducer(this.snapshot.ui, { type: 'setTasks', tasks }) });
  }

  private placeAtEnd(uid: string): { sortOrder: number } | undefined {
    const tasks = this.snapshot.ui.tasks;
    if (!tasks[uid] || this.readOnly) return undefined;
    const placed = reparent(tasks, uid, undefined, Number.MAX_SAFE_INTEGER);
    for (const key in placed) if (placed[key] !== tasks[key]) this.touch(key);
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
    this.readError = undefined;
    this.set({ loading: true, ...this.errorState() });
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
      this.set({ ui, loading: false, loadedOnce: true, ...this.errorState() });
      this.log(`refresh: ${fresh.size} tasks`);
      return complete;
    } catch (err) {
      this.readError = errorText(err);
      this.set({ loading: false, ...this.errorState() });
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
        ...this.noticeState(refused ?? 'This task is no longer in this list. Your change was not saved.', true),
        ...('title' in action ? { refusedEdit: action } : {}),
      });
      return false;
    }

    const next = reducer(prev, action);
    if (next.tasks !== prev.tasks && action.type !== 'load') {
      for (const uid of new Set([...Object.keys(prev.tasks), ...Object.keys(next.tasks)])) {
        if (prev.tasks[uid] !== next.tasks[uid]) this.touch(uid); // a new edit is worth another attempt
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
    // A refused or deferred create holds back its subtasks (they would point at a missing parent).
    const held = (uid: string) => deferred.has(uid) || this.held(uid);
    const ready = [...this.dirty].filter((uid) => !held(uid) && !this.underHeldCreate(uid, held));
    const live = ready.filter((uid) => tasks[uid]);
    if (live.length > 0) {
      return live.sort((a, b) => depthOf(tasks, a) - depthOf(tasks, b))[0];
    }
    return ready[0];
  }

  private async work(): Promise<void> {
    await this.drain();
    if (!this.readOnly && !this.dirty.size) await this.sendRecovery();
  }

  /**
   * Recovery titles, once the list is writable again and its queue is empty: each is a
   * conditional update of the version it was typed against (If-Match: its ETag). 412: the server
   * wins with the usual notice and the text is kept. Gone (404/410, or no longer known): never
   * recreated, the text is kept. Other failures leave it for the next flush.
   */
  private async sendRecovery(): Promise<void> {
    for (const record of [...this.recovery.values()]) {
      if (record.kept || this.readOnly || this.recovery.get(record.uid) !== record) continue;
      const { uid, title, base } = record;
      const keep = (kept: string) => {
        if (this.recovery.get(uid) === record) this.recovery.set(uid, { ...record, kept });
        this.set({});
      };
      if (!this.server.has(uid)) {
        keep(KEPT_DELETED);
        continue;
      }
      const ics = updateTodoIcs(base.ics, base.task, { ...base.task, title }, this.now()).ics;
      try {
        const result = await runInSession(this.options.session, () => this.store.updateTodo(base, ics));
        if (this.recovery.get(uid) === record) this.recovery.delete(uid);
        const fresh = result.etag
          ? { url: base.url, etag: result.etag, ics }
          : await runInSession(this.options.session, () => this.store.getTodo(base.url));
        const entry = fresh && this.entryFrom(fresh);
        if (entry) {
          this.server.set(uid, entry);
          if (!this.dirty.has(uid)) {
            this.set({ ui: reducer(this.snapshot.ui, { type: 'setTasks', tasks: { ...this.snapshot.ui.tasks, [uid]: entry.task } }) });
          }
        }
        this.set({});
      } catch (err) {
        const status = toAppError(err) instanceof HttpError ? (toAppError(err) as HttpError).status : undefined;
        if (err instanceof PreconditionFailedError) {
          let fresh: TodoObject | null = null;
          try {
            fresh = await runInSession(this.options.session, () => this.store.getTodo(base.url));
          } catch (readError) {
            this.options.onError?.(readError);
          }
          if (!this.dirty.has(uid)) this.applyConflict(uid, fresh);
          keep(fresh ? KEPT_CHANGED : KEPT_DELETED);
        } else if (status === 404 || status === 410) {
          if (!this.dirty.has(uid)) this.applyConflict(uid, null);
          keep(KEPT_DELETED);
        } else {
          this.log(`recovery write failed: ${errorCategory(err)}`);
          this.options.onError?.(err);
          return; // offline, sign-in, server error: the next flush tries again
        }
      }
    }
  }

  private async drain(): Promise<void> {
    const deferred = new Set<string>();
    for (let uid = this.nextDirty(deferred); uid !== undefined; uid = this.nextDirty(deferred)) {
      this.dirty.delete(uid);
      this.writing = uid;
      this.discardedWrite = false;
      this.attempts.set(uid, this.attemptsOf(uid) + 1); // voids a pending Revert
      const retrying = this.retryable.delete(uid);
      this.set({});
      try {
        await runInSession(this.options.session, () => this.reconcile(uid));
        if (this.readOnly && this.dirty.has(uid)) {
          if (retrying) this.retryable.add(uid); // never attempted
          return;
        }
        this.uncertain.delete(uid);
        this.filenames.delete(uid);
        if (!this.dirty.has(uid)) this.forgetFailure(uid);
        this.set(this.errorState());
      } catch (err) {
        if (this.discardedWrite) continue;
        this.dirty.add(uid); // retry with the next flush (refresh, next edit)
        this.log(`write failed: ${errorCategory(err)}`);
        this.options.onError?.(err);
        const refused = typeof err === 'object' && err ? this.refusalErrors.get(err) : undefined;
        if (refused !== undefined) {
          // Edited after the payload was built: the newer revision is a new write, sent normally.
          if (this.revisionOf(uid) !== refused) continue;
          // The refused payload is the current revision: hold it (even if an edit marked it dirty
          // while the worker waited for sign-in or a readback).
          const local = this.snapshot.ui.tasks[uid];
          const title = local?.title || this.server.get(uid)?.task.title || 'A task';
          this.failures.set(uid, `Couldn't ${local ? 'save' : 'delete'} "${title}": the server refused it.`);
          this.refusals.add(uid);
          this.supersede(uid);
          this.set(this.errorState());
          continue;
        }
        // Any other failure replaces a refusal of this uid (its outcome changed).
        this.refusals.delete(uid);
        this.retryable.delete(uid);
        const createConflict = err instanceof PreconditionFailedError && !this.server.has(uid);
        const error = createConflict ? 'Could not save this task. Try again.' : errorText(err);
        // A failure the user dismissed stays hidden while it repeats; a new one is shown.
        const hidden = this.dismissed.has(uid) && this.failures.get(uid) === error;
        this.failures.set(uid, error);
        if (!hidden) {
          this.dismissed.delete(uid);
          this.writeError = { uid, message: error };
        }
        this.set(this.errorState());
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
    // The revision this mutation's payload is built from (after every wait above).
    const revision = this.revisionOf(uid);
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
        if (!(err instanceof PreconditionFailedError)) {
          this.classifyMutation(err, revision);
          throw err;
        }
        const fresh = await this.store.getTodo(srv.url);
        if (!this.discardedWrite) this.applyConflict(uid, fresh);
      }
      return;
    }

    // Blank new rows are never created; a server task without SUMMARY can still be edited.
    if (!srv && !local.title.trim()) return;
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
      this.classifyMutation(err, revision);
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
    const title = this.server.get(uid)?.task.title || this.snapshot.ui.tasks[uid]?.title || 'A task';
    const entry = this.takeServer(uid, fresh);
    this.set(
      entry
        ? this.noticeState(`"${title}" was changed on the server. Showing the latest version.`)
        : this.editDuringWrite
          ? { refusedEdit: this.editDuringWrite, ...this.noticeState('This task left the list. Your newer change was not saved.') }
          : this.noticeState(`"${title}" was deleted on the server.`),
    );
    this.log('conflict: took the server version');
  }

  /** Replaces the local task with the server's copy (or removes it when the server has none). */
  private takeServer(uid: string, fresh: TodoObject | null): ServerEntry | null {
    const tasks: Record<string, Task> = { ...this.snapshot.ui.tasks };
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
    this.set({ ui: reducer(this.snapshot.ui, { type: 'setTasks', tasks }) });
    return entry;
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
