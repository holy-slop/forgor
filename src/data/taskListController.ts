import { reducer, type Action, type Task, type TaskMap } from '../model';
import type { TodoObject, TodoStore } from './caldav';
import { errorText } from './errorText';
import type { TitleSource } from './keptTitles';
import { keepMoving, NO_LOCKS, STILL_MOVING } from './movingLocks';
import { runInSession } from './session';
import { READ_ONLY_LIST } from './sync/messages';
import { TaskListConflicts } from './taskListConflicts';
import { TaskListMoves } from './taskListMoves';
import { TaskListReader } from './taskListReader';
import { TaskListState } from './taskListState';
import { TaskListStorage } from './taskListStorage';
import {
  type ControllerOptions, type ControllerSnapshot, type ServerEntry, type TransferLease,
} from './taskListTypes';
import { TaskListWriter } from './taskListWriter';

export type {
  ControllerOptions, ControllerSnapshot, KeptTitle, RefusedWrite, ServerEntry, TransferLease,
} from './taskListTypes';

const MOVING_NOTICE = 'Tasks are being moved. Try again when the move has finished.';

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
 * A 412 (or an object gone from the server) first checks the uncertain candidates (a PUT whose
 * answer was lost). Otherwise the fresh copy is merged three-way (`mergeTask`: the server base,
 * the local copy, the fresh copy): without conflicts the merged task becomes local and is written
 * onto the fresh ICS with its ETag. Overlaps, an edit of a task deleted on the server
 * (`editedDeleted`) and a delete of a task changed on the server (`deletedEdited`) are recorded
 * in the `ConflictCenter` and **hold** the task: it stays pending and editable but is not sent
 * until the conflict is resolved through the registered resolver. A Clear (`deleteTasks(...,
 * 'clear')`) of a task the server reopened, or that got an open subtask, is skipped with a notice.
 * Without a `ConflictCenter` (scripts) an overlap takes the server's value, with a notice.
 *
 * Structural checks (C3). Each successful read while anything is pending or held checks the
 * structure (structure.ts), and so does each resolution against the known server state: a task
 * created or moved here under a parent that is gone is held on an `orphan` conflict (a parent seen
 * leaving the server keeps its last text as a seed, taskSeeds.ts, so Restore Parent creates it
 * again), a delete here of a task that got new children in the cloud is held on `deletedEdited`
 * listing them, and a parent set here that closes a cycle with the cloud's is held on a `fields`
 * conflict on the parent. A held delete holds the deletes of its former subtasks with it. Reads
 * come before writes: after hydrating, and after a write failed (not refused; it is retried later),
 * the list is `stale` and the worker reads it (running the checks) before it sends anything.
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
 * refused with a notice (`snapshot.reserved` lets the UI disable them) and refreshes wait. A move
 * queued offline locks its subtree instead (`lockMoving`, `snapshot.movingTo`, movingLocks.ts):
 * edits, deletes and completion of it are refused, the rest of the list stays editable.
 *
 * Persistence (with `records`). Every change of a task's base, local copy, dirty state or write
 * bookkeeping is written behind to its `task/<list>/<uid>` record (taskRecords.ts), one batch per
 * microtask turn; kept titles go to `kept/<list>/<id>`. `hydrate()` restores them (reads and the
 * worker wait for it). The worker sends a request only after every recorded change is stored,
 * and a PUT's payload is stored as `uncertain` before it is sent, so a crash before its answer is
 * recognised by the next 412 (docs/behaviour-rules.md, "Store before send"). A failed persist is
 * retried with backoff (`WriteBehind`) and writes wait for it. A record that can't be read blocks
 * sending for the list and stays out of view; it is never overwritten.
 *
 * Parts (this class wires them and keeps the public API): taskListState.ts (the shared state and
 * the snapshot), taskListReader.ts (reads), taskListWriter.ts (the write worker),
 * taskListConflicts.ts (merge, structural checks, resolutions), taskListStorage.ts (records),
 * keptTitles.ts (kept titles) and taskListMoves.ts (moves between lists).
 */
