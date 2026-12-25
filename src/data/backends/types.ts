import type { Task } from '../../model';

/**
 * A place lists and boards can also live, as the sync engine sees it. An adapter does I/O and wire
 * formats only: no merging and no storing (the engine does both). Every `href` is opaque to the
 * engine: it stores what the adapter returned and gives it back.
 */
export interface BackendAdapter {
  readonly id: string;            // 'nextcloud' | 'demo' | …
  readonly label: string;         // 'Nextcloud' | 'Demo Server'
  readonly lists?: ListsBackend;
  readonly boards?: BoardsBackend;
}

/** Filled in by part 4 (Deck). */
export interface BoardsBackend {
  readonly supports: { comments: boolean; labels: boolean; doneColumns: boolean };
}

export interface ListFields { name: string; color: string; icon?: string; order?: number }
export interface ListRef { href: string }
export interface RemoteList { ref: ListRef; fields: ListFields; readOnly: boolean; token?: string }
export interface TaskAddress { list: string; href: string }          // list = the list's href
export interface TaskRef extends TaskAddress { etag: string }
export interface RemoteTask { ref: TaskRef; task: Task; origin: { ics: string } }

export type Outcome = 'stale' | 'gone' | 'taken' | 'refused' | 'offline' | 'auth' | 'transient';
export type WriteResult<T> = { ok: true; value: T } | { ok: false; outcome: Outcome; message?: string };

export interface ListsBackend {
  readonly supports: { listIcons: boolean; subtasks: boolean; recurrence: boolean };
  /** Reads throw; the engine maps errors with `outcomeOf`. */
  listContainers(): Promise<RemoteList[]>;
  readContents(list: ListRef): Promise<RemoteTask[]>;
  readTask(address: TaskAddress): Promise<RemoteTask | 'gone'>;
  /** A fresh address for a new list, chosen locally (no request). */
  claimList(name: string): ListRef;
  /**
   * MKCALENDAR at `ref`. On "address taken": adopts the list there when `attempt.attempted`
   * (an earlier try at this address may have landed), else claims a new address, awaits
   * `attempt.claim(newRef)` (the engine stores it) and tries there; at most 3 new addresses.
   */
  createList(ref: ListRef, fields: ListFields, attempt: { attempted: boolean; claim(ref: ListRef): Promise<void> }): Promise<WriteResult<RemoteList>>;
  /** `iconRefused`: the server refused the icon (a dead property); the rest was saved. */
  updateList(ref: ListRef, patch: Partial<ListFields>): Promise<WriteResult<RemoteList & { iconRefused?: boolean }>>;
  removeList(ref: ListRef): Promise<WriteResult<void>>;
  /** The address a new task gets (`fresh`: a new file name after a collision). */
  claimTask(list: ListRef, uid: string, fresh?: boolean): TaskAddress;
  createTask(address: TaskAddress, task: Task, origin?: { ics: string }): Promise<WriteResult<RemoteTask>>;
  updateTask(ref: TaskRef, origin: { ics: string }, base: Task, next: Task): Promise<WriteResult<RemoteTask>>;
  removeTask(ref: TaskRef): Promise<WriteResult<void>>;
  moveTask?(ref: TaskRef, to: ListRef): Promise<WriteResult<RemoteTask>>;
}
