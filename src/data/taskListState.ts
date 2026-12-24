import { effectiveParent, initialState, parseTodo, reducer, type Task } from '../model';
import type { TodoObject } from './caldav';
import { KeptTitles } from './keptTitles';
import { NO_LOCKS } from './movingLocks';
import type { ConflictResolver } from './sync/conflicts';
import { serverAncestors, TaskHolds, type MergePlan } from './taskConflicts';
import { TaskSeeds } from './taskSeeds';
import {
  UNREADABLE_RECORDS, type ControllerOptions, type ControllerSnapshot, type RefusedWrite, type ServerEntry,
} from './taskListTypes';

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

/** A fetched object as a server entry (null: not a task). */
export function entryFrom(obj: TodoObject): ServerEntry | null {
  const parsed = parseTodo(obj.ics);
  if (!parsed || !parsed.task.uid) return null;
  return { url: obj.url, etag: obj.etag, ics: obj.ics, task: parsed.task };
}

export interface TaskListStateHost {
  /** The task's persisted state changed (`TaskListStorage.changed`). */
  changed(uid: string): void;
  /** The kept titles changed (`TaskListStorage.keptMoved`). */
  keptMoved(): void;
  /** The `ConflictCenter`'s resolution of one of the list's conflicts (`TaskListConflicts.resolve`). */
  resolve: ConflictResolver;
}

/**
 * What a task list controller knows (taskListController.ts), shared by its parts: the snapshot and
 * what it derives from, every task's sync bookkeeping (server base, dirty, write and failure
 * state; each change of the persisted part is reported to `host.changed`), the holds, seeds and
 * kept titles, and the one-off notices and error banners. Its methods are the state transitions
 * the parts share; reading, writing, persisting, conflicts and moves live in their own modules.
 */
export class TaskListState {
  snapshot: ControllerSnapshot;
  private readonly listeners = new Set<() => void>();
  readonly server = watchMap(new Map<string, ServerEntry>(), (uid) => this.changed(uid), sameEntry);
  readonly dirty = watchSet(new Set<string>(), (uid) => this.changed(uid));
  /** Failed writes by uid (display text). Kept until the write succeeds or is given up. */
  readonly failures = new Map<string, string>();
  /** Refused writes, shown until their uid's outcome changes (written, failed otherwise, reverted). */
  readonly refusals = new Set<string>();
  /** Refused writes the user asked to send again (`sync` or a new edit); cleared when attempted. */
  readonly retryable = new Set<string>();
  /** Monotonic local edit revision per uid, bumped by every change of that task. */
  readonly revisions = new Map<string, number>();
  /** Write attempts per uid: a Revert is void once the uid is sent again. */
  readonly attempts = new Map<string, number>();
  private readonly notices: { id: number; message: string }[] = [];
  private noticeSeq = 0;
  /** Failures the user dismissed: hidden while they repeat unchanged. */
  readonly dismissed = new Set<string>();
  readError: string | undefined;
  /** The generic write banner and the uid whose failure it describes. */
  writeError: { uid: string; message: string } | undefined;
  readonly acknowledged = watchMap(new Map<string, Pick<ServerEntry, 'url' | 'task'>>(), (uid) => this.changed(uid));
  readonly uncertain = watchMap(new Map<string, Task[]>(), (uid) => this.changed(uid));
  readonly filenames = watchMap(new Map<string, string>(), (uid) => this.changed(uid));
  /** The payload of the PUT being sent, recorded as uncertain until its answer arrives. */
  readonly inFlight = new Map<string, Task>();
  /** Tasks held by an unresolved conflict (restored from records; the merge sets them). Not sent. */
  readonly holds: TaskHolds;
  /** The texts creates start from: deleted parents of orphans (#17). */
  readonly seeds: TaskSeeds;
  readonly kept: KeptTitles;
  /**
   * The list must be read before the next send (restored from the device, or a write failed and
   * time passes before its retry), so the structural checks see the cloud first. `staleMark` counts the reasons: a read
   * clears `stale` only if none came up while it ran.
   */
  stale = false;
  staleMark = 0;
  /** Why a restored unsent delete was made (kept as stored; default `user`). */
  readonly deletedReasons = new Map<string, 'user' | 'clear'>();
  /** The pending changes were given up while a write was out (its answer is not applied). */
  discardedWrite = false;
  readonly now: () => Date;
  readOnly: boolean;
  /** The uid the worker is writing right now. */
  writing: string | undefined;
  /** A title edit made while its task was being written (restored if that write is refused). */
  editDuringWrite: ControllerSnapshot['refusedEdit'];
  /** Server writes, numbered: a REPORT sent before a task's last write must not touch that task. */
  writeSeq = 0;
  readonly lastWrite = new Map<string, number>();
  /** The list is gone for good (`retire`): nothing is read, sent or stored any more. */
  retired = false;
  /** Sending is blocked: some records couldn't be read (spec: a corrupt record blocks its owner). */
  blocked = false;
  /** Uids whose records couldn't be read: never written, never shown. */
  readonly unreadable = new Set<string>();
  /** The storage trouble was dismissed from `error` (`storage` still shows it). */
  storageDismissed = false;
  /** The last persist failed (it is retried). */
  persistError: string | undefined;