export class TaskListController {
  private readonly state: TaskListState;
  private readonly storage: TaskListStorage;
  private readonly moves: TaskListMoves;
  private readonly conflicts: TaskListConflicts;
  private readonly reader: TaskListReader;
  private readonly writer: TaskListWriter;

  constructor(
    private readonly store: TodoStore,
    readonly listUrl: string,
    private readonly options: ControllerOptions = {},
  ) {
    this.state = new TaskListState(listUrl, options, {
      changed: (uid) => this.storage.changed(uid),
      keptMoved: () => this.storage.keptMoved(),
      resolve: (conflict, resolution) => this.conflicts.resolve(conflict, resolution),
    });
    this.storage = new TaskListStorage(this.state, options.records, options.timers, {
      recovered: () => this.writer.recovered(),
      resumeWrites: () => this.writer.resumeWrites(),
    });
    this.moves = new TaskListMoves(this.state, {
      currentRead: () => this.reader.currentRead,
      readAlone: () => this.reader.readAlone(),
      flush: () => this.writer.flush(),
    });
    this.conflicts = new TaskListConflicts(this.state, this.storage, {
      reservation: () => this.moves.reservation,
      dispatchTasks: (tasks) => this.dispatchTasks(tasks),
      deleteTasks: (uids, reason) => this.deleteTasks(uids, reason),
      resumeWrites: () => this.writer.resumeWrites(),
    });
    this.reader = new TaskListReader(this.state, store, this.storage, options, {
      reservation: () => this.moves.reservation,
      checkStructure: (view) => this.conflicts.checkStructure(view),
    });
    this.writer = new TaskListWriter(this.state, store, this.storage, options, {
      readAlone: () => this.reader.readAlone(),
      merge: (uid, base, obj) => this.conflicts.merge(uid, base, obj),
    });
  }

  // -- store protocol (useSyncExternalStore) ---------------------------------------------------

  subscribe = (listener: () => void): (() => void) => this.state.subscribe(listener);

  getSnapshot = (): ControllerSnapshot => this.state.snapshot;

  discardRefusedEdit(edit: NonNullable<ControllerSnapshot['refusedEdit']>) {
    if (edit === this.state.snapshot.refusedEdit) this.state.set({ refusedEdit: undefined });
  }

  /**
   * The notice with this id (default: the current one) was seen; the next queued one becomes
   * `notice`. An id that is no longer queued clears nothing.
   */
  clearNotice(id = this.state.noticeId) {
    this.state.dropNotice(id);
    this.state.set(this.state.noticeState());
  }

  /** Hides `error` until a read fails or a write fails anew. The failed edits stay pending. */
  dismissError() {
    const s = this.state;
    s.readError = undefined;
    s.writeError = undefined;
    s.storageDismissed = true; // `storage` keeps saying why sending waits
    for (const uid of s.failures.keys()) s.dismissed.add(uid);
    s.set(s.errorState());
  }

  /**
   * Retry / Refresh: reads the list, then sends every pending write (refused ones too). Rejects,
   * sending nothing, when the read fails (like `refresh`).
   */
  async sync(): Promise<boolean> {
    // Read first (the run order in docs/architecture.md, "Sync passes"): the structural checks see
    // the cloud before anything is sent.
    const complete = await this.refresh();
    await this.retry();
    return complete;
  }

  /** The write half of `sync`: sends every pending write (refused ones too), without a read. */
  retry(): Promise<void> {
    const s = this.state;
    // Refusals stay shown until the worker actually reaches them.
    for (const uid of s.refusals) s.retryable.add(uid);
    s.dismissed.clear(); // asked for: show the outcome
    s.set({});
    return this.flush();
  }

