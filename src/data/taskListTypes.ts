import type { Action, State, Task } from '../model';
import type { TodoObject } from './caldav';
import type { MovingLocks } from './movingLocks';
import type { WriteSession } from './session';
import type { ConflictCenter } from './sync/conflicts';
import type { SyncStore } from './sync/store';
import type { Timers } from './sync/writeBehind';

/** The public shapes of a task list controller (taskListController.ts) and the texts its parts share. */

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
  /**
   * The device store's trouble while it lasts (records unreadable, so nothing is sent; or saving
   * fails, so writes wait): display text for the status line. `dismissError` hides it from `error`
   * only, until the next such failure.
   */
  storage?: string;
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
  /** Subtrees locked by queued moves: locked UID -> the list it moves to (see movingLocks.ts). */
  movingTo: MovingLocks;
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
  /**
   * The list has a server copy (`CollectionController.exists`). While false (created offline, or
   * being created again) nothing is read or sent: the list is new, so it is known to be empty.
   */
  exists?: () => boolean;
  /** A local edit changed tasks (the sync scheduler's `noteEdit`). */
  onEdit?: () => void;
}

export const READ_ONLY_NOTICE = 'This list is read-only.';
export const UNREADABLE_RECORDS = "Saved changes for this list couldn't be read.";
export const PERSIST_FAILED = "Changes couldn't be saved on this device.";
