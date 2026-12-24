import { runInSession, type WriteSession } from './session';
import {
  defaultNewUid,
  descendantsOf,
  effectiveParent,
  initialState,
  parseTodo,
  reducer,
  reparent,
  sameFields,
  createTodoIcs,
  updateTodoIcs,
  type Action,
  type State,
  type Task,
  type TaskMap,
} from '../model';
import { PreconditionFailedError, withSlash, type TodoObject, type TodoStore } from './caldav';
import { AuthError, ConflictError, HttpError, toAppError } from './errors';
import { CorruptRecordError } from './sync/store';
import type { Conflict, ConflictCenter, Resolution } from './sync/conflicts';
import { structuralConflicts } from './structure';
import {
  MERGE_ROUNDS, TaskHolds, cycleDraft, newChildrenDraft, orphanDraft, planMerge, planResolution, skippedNotice,
  type ConflictDraft, type MergePlan,
} from './taskConflicts';
import { errorCategory, errorText } from './errorText';
import type { SyncStore } from './sync/store';
import { WriteBehind, type Timers, type WriteBatch } from './sync/writeBehind';
import {
  fromRecords, keptFromRecords, keptKey, keptPrefix, keptSeqKey, taskKey, taskPrefix, toRecord,
  type TaskRecord,
} from './taskRecords';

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
 * structure (structure.ts): a task created or moved here under a parent the cloud deleted is held
 * on an `orphan` conflict (the parent's last server text is kept as a `seed`, so Restore Parent
 * creates it again with the properties Forgor doesn't edit), a delete here of a task that got new
 * children in the cloud is held on `deletedEdited` listing them, and a parent set here that closes
 * a cycle with the cloud's is held on a `fields` conflict on the parent.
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
 *
 * Persistence (with `records`). Every change of a task's base, local copy, dirty state or write
 * bookkeeping is written behind to its `task/<list>/<uid>` record (taskRecords.ts), one batch per
 * microtask turn; kept titles go to `kept/<list>/<id>`. `hydrate()` restores them (reads and the
 * worker wait for it). The worker sends a request only after every recorded change is stored,
 * and a PUT's payload is stored as `uncertain` before it is sent, so a crash before its answer is
 * recognised by the next 412 (spec "Write ordering"). A failed persist is retried with backoff
 * (`WriteBehind`) and writes wait for it. A record that can't be read blocks sending for the list
 * and stays out of view; it is never overwritten.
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
   * Titles typed but not committed when the list left the account (FX6 C1, round 4 ruling). Each
   * is its own record, never task state, and is never sent, not even when the list returns: the
   * user copies or discards it. Several for one task accumulate. Counted in `pending`/`waiting`.
   */
  kept: readonly KeptTitle[];
  /** Part of `pending` that is not sent until the user acts (refused writes and what waits on them). */
  waiting: number;
  readOnly: boolean;
  /** A move between lists holds this list: edits are refused until it ends. */
  reserved: boolean;
  loadedOnce: boolean;
}

/** Text kept for Copy and Discard: the task it was typed for, its list, the text and when. */
export interface KeptTitle {
  id: number;
  uid: string;
  listUrl: string;
  title: string;
  /** ISO time it was kept. */
  at: string;
}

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
  /** Persists the list's task records and kept titles (see `hydrate`). Absent: memory only. */
  records?: SyncStore;
  /** Timers for retrying failed persists (tests). */
  timers?: Timers;
  /** Records merge conflicts and routes their resolutions here. Absent: overlaps take the server's value. */
  conflicts?: ConflictCenter;
  /** The list's display name, for the conflict's "where". */
  listName?: () => string;
}

const READ_ONLY_NOTICE = 'This list is read-only.';
const UNREADABLE_RECORDS = "Saved changes for this list couldn't be read.";
const PERSIST_FAILED = "Changes couldn't be saved on this device.";

/** A write waits because its records couldn't be stored; it is sent once the device store recovers. */
class NotStoredError extends Error {
  constructor() {
    super('Records not stored');
    this.name = 'NotStoredError';
  }
}
/** A merge conflict couldn't be stored: nothing is held, and the write waits with an error. */
class ConflictNotStoredError extends NotStoredError {}
const MOVING_NOTICE = 'Tasks are being moved. Try again when the move has finished.';

/** Offline, sign-in, server errors and throttling are retried later; other 4xx (but 412) are refusals. */
function isRefusal(err: unknown): boolean {
  const e = toAppError(err);
  if (!(e instanceof HttpError) || e instanceof AuthError || e instanceof ConflictError) return false;
  return e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
}

/** Calls `onChange(key)` after each change of the map (a `set` that `same` calls equal is none). */
function watchMap<V>(map: Map<string, V>, onChange: (key: string) => void, same?: (a: V, b: V) => boolean) {
  const { set, delete: remove, clear } = map;
  map.set = (key, value) => {
    const had = map.has(key);
    const old = map.get(key);
    set.call(map, key, value);
    if (!had || !same?.(old as V, value)) onChange(key);
    return map;
  };
  map.delete = (key) => {
    const had = remove.call(map, key);
    if (had) onChange(key);
    return had;
  };
  map.clear = () => {
    const keys = [...map.keys()];
    clear.call(map);
    keys.forEach(onChange);
  };
  return map;
}

/** Calls `onChange(key)` after each `add` (also of a present key: the task changed) and removal. */
function watchSet(items: Set<string>, onChange: (key: string) => void) {
  const { add, delete: remove, clear } = items;
  items.add = (key) => {
    add.call(items, key);
    onChange(key);
    return items;
  };
  items.delete = (key) => {
    const had = remove.call(items, key);
    if (had) onChange(key);
    return had;
  };
  items.clear = () => {
    const keys = [...items];
    clear.call(items);
    keys.forEach(onChange);
  };
  return items;
}