  /**
   * Gives up a refused write: takes the server's version (a refused create is removed, its
   * subtasks move up to its parent). Rejects, keeping the edit, when the server copy can't be read.
   */
  async revert(uid: string): Promise<void> {
    const s = this.state;
    if (!s.refusals.has(uid) || s.writing === uid) return;
    // Bound to the revision at the tap: a later edit (which also ends the refusal) or another
    // write attempt of the uid voids it, and its response is dropped silently.
    const revision = s.revisionOf(uid);
    const attempt = s.attemptsOf(uid);
    const current = () =>
      s.refusals.has(uid) && s.revisionOf(uid) === revision && s.attemptsOf(uid) === attempt &&
      s.writing !== uid;
    const srv = s.server.get(uid);
    if (srv) {
      let fresh: TodoObject | null;
      try {
        fresh = await runInSession(this.options.session, () => this.store.getTodo(srv.url));
      } catch (err) {
        if (!current()) return;
        s.writeError = { uid, message: errorText(err) };
        s.set(s.errorState());
        this.options.onError?.(err);
        throw err;
      }
      if (!current()) return;
      s.forgetFailure(uid);
      s.takeServer(uid, fresh);
      s.set(s.errorState());
      return;
    }
    s.forgetFailure(uid);
    s.dirty.delete(uid);
    const tasks: Record<string, Task> = { ...s.snapshot.ui.tasks };
    const parentUid = tasks[uid]?.parentUid;
    for (const child of Object.values(tasks)) {
      if (child.parentUid === uid) tasks[child.uid] = { ...child, parentUid };
    }
    delete tasks[uid];
    this.dispatchTasks(tasks);
  }

  /** Applies a task map like a user edit (changed tasks become dirty). */
  private dispatchTasks(tasks: TaskMap) {
    const s = this.state;
    const prev = s.snapshot.ui;
    const next = reducer(prev, { type: 'setTasks', tasks });
    for (const key of new Set([...Object.keys(prev.tasks), ...Object.keys(next.tasks)])) {
      if (prev.tasks[key] !== next.tasks[key] && key in next.tasks) s.touch(key);
    }
    s.set({ ui: next, ...s.errorState() });
    if (s.dirty.size > 0) void this.flush();
  }

  serverEntry(uid: string): ServerEntry | undefined {
    return this.state.server.get(uid);
  }

  /** The tasks may be missing or out of date: the list was never read, or its last read failed. */
  unread(): boolean {
    return this.reader.unread();
  }

  /** The task has a local change that is not on the server yet (e.g. after a failed write). */
  hasPendingWrite(uid: string): boolean {
    return (this.state.writing === uid && !this.state.discardedWrite) || this.isDirty(uid);
  }

  isDirty(uid: string): boolean {
    return this.state.dirty.has(uid);
  }

  /** The task waits on an unresolved conflict: it stays pending and editable but is not sent. */
  isHeld(uid: string): boolean {
    return this.state.holds.has(uid);
  }

  /**
   * Ends the holds whose conflict the `ConflictCenter` doesn't have (e.g. lost in a crash, or no
   * center at all), so their writes go out. Call once after both the center and this list have
   * hydrated. Returns how many were released.
   */
  releaseOrphanHolds(): number {
    const released = this.state.holds.releaseOrphans().length;
    if (released) this.resumeWrites();
    return released;
  }