  constructor(
    readonly listUrl: string,
    private readonly options: ControllerOptions,
    private readonly host: TaskListStateHost,
  ) {
    this.now = options.now ?? (() => new Date());
    this.readOnly = options.readOnly ?? false;
    this.holds = new TaskHolds(listUrl, {
      center: options.conflicts,
      listName: options.listName,
      local: (uid) => this.snapshot.ui.tasks[uid],
      changed: (uid) => this.changed(uid),
      log: (message) => this.log(message),
      resolve: (conflict, resolution) => host.resolve(conflict, resolution),
    });
    this.seeds = new TaskSeeds({
      tasks: () => this.snapshot.ui.tasks,
      onServer: (uid) => this.server.has(uid),
      pending: (uid) => this.dirty.has(uid) || this.writing === uid,
      held: (uid) => this.holds.has(uid),
      changed: (uid) => this.changed(uid),
    });
    this.kept = new KeptTitles(listUrl, {
      moved: () => host.keptMoved(),
      now: () => this.now(),
      log: (message) => this.log(message),
    });
    this.snapshot = {
      ui: initialState({}),
      loading: false,
      pending: 0,
      readOnly: this.readOnly,
      reserved: false,
      movingTo: NO_LOCKS,
      loadedOnce: false,
      refused: [],
      kept: [],
      waiting: 0,
    };
  }

  private changed(uid: string) {
    this.host.changed(uid);
  }