const sameEntry = (a: ServerEntry, b: ServerEntry) => a.url === b.url && a.etag === b.etag && a.ics === b.ics;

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
  private readonly server = watchMap(new Map<string, ServerEntry>(), (uid) => this.changed(uid), sameEntry);
  private readonly dirty = watchSet(new Set<string>(), (uid) => this.changed(uid));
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
  /** The last read failed. Unlike `readError`, dismissing the banner does not clear it. */
  private lastReadFailed = false;
  /** The generic write banner and the uid whose failure it describes. */
  private writeError: { uid: string; message: string } | undefined;
  private readonly acknowledged = watchMap(new Map<string, Pick<ServerEntry, 'url' | 'task'>>(), (uid) => this.changed(uid));
  private readonly uncertain = watchMap(new Map<string, Task[]>(), (uid) => this.changed(uid));
  private readonly filenames = watchMap(new Map<string, string>(), (uid) => this.changed(uid));
  /** The payload of the PUT being sent, recorded as uncertain until its answer arrives. */
  private readonly inFlight = new Map<string, Task>();
  /** Tasks held by an unresolved conflict (restored from records; the merge sets them). Not sent. */
  private readonly holds: TaskHolds;
  /**
   * Tasks whose record waits until their conflict is stored (uid -> conflicts waited for, and
   * whether it changed meanwhile), so the hold is never stored before its conflict.
   */
  private readonly deferredRecords = new Map<string, { count: number; marked: boolean }>();
  /** The text a create starts from: a parent the cloud deleted under an orphan (#17), see `TaskRecord.seed`. */
  private readonly seeds = new Map<string, string>();
  /** Why a restored unsent delete was made (kept as stored; default `user`). */
  private readonly deletedReasons = new Map<string, 'user' | 'clear'>();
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
  /** A read succeeded (a hydrated cache alone may be out of date). */
  private readOnce = false;

  // Persistence (see the class comment).
  private hydration: Promise<void> | null = null;
  /** Hydrating: the restored state is not written back. */
  private restoring = false;
  /** The records couldn't be scanned: nothing is written, so nothing unread is overwritten. */
  private persistOff = false;
  /** Sending is blocked: some records couldn't be read (spec: a corrupt record blocks its owner). */
  private blocked = false;
  /** Uids (and kept ids) whose records couldn't be read: never written, never shown. */
  private readonly unreadable = new Set<string>();
  private unreadableKept = 0;
  private storageError: string | undefined;
  /** The last persist failed (it is retried). */
  private persistError: string | undefined;
  /** The device store recovered while the worker ran: resume the writes once it has finished. */
  private resumeAfterWork = false;
  /** The write-behind queue of the records (tokens: task keys, and the kept counter key for kept titles). */
  private readonly queue: WriteBehind | undefined;
  private storedKept = new Set<number>();
  private storedKeptSeq = 0;
  /** The stored kept counter couldn't be read: it is never written (ids continue above `now`). */
  private keptSeqUnreadable = false;

  constructor(
    private readonly store: TodoStore,
    readonly listUrl: string,
    private readonly options: ControllerOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.readOnly = options.readOnly ?? false;
    if (options.records) {
      this.queue = new WriteBehind(options.records, {
        build: (tokens) => this.buildBatch(tokens),
        timers: options.timers,
        onFailure: (err) => {
          if (err !== undefined) this.log(`persist failed: ${errorCategory(err)}`);
          const message = err === undefined ? undefined : PERSIST_FAILED;
          if (message !== this.persistError) {
            this.persistError = message;
            this.set(this.errorState());
          }
          // Recovered: the writes that waited for their records go out now. A worker that is
          // still running (e.g. stopping on that failure) is resumed when it has finished.
          if (err === undefined) {
            if (this.working) this.resumeAfterWork = true;
            else this.resumeWrites();
          }
        },
      });
    }
    this.holds = new TaskHolds(listUrl, {
      center: options.conflicts,
      listName: options.listName,
      local: (uid) => this.snapshot.ui.tasks[uid],
      changed: (uid) => this.changed(uid),
      log: (message) => this.log(message),
      resolve: (conflict, resolution) => this.resolve(conflict, resolution),
    });
    this.snapshot = {
      ui: initialState({}),
      loading: false,
      pending: 0,
      readOnly: this.readOnly,
      reserved: false,
      loadedOnce: false,
      refused: [],
      kept: [],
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
    // Kept titles are unsaved work of their own that only the user ends (Copy, Discard).
    // Unreadable records may hold unsent changes: counted, never sent.
    const kept = this.kept.length + this.unreadable.size + this.unreadableKept;
    // Nothing is sent while the list is read-only or blocked: all of it waits on the user (Discard).
    const stopped = this.readOnly || this.blocked;
    const waiting = kept + (stopped ? this.dirty.size : [...this.dirty].filter((uid) => this.waitsForUser(uid)).length);
    this.snapshot = {
      ...this.snapshot, ...patch, refused, kept: this.kept, waiting,
      pending: this.dirty.size + kept + Number(writing),
    };
    if (this.holds.hasEdits) this.holds.flushEdits();
    for (const l of this.listeners) l();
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
    return (this.refusals.has(uid) && !this.retryable.has(uid)) || this.holds.has(uid);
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
    this.deletedReasons.delete(uid); // a delete through the reducer is the user's (`deleteTasks` sets it after)
    this.holds.noteEdit(uid);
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
    return { error: this.readError ?? this.writeError?.message ?? this.storageError ?? this.persistError };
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
    this.storageError = undefined; // sending stays blocked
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

  /** The tasks may be missing or out of date: the list was never read, or its last read failed. */
  unread(): boolean {
    return !this.readOnce || this.lastReadFailed;
  }

  /** The task has a local change that is not on the server yet (e.g. after a failed write). */
  hasPendingWrite(uid: string): boolean {
    return (this.writing === uid && !this.discardedWrite) || this.isDirty(uid);
  }

  isDirty(uid: string): boolean {
    return this.dirty.has(uid);
  }

  /** The task waits on an unresolved conflict: it stays pending and editable but is not sent. */
  isHeld(uid: string): boolean {
    return this.holds.has(uid);
  }

  /**
   * Ends the holds whose conflict the `ConflictCenter` doesn't have (e.g. lost in a crash, or no
   * center at all), so their writes go out. Call once after both the center and this list have
   * hydrated. Returns how many were released.
   */
  releaseOrphanHolds(): number {
    const released = this.holds.releaseOrphans().length;
    if (released) this.resumeWrites();
    return released;
  }

  /**
   * Deletes exactly these tasks (no cascade: subtasks the caller keeps stay). `reason` `'clear'`
   * (Clear Completed, smart-result delete) lets the write skip a task the server reopened or that
   * got an open subtask meanwhile (#24). False when the list refuses edits (read-only, moving).
   */
  deleteTasks(uids: readonly string[], reason: 'user' | 'clear'): boolean {
    const refused = this.readOnly ? READ_ONLY_NOTICE : this.reservation ? MOVING_NOTICE : undefined;
    if (refused) {
      this.set(this.noticeState(refused, true));
      return false;
    }
    const prev = this.snapshot.ui;
    const tasks: Record<string, Task> = { ...prev.tasks };
    const removed = uids.filter((uid) => tasks[uid]);
    if (!removed.length) return true;
    for (const uid of removed) delete tasks[uid];
    const next = reducer(prev, { type: 'setTasks', tasks });
    for (const uid of removed) {
      this.touch(uid);
      this.deletedReasons.set(uid, reason);
    }
    const editingUid = next.editingUid && tasks[next.editingUid] ? next.editingUid : undefined;
    this.set({ ui: { ...next, editingUid } });
    void this.flush();
    return true;
  }

  private readonly inputs = new Map<() => Readonly<Record<string, string>>, () => void>();
  /** Replaced (never mutated) on change, so it can be the snapshot's `kept` as it is. */
  private kept: readonly KeptTitle[] = [];
  private keptSeq = 0;

  /** Gives up one kept title (Discard), or every one when no id is given. */
  discardKept(id?: number) {
    const next = id === undefined ? [] : this.kept.filter((k) => k.id !== id);
    if (next.length === this.kept.length) return;
    this.kept = next;
    this.keptMoved();
    this.set({});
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
   * only by `stageInput`, which then calls `retire`: the editor session is over for good and must
   * never commit that text (it is kept for Copy/Discard). Returns the unsubscribe function.
   */
  watchInput(source: () => Readonly<Record<string, string>>, retire: () => void = () => {}): () => void {
    this.inputs.set(source, retire);
    return () => {
      this.inputs.delete(source);
    };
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
    if (!this.readOnly) return 0;
    const added: KeptTitle[] = [];
    const at = this.now().toISOString();
    for (const [source, retire] of [...this.inputs]) {
      for (const [uid, title] of Object.entries(source())) {
        const task = this.snapshot.ui.tasks[uid];
        if (!task || !title.trim() || title === task.title) continue;
        if ([...this.kept, ...added].some((k) => k.uid === uid && k.title === title)) continue;
        added.push({ id: ++this.keptSeq, uid, listUrl: this.listUrl, title, at });
      }
      this.inputs.delete(source);
      retire();
    }
    if (added.length) {
      this.kept = [...this.kept, ...added];
      this.keptMoved();
    }
    this.discardBlankDraft();
    this.set({ ui: { ...this.snapshot.ui, editingUid: undefined, draftUid: undefined } });
    return added.length;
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
    if (this.kept.length) this.keptMoved();
    this.kept = [];
    if (this.writing) this.changed(this.writing); // its write no longer counts as pending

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
    this.deletedReasons.clear();
    this.holds.dropAll(); // held edits are discarded with the rest: their conflicts go too
    const seeds = [...this.seeds.keys()];
    this.seeds.clear();
    seeds.forEach((uid) => this.changed(uid));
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

  // -- persistence -----------------------------------------------------------------------------

  private get records(): SyncStore | undefined {
    return this.options.records;
  }

  /**
   * Restores the persisted records once (later calls share the first run; reads and the worker
   * call it first). Tasks already known in memory are kept as they are. Sets `loadedOnce` when any
   * record was restored. Never rejects: unreadable records block sending and set `error`.
   */
  hydrate(): Promise<void> {
    if (!this.records) return Promise.resolve();
    this.hydration ??= this.restore(this.records);
    return this.hydration;
  }

  /** Resolves when every change recorded so far is stored (waits through failed, retried persists). */
  persisted(): Promise<void> {
    return Promise.all([this.queue?.persisted(), this.holds.settled()]).then(() => {});
  }

  /**
   * Waits until every recorded change is stored, one write attempt at a time. Throws
   * `NotStoredError` when an attempt fails: the worker stops (the write stays dirty) instead of
   * waiting for the retry, and the queue's recovery resumes it. Callers decide synchronously after it.
   */
  private async stored(): Promise<void> {
    const queue = this.queue;
    if (!queue) return;
    while (!queue.idle) if (!(await queue.settle())) throw new NotStoredError();
  }

  /** Something couldn't be read: send nothing, and (`stopWrites`) overwrite nothing. */
  private blockUnreadable(stopWrites: boolean) {
    if (stopWrites) this.persistOff = true;
    this.blocked = true;
    this.storageError = UNREADABLE_RECORDS;
  }

  private async restore(records: SyncStore): Promise<void> {
    const taskRows: { key: string; value: unknown }[] = [];
    const keptRows: { key: string; value: unknown }[] = [];
    const corruptTasks: string[] = [];
    const corruptKept: string[] = [];
    let storedSeq: unknown;
    try {
      const tasks = taskPrefix(this.listUrl);
      const kept = keptPrefix(this.listUrl);
      taskRows.push(...await records.scan<unknown>(tasks, { onCorrupt: (key) => corruptTasks.push(key.slice(tasks.length)) }));
      keptRows.push(...await records.scan<unknown>(kept, { onCorrupt: (key) => corruptKept.push(key.slice(kept.length)) }));
      try {
        storedSeq = (await records.get<unknown>(keptSeqKey(this.listUrl))) ?? 0;
      } catch (err) {
        if (!(err instanceof CorruptRecordError)) throw err;
        storedSeq = undefined;
      }
    } catch (err) {
      this.blockUnreadable(true);
      this.log(`hydrate failed: ${errorCategory(err)}`);
      this.set(this.errorState());
      return;
    }
    this.restoring = true;
    try {
      this.apply(taskRows, keptRows, corruptTasks, corruptKept, storedSeq);
    } catch (err) {
      // A record passed the checks but can't be used: treat the list like an unreadable store.
      this.blockUnreadable(true);
      this.log(`hydrate failed: ${errorCategory(err)}`);
      this.set(this.errorState());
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
    const { tasks, corrupt } = fromRecords(this.listUrl, taskRows);
    const kept = keptFromRecords(this.listUrl, keptRows);
    for (const uid of [...corruptTasks, ...corrupt]) this.unreadable.add(uid);
    const seqValid = typeof storedSeq === 'number' && Number.isInteger(storedSeq) && storedSeq >= 0;
    this.keptSeqUnreadable = !seqValid;
    // An unreadable counter is recoverable (ids continue above it, see below): it blocks nothing.
    this.unreadableKept = corruptKept.length + kept.corrupt.length;
    if (!seqValid) this.log('hydrate: kept-title counter unreadable');

    const map: Record<string, Task> = { ...this.snapshot.ui.tasks };
    let restored = 0;
    for (const r of tasks) {
      const { uid } = r;
      if (this.server.has(uid) || map[uid] || this.dirty.has(uid) || this.writing === uid) continue;
      restored++;
      if (r.base) this.server.set(uid, r.base);
      if (r.dirty) this.dirty.add(uid);
      if (r.rev) this.revisions.set(uid, r.rev);
      if (r.uncertain) this.uncertain.set(uid, r.uncertain);
      if (r.acknowledged) this.acknowledged.set(uid, r.acknowledged);
      if (r.filename !== undefined) this.filenames.set(uid, r.filename);
      if (r.held) this.holds.restore(uid);
      if (r.seed !== undefined) this.seeds.set(uid, r.seed);
      if (r.deleted) this.deletedReasons.set(uid, r.deleted.reason);
      const task = r.dirty ? r.local : r.base?.task;
      if (task) map[uid] = task;
    }

    const ids = new Set(this.kept.map((k) => k.id));
    const restoredKept = kept.titles.filter((k) => !ids.has(k.id));
    this.storedKept = new Set(kept.titles.map((k) => k.id));
    this.storedKeptSeq = seqValid ? storedSeq : 0;
    const unreadableIds = [...corruptKept, ...kept.corrupt].map(Number).filter(Number.isFinite);
    // An unreadable counter may be above every stored id: continue above any counter value.
    const floor = seqValid ? storedSeq : this.now().getTime();
    this.keptSeq = Math.max(this.keptSeq, floor, ...this.storedKept, ...unreadableIds);
    if (restoredKept.length) this.kept = [...restoredKept, ...this.kept];

    if (this.unreadable.size || this.unreadableKept) {
      this.blockUnreadable(false);
      this.log(`hydrate: ${this.unreadable.size + this.unreadableKept} unreadable records`);
    }
    const any = restored > 0 || restoredKept.length > 0;
    const { ui: state } = this.snapshot;
    const ui = !any
      ? state
      : this.snapshot.loadedOnce || state.editingUid || state.draftUid
        ? reducer(state, { type: 'setTasks', tasks: map })
        : reducer(state, { type: 'load', tasks: map });
    this.set({ ui, ...(any ? { loadedOnce: true } : {}), ...this.errorState() });
    this.log(`hydrate: ${restored} tasks`);
  }

  /** The task's persisted state changed: its record is written with the next batch. */
  private changed(uid: string) {
    if (this.restoring || this.persistOff) return;
    const deferred = this.deferredRecords.get(uid);
    if (deferred) {
      deferred.marked = true;
      return;
    }
    this.queue?.mark(taskKey(this.listUrl, uid));
  }

  /** The kept titles changed (token: the counter's key). */
  private keptMoved() {
    if (this.restoring || this.persistOff) return;
    this.queue?.mark(keptSeqKey(this.listUrl));
  }

  /** The records for the marked tokens, from the current state. */
  private buildBatch(tokens: readonly string[]): WriteBatch {
    const puts: { key: string; value: unknown }[] = [];
    const deletes: string[] = [];
    const prefix = taskPrefix(this.listUrl);
    const keptToken = keptSeqKey(this.listUrl);
    let keptChanged = false;
    for (const token of tokens) {
      if (token === keptToken) {
        keptChanged = true;
        continue;
      }
      const uid = token.slice(prefix.length);
      if (this.unreadable.has(uid)) continue; // left as it is
      const record = this.recordOf(uid);
      if (record) puts.push({ key: token, value: record });
      else deletes.push(token);
    }
    if (!keptChanged) return { puts, deletes };
    const keptIds = new Set(this.kept.map((k) => k.id));
    const seq = this.keptSeq;
    for (const k of this.kept) if (!this.storedKept.has(k.id)) puts.push({ key: keptKey(this.listUrl, k.id), value: k });
    for (const id of this.storedKept) if (!keptIds.has(id)) deletes.push(keptKey(this.listUrl, id));
    if (!this.keptSeqUnreadable && seq > this.storedKeptSeq) puts.push({ key: keptToken, value: seq });
    return {
      puts,
      deletes,
      written: () => {
        this.storedKept = keptIds;
        this.storedKeptSeq = Math.max(this.storedKeptSeq, seq);
      },
    };
  }

  private recordOf(uid: string): TaskRecord | undefined {
    const inFlight = this.inFlight.get(uid);
    const local = this.snapshot.ui.tasks[uid];
    const dirty = this.dirty.has(uid) || (this.writing === uid && !this.discardedWrite);
    if (!dirty || local) this.deletedReasons.delete(uid); // no longer an unsent delete
    return toRecord({
      base: this.server.get(uid),
      local,
      dirty,
      rev: this.revisionOf(uid),
      uncertain: [...(this.uncertain.get(uid) ?? []), ...(inFlight ? [inFlight] : [])],
      acknowledged: this.acknowledged.get(uid),
      filename: this.filenames.get(uid),
      held: this.holds.has(uid) ? 'conflict' : undefined,
      seed: this.seeds.get(uid),
      deletedReason: this.deletedReasons.get(uid),
    });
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
    this.pruneSeeds();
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
    if (this.records) await this.hydrate();
    this.readError = undefined;
    this.set({ loading: true, ...this.errorState() });
    const sentAt = this.writeSeq;
    try {
      const objects = await runInSession(this.options.session, () => this.store.listTodos(this.listUrl));
      const fresh = new Map<string, ServerEntry>();
      for (const obj of objects) {
        const entry = this.entryFrom(obj);
        // A task whose record couldn't be read stays out of view (its local state is unknown).
        if (entry && !this.unreadable.has(entry.task.uid)) fresh.set(entry.task.uid, entry);
      }
      // Tasks this answer may not touch: their local state and server base stay as they are.
      const keep = (uid: string) =>
        this.dirty.has(uid) || this.writing === uid || (this.lastWrite.get(uid) ?? 0) > sentAt;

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
        else if (!fresh.has(uid) && current[uid].title.trim() === '') next[uid] = current[uid];
      }
      // Before the bases change: an orphan keeps its deleted parent's last server text.
      const structure = this.checkStructure(fresh, current, next);

      // Unchanged entries stay (a re-set of an equal entry writes no record).
      for (const uid of [...this.server.keys()]) if (!keep(uid) && !fresh.has(uid)) this.server.delete(uid);
      // A dirty task keeps its base even when the server has a newer version: its write meets a
      // 412 and is merged there.
      for (const [uid, e] of fresh) if (!keep(uid)) this.server.set(uid, e);

      const complete = !this.dirty.size && !this.writing && this.writeSeq === sentAt;
      for (const [uid, seq] of this.lastWrite) if (seq <= sentAt) this.lastWrite.delete(uid);

      const ui = this.snapshot.loadedOnce || this.snapshot.ui.editingUid || this.snapshot.ui.draftUid
        ? reducer(this.snapshot.ui, { type: 'setTasks', tasks: next })
        : reducer(this.snapshot.ui, { type: 'load', tasks: next });
      this.lastReadFailed = false;
      this.readOnce = true;
      this.set({ ui, loading: false, loadedOnce: true, ...this.errorState() });
      this.pruneSeeds(); // e.g. a deleted parent is back
      this.log(`refresh: ${fresh.size} tasks`);
      await structure;
      return complete;
    } catch (err) {
      this.readError = errorText(err);
      this.lastReadFailed = true;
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
        if (this.resumeAfterWork) {
          this.resumeAfterWork = false;
          this.resumeWrites();
        }
      });
    }
    return this.working;
  }

  private nextDirty(deferred: Set<string>): string | undefined {
    if (this.readOnly || this.blocked) return;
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
    if (this.records) await this.hydrate();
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
        if (this.server.has(uid)) this.seeds.delete(uid); // created: its record is written below
        if (!this.dirty.has(uid)) this.forgetFailure(uid);
        this.set(this.errorState());
      } catch (err) {
        if (this.discardedWrite) continue;
        if (err instanceof NotStoredError) {
          // Nothing was sent. The edit waits; `persistError` says why, and recovery resumes it. A
          // conflict that couldn't be stored has no such recovery: the banner asks for a retry.
          this.dirty.add(uid);
          if (retrying) this.retryable.add(uid);
          if (err instanceof ConflictNotStoredError) {
            this.writeError = { uid, message: PERSIST_FAILED };
            this.set(this.errorState());
          }
          return;
        }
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
        this.changed(uid); // no longer pending as a write in flight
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

  private async reconcile(uid: string, retry = true, vacancyRetries = 2, merges = MERGE_ROUNDS): Promise<void> {
    if (this.discardedWrite) return;
    // Discovery may have revoked access while this worker waited for sign-in.
    if (this.readOnly) {
      this.dirty.add(uid);
      return;
    }
    if (this.acknowledged.has(uid)) {
      // Confirmed, or merged with a newer server copy (then written below): go on.
      const outcome = await this.readAcknowledged(uid);
      if (outcome === 'stop' || this.discardedWrite) return;
      if (this.readOnly) {
        this.dirty.add(uid);
        return;
      }
    }
    if (this.queue && !this.queue.idle) {
      // Write ordering: what is sent below (decided synchronously after this) is stored first.
      await this.stored();
      if (this.discardedWrite) return;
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
          await this.checkWrite(uid, url, true, retry, vacancyRetries, merges);
        }
        return;
      }
      // #24: a Clear never removes a task that got an open subtask (it would orphan it).
      if (this.deletedReasons.get(uid) === 'clear' && this.hasOpenChild(uid)) {
        const notice = skippedNotice(srv.task.title, 'has a new open subtask on the server');
        this.applyPlan(uid, { base: srv, local: srv.task, next: 'settled', notice });
        return;
      }
      try {
        await this.store.deleteTodo(srv);
        this.server.delete(uid);
        this.deletedReasons.delete(uid);
        this.markWritten(uid);
      } catch (err) {
        if (!(err instanceof PreconditionFailedError)) {
          this.classifyMutation(err, revision);
          throw err;
        }
        const fresh = await this.store.getTodo(srv.url);
        if (this.discardedWrite) return;
        // First: an earlier PUT whose answer was lost made this version. Delete it.
        if (this.adoptCandidate(uid, fresh)) return this.again(uid, srv.url, vacancyRetries, merges);
        this.uncertain.delete(uid);
        if (await this.merge(uid, srv.task, fresh)) return this.again(uid, srv.url, vacancyRetries, merges);
      }
      return;
    }

    // Blank new rows are never created; a server task without SUMMARY can still be edited.
    if (!srv && !local.title.trim()) return;
    const now = this.now();
    const update = srv && updateTodoIcs(srv.ics, srv.task, local, now);
    if (srv && update && !update.changed.length) {
      // The user may have undone an edit whose response was lost.
      if (this.uncertain.has(uid)) await this.checkWrite(uid, srv.url, false, retry, vacancyRetries, merges);
      return;
    }
    const ics = update?.ics ?? this.createIcs(uid, local, now);
    if (this.queue && !this.persistOff) {
      // The payload is stored as uncertain before it is sent (a crash before the answer).
      this.inFlight.set(uid, parseTodo(ics)!.task);
      this.changed(uid);
      try {
        await this.stored();
      } catch (err) {
        this.inFlight.delete(uid);
        this.changed(uid);
        throw err;
      }
      if (this.discardedWrite || this.readOnly) {
        this.inFlight.delete(uid);
        this.changed(uid);
        if (!this.discardedWrite) this.dirty.add(uid);
        return;
      }
    }
    let result: { url: string; etag?: string };
    try {
      result = srv
        ? { url: srv.url, ...await this.store.updateTodo(srv, ics) }
        : await this.store.createTodo(this.listUrl, filename, ics);
    } catch (err) {
      if (err instanceof PreconditionFailedError && (retry || !srv)) {
        return this.checkWrite(uid, err.url, !srv, retry, vacancyRetries, merges);
      }
      this.classifyMutation(err, revision);
      if (!this.discardedWrite && errorCategory(err) === 'offline') {
        const candidates = this.uncertain.get(uid) ?? [];
        candidates.push(parseTodo(ics)!.task);
        this.uncertain.set(uid, candidates);
      }
      throw err;
    } finally {
      if (this.inFlight.delete(uid)) this.changed(uid);
    }

    // A readback is a separate request. Its failure is never a lost PUT.
    this.uncertain.delete(uid);
    const task = parseTodo(ics)!.task;
    if (result.etag) {
      this.server.set(uid, { url: result.url, etag: result.etag, task, ics });
    } else {
      this.acknowledged.set(uid, { url: result.url, task });
      if ((await this.readAcknowledged(uid)) === 'merged') return this.again(uid, result.url, vacancyRetries, merges);
      return;
    }
    this.markWritten(uid);
  }

  /**
   * Keep the acknowledged payload across GET failures. Never reuse the pre-PUT ETag. A server copy
   * that differs from what was sent was changed after the PUT: it is merged with the sent task as
   * the base (`merged`: write the result now).
   */
  private async readAcknowledged(uid: string): Promise<'confirmed' | 'merged' | 'stop'> {
    const sent = this.acknowledged.get(uid)!;
    const obj = await this.store.getTodo(sent.url);
    const fresh = obj && this.entryFrom(obj);
    this.acknowledged.delete(uid);
    if (!fresh || fresh.task.uid !== uid || !sameFields(sent.task, fresh.task)) {
      if (this.discardedWrite) {
        this.takeServer(uid, obj); // the pending edits were discarded: show what the server has
        return 'stop';
      }
      return (await this.merge(uid, sent.task, obj)) ? 'merged' : 'stop';
    }
    this.server.set(uid, { ...fresh, task: sent.task });
    this.markWritten(uid);
    return 'confirmed';
  }

  private async checkWrite(
    uid: string, url: string, creating: boolean, retry: boolean, vacancyRetries = 2, merges = MERGE_ROUNDS,
  ) {
    const obj = await this.store.getTodo(url);
    if (this.discardedWrite) return;
    if (creating && !obj && !this.uncertain.has(uid)) {
      if (!this.snapshot.ui.tasks[uid]) return;
      if (!vacancyRetries) throw new PreconditionFailedError(url);
      return this.reconcile(uid, retry, vacancyRetries - 1, merges);
    }
    const fresh = obj && this.entryFrom(obj);
    if (creating && fresh && fresh.task.uid !== uid) {
      this.uncertain.delete(uid);
      if (!this.snapshot.ui.tasks[uid]) return;
      this.filenames.set(uid, defaultNewUid());
      if (!retry) throw new PreconditionFailedError(url);
      return this.reconcile(uid, false, vacancyRetries, merges);
    }
    if (!fresh && creating && !this.snapshot.ui.tasks[uid]) return;
    // First: is the server copy one of our writes whose answer was lost?
    if (this.adoptCandidate(uid, obj)) {
      if (retry) await this.reconcile(uid, false, undefined, merges);
      return;
    }
    // No: merge with it. The base is the server base; a create has none, so its last candidate
    // (what an earlier lost create may have put there) stands in.
    const base = creating ? this.uncertain.get(uid)?.at(-1) : this.server.get(uid)?.task;
    this.uncertain.delete(uid);
    if (await this.merge(uid, base, obj)) return this.again(uid, url, vacancyRetries, merges);
  }

  /** The server's copy is one of the task's writes whose answer was lost: it becomes the base. */
  private adoptCandidate(uid: string, obj: TodoObject | null): boolean {
    const fresh = obj && this.entryFrom(obj);
    if (!fresh || fresh.task.uid !== uid) return false;
    const sent = this.uncertain.get(uid)?.find((task) => sameFields(task, fresh.task));
    if (!sent) return false;
    this.server.set(uid, { ...fresh, task: sent });
    this.markWritten(uid);
    this.uncertain.delete(uid);
    return true;
  }

  /** Writes again after a merge, at most `MERGE_ROUNDS` times for one write. */
  private again(uid: string, url: string, vacancyRetries: number, merges: number): Promise<void> {
    if (merges <= 0) return Promise.reject(new PreconditionFailedError(url));
    return this.reconcile(uid, true, vacancyRetries, merges - 1);
  }

  // -- merging (spec "Tasks: state-based merge"; the decisions are in taskConflicts.ts) ---------

  /**
   * The server's copy (`obj`, null when gone) after a 412 that matched no lost write, merged
   * three-way with `base`. Returns true when the result (the merged task, or the delete) is to be
   * written now; otherwise the task was settled or held on a conflict.
   *
   * A hold stores the conflict before the task's record, so a crash in between leaves the record
   * as it was (the next write merges again). When the conflict can't be stored nothing is held:
   * the base is restored, so the next write meets the 412 again, and `ConflictNotStoredError` stops
   * the write with an error.
   */
  private async merge(uid: string, base: Task | undefined, obj: TodoObject | null): Promise<boolean> {
    const candidate = obj && this.entryFrom(obj);
    const previous = this.server.get(uid);
    const local = this.snapshot.ui.tasks[uid];
    const plan = planMerge({
      base,
      local,
      fresh: candidate?.task.uid === uid ? candidate : null,
      reason: this.deletedReasons.get(uid),
      named: previous?.task.title || local?.title || 'A task',
      recordable: this.holds.recordable,
      editDuringWrite: this.editDuringWrite !== undefined,
    });
    if (plan.next !== 'hold') {
      this.applyPlan(uid, plan);
      return plan.next === 'write';
    }
    const held = await this.holdOn(uid, plan.conflict!, [], () => this.applyPlan(uid, plan), () => {
      if (previous) this.server.set(uid, previous);
      else this.server.delete(uid);
    });
    this.set({});
    if (!held) throw new ConflictNotStoredError();
    return false;
  }

  /**
   * Holds `uid` on a conflict. The records of `uid` and `related` (changed by `apply` and the hold)
   * are written only once the conflict is stored; when it can't be stored the hold is undone and
   * `undo` runs first. The hold applies in memory before the first await.
   */
  private async holdOn(
    uid: string, draft: ConflictDraft, related: readonly string[], apply: () => void, undo: () => void,
  ): Promise<boolean> {
    const done = this.deferRecords([uid, ...related]);
    let held = false;
    try {
      apply();
      held = await this.holds.hold(uid, draft);
      if (!held) undo();
    } finally {
      done();
    }
    return held;
  }

  /** Defers the records of `uids` (see `deferredRecords`); the returned function ends it. */
  private deferRecords(uids: readonly string[]): () => void {
    for (const uid of uids) {
      const deferred = this.deferredRecords.get(uid);
      if (deferred) deferred.count++;
      else this.deferredRecords.set(uid, { count: 1, marked: false });
    }
    return () => {
      for (const uid of uids) {
        const deferred = this.deferredRecords.get(uid)!;
        if (--deferred.count) continue;
        this.deferredRecords.delete(uid);
        if (deferred.marked) this.changed(uid);
      }
    };
  }

  // -- structural checks after a refresh (C3; the decisions are in structure.ts and taskConflicts.ts)

  /**
   * Checks the structure a read brings (`fresh`: the listing, `current`: the local tasks before it,
   * `next`: after it), while the server bases are still the old ones. Holds what it finds; a task
   * already held on the same kind of conflict gets that conflict updated instead (a task held on
   * another kind is left alone). Resolves when the conflicts are stored; never rejects.
   */
  private checkStructure(fresh: Map<string, ServerEntry>, current: TaskMap, next: TaskMap): Promise<void> {
    if (!this.holds.recordable || this.readOnly || this.blocked || (!this.dirty.size && !this.holds.size)) {
      return Promise.resolve();
    }
    const base: Record<string, Task> = {};
    for (const [uid, entry] of this.server) base[uid] = entry.task;
    const cloud: Record<string, Task> = {};
    for (const [uid, entry] of fresh) cloud[uid] = entry.task;
    const deleted = new Map<string, 'user' | 'clear'>();
    for (const uid of this.dirty) if (!current[uid]) deleted.set(uid, this.deletedReasons.get(uid) ?? 'user');
    const found = structuralConflicts(base, next, cloud, deleted);

    const holds: Promise<boolean>[] = [];
    let updated = false;
    const hold = (uid: string, draft: ConflictDraft, related: string[] = [], apply = () => {}, undo = () => {}) => {
      // Only a pending change that is not being sent right now can wait.
      if (!this.dirty.has(uid) || this.writing === uid) return;
      if (this.holds.has(uid)) {
        this.holds.update(uid, draft);
        updated = true;
      } else holds.push(this.holdOn(uid, draft, related, apply, undo));
    };
    for (const uid of found.orphans) {
      const parentUid = next[uid].parentUid!;
      const seed = this.server.get(parentUid)!.ics;
      const keepSeed = () => {
        this.seeds.set(parentUid, seed);
        this.changed(parentUid);
      };
      hold(uid, orphanDraft(next[uid]), [parentUid], keepSeed, () => this.pruneSeeds());
    }
    for (const { uid, children } of found.deletedWithNewChildren) {
      hold(uid, newChildrenDraft(base[uid], children.map((child) => next[child])));
    }
    for (const [uid] of found.cycles) hold(uid, cycleDraft(base[uid], next[uid], cloud[uid]));
    if (!holds.length && !updated) return Promise.resolve();
    return Promise.all([...holds, this.holds.settled()])
      .then(() => this.set({}))
      .catch((err) => this.log(`structure check failed: ${errorCategory(err)}`));
  }

  /**
   * Drops the parent texts (#17) nothing needs any more: no held task is under the parent, or the
   * parent is here again and on the server (or not waiting to be created).
   */
  private pruneSeeds() {
    const tasks = this.snapshot.ui.tasks;
    for (const uid of [...this.seeds.keys()]) {
      const needed = tasks[uid]
        ? !this.server.has(uid) && (this.dirty.has(uid) || this.writing === uid)
        : Object.values(tasks).some((t) => t.parentUid === uid && this.holds.has(t.uid));
      if (needed) continue;
      this.seeds.delete(uid);
      this.changed(uid);
    }
  }

  /** A create's payload; a restored parent starts from its seed, keeping what Forgor doesn't edit. */
  private createIcs(uid: string, task: Task, now: Date): string {
    const seed = this.seeds.get(uid);
    const parsed = seed === undefined ? null : parseTodo(seed);
    return seed !== undefined && parsed ? updateTodoIcs(seed, parsed.task, task, now).ics : createTodoIcs(task, now);
  }

  /** Applies a merge decision: the new base, the local copy shown, and whether the task is pending. */
  private applyPlan(uid: string, plan: MergePlan) {
    if (plan.base) this.server.set(uid, plan.base);
    else this.server.delete(uid);
    this.markWritten(uid);
    if (plan.next === 'hold') this.dirty.add(uid);
    if (plan.next === 'settled') {
      this.dirty.delete(uid);
      this.deletedReasons.delete(uid);
    }
    if (plan.local !== undefined) this.showLocal(uid, plan.local);
    if (plan.notice) {
      this.set({
        ...(plan.refusedEdit ? { refusedEdit: this.editDuringWrite } : {}),
        ...this.noticeState(plan.notice),
      });
    }
    if (plan.next !== 'hold') this.log(`conflict: ${plan.next === 'write' ? 'merged' : 'settled'}`);
  }

  private hasOpenChild(uid: string): boolean {
    return Object.values(this.snapshot.ui.tasks).some((t) => t.parentUid === uid && !t.completed);
  }

  /**
   * Shows `task` as the local copy (null: removes it) without making it a new edit: the running
   * write, the hold or the server base covers it.
   */
  private showLocal(uid: string, task: Task | null) {
    if (this.snapshot.ui.tasks[uid] === (task ?? undefined)) return;
    const tasks: Record<string, Task> = { ...this.snapshot.ui.tasks };
    if (task) tasks[uid] = task;
    else delete tasks[uid];
    const ui = reducer(this.snapshot.ui, { type: 'setTasks', tasks });
    this.set({ ui: ui.editingUid && !tasks[ui.editingUid] ? { ...ui, editingUid: undefined } : ui });
    this.changed(uid);
  }

  /**
   * The resolver registered with the ConflictCenter. Applies the resolution as a local change: sets
   * the task, ends the hold and kicks the worker. A write that meets yet another server change
   * merges again (and may record a new conflict). Refused, keeping the conflict, while the list
   * can't be edited or sent.
   */
  private async resolve(conflict: Conflict, resolution: Resolution): Promise<void> {
    await this.hydrate();
    while (this.reservation) await this.reservation.ended;
    if (this.readOnly) throw new Error(READ_ONLY_NOTICE);
    if (this.blocked) throw new Error(UNREADABLE_RECORDS);
    const uid = conflict.object.key;
    const local = this.snapshot.ui.tasks[uid];
    const entry = this.server.get(uid);
    // A task this list no longer knows (its list is gone) is left to the owner's cleanup.
    if (!local && !entry) throw new Error('This task is no longer in this list.');
    const tasks = this.snapshot.ui.tasks;
    const parentUid = local?.parentUid;
    const plan = planResolution(conflict, resolution, {
      local,
      onServer: entry !== undefined,
      children: Object.values(tasks).filter((t) => t.parentUid === uid).map((t) => t.uid),
      parent: !parentUid ? 'missing' : tasks[parentUid] ? 'present' : this.seeds.has(parentUid) ? 'restorable' : 'missing',
    });
    if (!plan) throw new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
    this.holds.release(uid);
    switch (plan.kind) {
      case 'set':
        this.dispatchTasks({ ...tasks, [uid]: plan.task });
        break;
      case 'send':
        this.touch(uid); // e.g. no server copy: created again
        this.set({});
        if (plan.children.length) {
          // The subtrees go with the deleted task.
          const subtrees = plan.children.flatMap((child) => [child, ...descendantsOf(tasks, child)]);
          this.deleteTasks([...new Set(subtrees)], 'user');
        }
        break;
      case 'release':
        this.set({});
        break;
      case 'restoreParent':
        this.dispatchTasks({ ...tasks, [plan.parentUid]: parseTodo(this.seeds.get(plan.parentUid)!)!.task });
        break;
      case 'discard': {
        // The local create goes; its subtasks move to the top level (its parent is gone).
        const rest: Record<string, Task> = { ...tasks };
        delete rest[uid];
        for (const child of Object.values(rest)) if (child.parentUid === uid) rest[child.uid] = { ...child, parentUid: undefined };
        this.dirty.delete(uid);
        this.dispatchTasks(rest);
        break;
      }
      case 'remove':
        this.dirty.delete(uid);
        this.showLocal(uid, null);
        break;
      case 'takeServer':
        this.dirty.delete(uid);
        this.deletedReasons.delete(uid);
        this.showLocal(uid, entry!.task);
        break;
    }
    this.pruneSeeds();
    this.resumeWrites();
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