  /**
   * Deletes exactly these tasks (no cascade: subtasks the caller keeps stay). `reason` `'clear'`
   * (Clear Completed, smart-result delete) lets the write skip a task the server reopened or that
   * got an open subtask meanwhile (#24). False when the list refuses edits (read-only, moving).
   */
  deleteTasks(uids: readonly string[], reason: 'user' | 'clear'): boolean {
    const s = this.state;
    // Tasks a queued move takes away are left out (with a notice); only them: refused.
    const staying = uids.filter((uid) => !this.isMoving(uid));
    const refused = s.readOnly
      ? READ_ONLY_LIST
      : this.moves.reservation
        ? MOVING_NOTICE
        : uids.length > 0 && staying.length === 0
          ? STILL_MOVING
          : undefined;
    if (refused) {
      s.set(s.noticeState(refused, true));
      return false;
    }
    if (staying.length < uids.length) s.set(s.noticeState(STILL_MOVING, true));
    const prev = s.snapshot.ui;
    const tasks: Record<string, Task> = { ...prev.tasks };
    const removed = staying.filter((uid) => tasks[uid]);
    if (!removed.length) return true;
    for (const uid of removed) delete tasks[uid];
    const next = reducer(prev, { type: 'setTasks', tasks });
    for (const uid of removed) {
      s.touch(uid);
      s.deletedReasons.set(uid, reason);
    }
    const editingUid = next.editingUid && tasks[next.editingUid] ? next.editingUid : undefined;
    s.set({ ui: { ...next, editingUid } });
    void this.flush();
    return true;
  }

  // -- kept titles -----------------------------------------------------------------------------

  /** Gives up one kept title (Discard), or every one when no id is given. */
  discardKept(id?: number) {
    if (this.state.kept.discard(id)) this.state.set({});
  }

  /**
   * Drops the blank draft locally (P10) when it was never written: the list is leaving, so the
   * screen's own cleanup can't remove it. Its subtasks move up. Returns whether one was dropped.
   */
  discardBlankDraft(): boolean {
    const s = this.state;
    const { draftUid, tasks } = s.snapshot.ui;
    if (!draftUid || !tasks[draftUid] || tasks[draftUid].title.trim() || s.server.has(draftUid)) return false;
    const ui = reducer(s.snapshot.ui, { type: 'stopEditing' });
    for (const uid of Object.keys(ui.tasks)) if (ui.tasks[uid] !== tasks[uid]) s.touch(uid);
    s.dirty.delete(draftUid);
    s.set({ ui });
    return true;
  }

  /**
   * A screen's typed but uncommitted titles (uid -> text), e.g. an inline editor's buffer. Read
   * only by `stageInput`, which then calls `retire`: the editor session is over for good and must
   * never commit that text (it is kept for Copy/Discard). Returns the unsubscribe function.
   */
  watchInput(source: TitleSource, retire: () => void = () => {}): () => void {
    return this.state.kept.watch(source, retire);
  }

  /**
   * The list is leaving (FX6 C1): each typed, uncommitted title becomes a kept title, counted and
   * discardable with the other unsaved work but never sent (Copy or Discard). Only on a read-only
   * list. Blank or unchanged text, and text already kept for the task, add nothing; earlier kept
   * titles are never replaced. Every editor session is then retired (round 5): its source is
   * told and dropped, and editing ends without a commit (a blank never-written draft goes, P10).
   * Returns how many were added.
   */
  stageInput(): number {
    const s = this.state;
    if (!s.readOnly) return 0;
    const added = s.kept.stage((uid) => s.snapshot.ui.tasks[uid], s.now().toISOString());
    this.discardBlankDraft();
    s.set({ ui: { ...s.snapshot.ui, editingUid: undefined, draftUid: undefined } });
    return added;
  }

  // -- access and lifecycle --------------------------------------------------------------------

  /** The server's permissions changed (e.g. a share became read-only). Keeps this instance. */
  setReadOnly(readOnly: boolean, { preservePending = false } = {}): void {
    if (readOnly === this.state.readOnly) return;
    this.state.readOnly = readOnly;
    if (!readOnly || preservePending) return this.state.set({ readOnly });
    this.discardPending();
  }