  // -- the snapshot ------------------------------------------------------------------------------

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Publishes the snapshot with `patch`, its counts derived from the state. */
  set(patch: Partial<ControllerSnapshot>) {
    const writing = this.writing !== undefined && !this.discardedWrite && !this.dirty.has(this.writing);
    const refused = this.refusedList();
    // Kept titles are unsaved work of their own that only the user ends (Copy, Discard).
    // Unreadable records may hold unsent changes: counted, never sent.
    const kept = this.kept.titles.length + this.unreadable.size + this.kept.unreadable;
    // Nothing is sent while the list is read-only or blocked: all of it waits on the user (Discard).
    const stopped = this.readOnly || this.blocked;
    const waiting = kept + (stopped ? this.dirty.size : [...this.dirty].filter((uid) => this.waitsForUser(uid)).length);
    this.snapshot = {
      ...this.snapshot, ...patch, refused, kept: this.kept.titles, waiting,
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

  /** The `error` patch: a read failure wins over a write failure. */
  errorState(): Pick<ControllerSnapshot, 'error' | 'storage'> {
    const storage = this.blocked ? UNREADABLE_RECORDS : this.persistError;
    return { error: this.readError ?? this.writeError?.message ?? (this.storageDismissed ? undefined : storage), storage };
  }

  /**
   * Queues a one-off message; returns the `notice` patch. Each conflict is its own event; a
   * repeated refusal (`once`) is queued once while it is unseen.
   */
  noticeState(message?: string, once = false): Pick<ControllerSnapshot, 'notice' | 'noticeId'> {
    if (message !== undefined && !(once && this.notices.some((n) => n.message === message))) {
      this.notices.push({ id: ++this.noticeSeq, message });
    }
    return { notice: this.notices[0]?.message, noticeId: this.notices[0]?.id };
  }

  /** The id of the current notice. */
  get noticeId(): number | undefined {
    return this.notices[0]?.id;
  }

  /** The notice with this id was seen (an id no longer queued removes nothing). */
  dropNotice(id: number | undefined) {
    const index = this.notices.findIndex((n) => n.id === id);
    if (index >= 0) this.notices.splice(index, 1);
  }

  log(message: string) {
    this.options.log?.(message);
  }

  // -- what is sent and what waits ---------------------------------------------------------------

  /** The list has a server copy (see `ControllerOptions.exists`). */
  exists(): boolean {
    return this.options.exists?.() ?? true;
  }

  /** A refused write the user hasn't asked to send again, or a held one: it is skipped by the worker. */
  held(uid: string): boolean {
    return (this.refusals.has(uid) && !this.retryable.has(uid)) || this.holds.has(uid) || this.underHeldDelete(uid);
  }

  /**
   * A delete here of a former subtask (by the server's parents) of a task whose delete is held (or
   * waits for its conflict to be stored): it waits with it.
   */
  private underHeldDelete(uid: string): boolean {
    const tasks = this.snapshot.ui.tasks;
    const waits = (p: string) => (this.holds.has(p) || this.holds.isUnstored(p)) && !tasks[p];
    return !tasks[uid] && serverAncestors(this.server, uid).some(waits);
  }

  /** Not sendable until the user acts: a held refusal, or under a held refused create. */
  private waitsForUser(uid: string): boolean {
    return this.held(uid) || this.underHeldCreate(uid, (p) => this.held(p));
  }

  /** An ancestor matching `held` has no server copy yet (subtasks would point at a missing parent). */
  underHeldCreate(uid: string, held: (uid: string) => boolean): boolean {
    const tasks = this.snapshot.ui.tasks;
    if (!tasks[uid]) return false;
    for (let p = effectiveParent(tasks, tasks[uid]); p; p = effectiveParent(tasks, tasks[p])) {
      if (held(p) && !this.server.has(p)) return true;
    }
    return false;
  }

  markStale() {
    this.stale = true;
    this.staleMark++;
  }

  revisionOf(uid: string): number {
    return this.revisions.get(uid) ?? 0;
  }

  attemptsOf(uid: string): number {
    return this.attempts.get(uid) ?? 0;
  }

  /**
   * A local change of the task. It is a new pending write: an older refusal of the uid (and its
   * Revert) no longer applies, and the edit is sent normally.
   */
  touch(uid: string) {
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

  /** The uid's failure state changed: a generic banner describing its old failure is superseded. */
  supersede(uid: string) {
    if (this.writeError?.uid === uid) this.writeError = undefined;
  }

  /** A write of this uid is no longer failing (written, given up or released). */
  forgetFailure(uid: string) {
    this.refusals.delete(uid);
    this.retryable.delete(uid);
    this.dismissed.delete(uid);
    this.failures.delete(uid);
    this.supersede(uid);
  }

  /**
   * Forgets the write bookkeeping of every task (failures, refusals, uncertain writes, unsent
   * delete reasons), the holds with their conflicts, and the seeds: the pending work is given up.
   */
  forgetWork() {
    this.failures.clear();
    this.refusals.clear();
    this.retryable.clear();
    this.dismissed.clear();
    this.writeError = undefined;
    this.acknowledged.clear();
    this.uncertain.clear();
    this.filenames.clear();
    this.deletedReasons.clear();
    this.holds.dropAll();
    this.seeds.clear();
  }

  markWritten(uid: string) {
    this.lastWrite.set(uid, ++this.writeSeq);
  }

  /** The server bases' tasks. */
  serverTasks(): Record<string, Task> {
    const tasks: Record<string, Task> = {};
    for (const [uid, entry] of this.server) tasks[uid] = entry.task;
    return tasks;
  }

  // -- applying the server's side ----------------------------------------------------------------

  /** Applies a merge decision: the new base, the local copy shown, and whether the task is pending. */
  applyPlan(uid: string, plan: MergePlan) {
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

  /**
   * Shows `task` as the local copy (null: removes it) without making it a new edit: the running
   * write, the hold or the server base covers it.
   */
  showLocal(uid: string, task: Task | null) {
    if (this.snapshot.ui.tasks[uid] === (task ?? undefined)) return;
    const tasks: Record<string, Task> = { ...this.snapshot.ui.tasks };
    if (task) tasks[uid] = task;
    else delete tasks[uid];
    const ui = reducer(this.snapshot.ui, { type: 'setTasks', tasks });
    this.set({ ui: ui.editingUid && !tasks[ui.editingUid] ? { ...ui, editingUid: undefined } : ui });
    this.changed(uid);
  }

  /** Replaces the local task with the server's copy (or removes it when the server has none). */
  takeServer(uid: string, fresh: TodoObject | null): ServerEntry | null {
    const tasks: Record<string, Task> = { ...this.snapshot.ui.tasks };
    const candidate = fresh && entryFrom(fresh);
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