  /** Gives up every unsent change of a read-only list (`quiet`: without the notice). */
  discardPending({ quiet = false } = {}) {
    const s = this.state;
    if (!s.readOnly) return;
    s.kept.clear();
    if (s.writing) this.storage.changed(s.writing); // its write no longer counts as pending

    const tasks: Record<string, Task> = {};
    for (const [uid, entry] of s.server) tasks[uid] = entry.task;
    const pending = s.dirty.size || s.writing || s.snapshot.ui.editingUid;
    s.dirty.clear();
    s.forgetWork(); // held edits are discarded with the rest: their conflicts go too
    s.discardedWrite = !!s.writing;
    s.set({
      readOnly: true,
      ui: { ...s.snapshot.ui, tasks, editingUid: undefined, draftUid: undefined },
      ...s.errorState(),
      ...(pending && !quiet ? s.noticeState('This list is now read-only. Pending changes were discarded.', true) : {}),
    });
  }

  /**
   * The list is made again after the cloud deleted it (Recreate List, #28): the server copies are
   * gone, so every local task becomes a create (sent once the list exists) and unsent deletes end.
   */
  recreateTasks() {
    const s = this.state;
    const tasks = s.snapshot.ui.tasks;
    for (const uid of [...s.dirty]) if (!tasks[uid]) s.dirty.delete(uid);
    s.server.clear();
    s.forgetWork();
    for (const uid of Object.keys(tasks)) if (tasks[uid].title.trim()) s.touch(uid);
    s.set(s.errorState());
  }

  /** Records that couldn't be read (tasks and kept titles): counted as pending, never sent. */
  unreadableRecords(): number {
    return this.storage.unreadableRecords();
  }

  /**
   * Gives up the records that couldn't be read (Discard): they are deleted from the device store
   * and sending resumes. Rejects, keeping them, when the store fails.
   */
  discardUnreadable(): Promise<void> {
    return this.storage.discardUnreadable();
  }

  /**
   * The list is gone for good (deleted, discarded or moved to another URL): edits are refused and
   * nothing more is read, sent or stored. Resolves once the records changed so far were written
   * (or one write attempt failed), so the caller can then remove or move them.
   */
  async retire(): Promise<void> {
    const s = this.state;
    s.readOnly = true;
    s.retired = true;
    s.set({ readOnly: true });
    const storage = this.storage;
    if (!storage.idle) await storage.drain(); // nothing waiting: stops in this same tick
    storage.stop();
    this.discardPending({ quiet: true }); // in memory only: an open screen shows nothing unsent
  }

  /**
   * The account is gone (signed out or closed): nothing more is read, sent or stored (the retry of a
   * failed persist stops), so a cleared store stays cleared. Unlike `retire`, the records and the
   * view are left as they are.
   */
  dispose(): void {
    this.state.retired = true;
    this.storage.stop();
  }

  /** The list was read before (its records are all it had): it shows as loaded, even when empty. */
  markLoaded(): void {
    if (!this.state.snapshot.loadedOnce) this.state.set({ loadedOnce: true });
  }

  // -- persistence -----------------------------------------------------------------------------

  /**
   * Restores the persisted records once (later calls share the first run; reads and the worker
   * call it first). Tasks already known in memory are kept as they are. Sets `loadedOnce` when any
   * record was restored. Never rejects: unreadable records block sending and set `error`.
   */
  hydrate(): Promise<void> {
    return this.storage.hydrate();
  }

  /** Resolves when every change recorded so far is stored (waits through failed, retried persists). */
  persisted(): Promise<void> {
    return this.storage.persisted();
  }

  // -- moving between lists (the account store drives these) ------------------------------------

  /** A queued move locks these tasks (and whatever comes to be under them) until `unlockMoving`. */
  lockMoving(uids: readonly string[], target: string): void {
    this.moves.lockMoving(uids, target);
  }

  unlockMoving(uids: readonly string[]): void {
    this.moves.unlockMoving(uids);
  }

  /** The list a queued move takes the task to (it or an ancestor is locked), if any. */
  movingTarget(uid: string): string | undefined {
    return this.moves.movingTarget(uid);
  }

  isMoving(uid: string): boolean {
    return this.movingTarget(uid) !== undefined;
  }

  /**
   * Reserves the list for a move: edits are refused from now on, then the running read finishes
   * and the worker is drained (a write that fails stays dirty; check `isDirty`).
   */
  reserve(): Promise<TransferLease> {
    return this.moves.reserve();
  }

  // -- loading ---------------------------------------------------------------------------------

  /**
   * Fetches the whole list. Local tasks with unsynced changes are kept. Reads run one after another
   * in call order and wait for moves. Returns false if protected writes prevented a full merge.
   */
  refresh(): Promise<boolean> {
    return this.reader.refresh();
  }

  // -- actions ---------------------------------------------------------------------------------

  /** A one-off message for this list's screen (e.g. an edit refused elsewhere on its behalf). */
  note(message: string): void {
    this.state.set(this.state.noticeState(message, true));
  }

  /** False means the caller should retain the edit. */
  dispatch = (action: Action): boolean => this.applyAction(action, false);

  /**
   * Like `dispatch`, but the edit also reaches tasks a queued move takes away: for account-wide
   * edits (a tag renamed everywhere). It is sent before the move, like any pending edit (#21).
   */
  dispatchWithMoving(action: Action): boolean {
    return this.applyAction(action, true);
  }

  private applyAction(action: Action, withMoving: boolean): boolean {
    const s = this.state;
    const prev = s.snapshot.ui;
    const refused = s.readOnly ? READ_ONLY_LIST : this.moves.reservation ? MOVING_NOTICE : undefined;

    const missing = 'uid' in action && action.type !== 'toggleCollapsed' && !prev.tasks[action.uid];
    const mutation = !['toggleCollapsed', 'setShowCompleted', 'stopEditing', 'load'].includes(action.type);
    if (missing || (refused && mutation)) {
      s.set({
        ...s.noticeState(refused ?? 'This task is no longer in this list. Your change was not saved.', true),
        ...('title' in action ? { refusedEdit: action } : {}),
      });
      return false;
    }

    let next = reducer(prev, action);
    const locks = s.snapshot.movingTo;
    if (locks !== NO_LOCKS && !withMoving && next.tasks !== prev.tasks && action.type !== 'load') {
      // Tasks a queued move takes away stay as they are (movingLocks.ts).
      const tasks = keepMoving(prev.tasks, next.tasks, locks, 'uid' in action ? action.uid : undefined);
      if (!tasks) {
        s.set({ ...s.noticeState(STILL_MOVING, true), ...('title' in action ? { refusedEdit: action } : {}) });
        return false;
      }
      if (tasks !== next.tasks) next = { ...next, tasks };
    }
    const changed =
      next.tasks !== prev.tasks && action.type !== 'load'
        ? [...new Set([...Object.keys(prev.tasks), ...Object.keys(next.tasks)])].filter((uid) => prev.tasks[uid] !== next.tasks[uid])
        : [];
    for (const uid of changed) s.touch(uid); // a new edit is worth another attempt
    if ('title' in action && action.uid === s.writing) s.editDuringWrite = action;
    const reapplied = 'title' in action && s.snapshot.refusedEdit?.uid === action.uid;
    s.set({ ui: next, ...(reapplied ? { refusedEdit: undefined } : {}) });
    if (s.dirty.size > 0) void this.flush();
    if (changed.length) this.options.onEdit?.();
    return true;
  }

  // -- writing ---------------------------------------------------------------------------------

  /**
   * Pending work waits after a failure another try may get past (offline, a 5xx or 429, a timeout,
   * a conflict that couldn't be stored): the sync scheduler's backoff flushes it again. Refused or
   * held work (it waits for the user) and a paused sign-in are not stalled.
   */
  stalled(): boolean {
    return this.writer.stalled();
  }

  /** A running worker already owns its retry. Only restart idle work left by other errors. */
  resumeWrites() {
    this.writer.resumeWrites();
  }

  /** Resolves when every dirty task has been written (or failed). */
  flush(): Promise<void> {
    return this.writer.flush();
  }
}
