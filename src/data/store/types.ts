import type { Board, Card, Column, Comment, Label, TaskList, TaskMap, TaskRecord } from '../../model';

export interface SyncMeta {
  backend: string;
  remote?: unknown;
  base?: unknown;
  deleted?: { reason: 'user' | 'clear' };
  held?: string;
  /** `unchecked` (a list's or board's removal): the check before it kept failing, so it was never sent. */
  refused?: { message: string; attempts: number; unchecked?: true };
  uncertain?: unknown[];
  sent?: { at: string; known: string[] };
  acceptedParent?: string;
  attempts?: number;
  /** On a list or board: the user moved it to this device; the engine deletes it on `backend` first (`engine/relocate.ts`, #55). */
  relocating?: Relocating;
  /**
   * On a list: its delete, or its move to this device, was refused because it holds more than
   * reminders (#56). It is whole and synced again; the user hasn't answered the conflict that says so.
   */
  stays?: 'delete' | 'move';
  /** Beside `stays`: the list is someone else's, shared with the user. */
  staysShared?: true;
  /** On a deleted list: the ids of its tasks deleted before it, which stay deleted if the list comes back. */
  deletedBefore?: string[];
}

/**
 * A list or board on its way from a backend to this device (Location: On This iPhone). `pulled`:
 * the change token and fields it had when its first pull was made (a later change asks, #55);
 * `force`: Delete Anyway was chosen, so the delete goes out unchecked; `attempts`: transient
 * failures of the delete (decision 10); `failedReads`: failed reads the move waits for in a row (a
 * board's comments), five refuse it too; `refused`: the delete was refused (or failed five times),
 * so the move waits on the item's `readOnly` conflict; `unchecked`: what failed was a read or check
 * before the delete, which was never sent. `sent`: the delete was stored as sent before
 * it went out (decision 8), so it may have landed even when its answer was lost. `back`: the user
 * chose the backend again after the delete was sent; the next listing settles it (still listed:
 * the move just ends; missing: the item is created there again), and until then it stays here.
 * `told`: on a board, what the user was told is deleted with it (the keys of `BoardsBackend.readLosses`);
 * anything else found right before the delete asks (#55).
 */
export interface Relocating {
  from: string;
  to: null;
  pulled?: { token?: string; fields: Record<string, string> };
  force?: true;
  attempts?: number;
  failedReads?: number;
  refused?: true;
  unchecked?: true;
  sent?: true;
  back?: true;
  told?: string[];
}

/**
 * Where a row kept on this device at sign-out (Keep on This iPhone) was synced: the backend, the
 * account (`'<server>|<loginName>'`, or the demo server's `'demo:<instance>'`), and the row's
 * remote ref and base as they were.
 * Signing back in to the same account re-links the row through it (docs/conflicts.md #54).
 */
export interface FormerRemote {
  backend: string;
  account: string;
  /** Absent: a create not confirmed yet whose request may have landed (`sent` or `uncertain`). */
  remote?: unknown;
  base?: unknown;
  /** The row's stamp of a create that may have landed (decision 8), so re-linking adopts it instead of creating it again. */
  sent?: SyncMeta['sent'];
  /** A task's payloads that may have landed at its claimed address, adopted the same way. */
  uncertain?: unknown[];
  /** A list or board on its way to this device at sign-out: re-linking resumes the move (#55). */
  relocating?: Relocating;
}

export interface Row<T> {
  data: T;
  sync?: SyncMeta;
  origin?: unknown;
  /**
   * A device row that was synced before sign-out. Never alongside `sync`, except on a list or board
   * the user moved back to that backend before a listing re-linked it (a bare create there,
   * `store/location.ts`): that backend's next listing re-links it or lets it go (#54).
   */
  formerRemote?: FormerRemote;
}

/** Key is `comment:<cardId>`. */
export interface Draft {
  key: string;
  text: string;
  rev: number;
  original?: string;
  plain?: boolean;
}

export interface Tables {
  lists: ReadonlyMap<string, Row<TaskList>>;
  tasks: ReadonlyMap<string, Row<TaskRecord>>;
  boards: ReadonlyMap<string, Row<Board>>;
  columns: ReadonlyMap<string, Row<Column>>;
  cards: ReadonlyMap<string, Row<Card>>;
  labels: ReadonlyMap<string, Row<Label>>;
  comments: ReadonlyMap<string, Row<Comment>>;
  drafts: ReadonlyMap<string, Row<Draft>>;
}

export type TableName = keyof Tables;
export type DataOf<K extends TableName> = Tables[K] extends ReadonlyMap<string, Row<infer T>> ? T : never;

export interface Indexes {
  /** Keyed by uid inside a list. */
  tasksByList: ReadonlyMap<string, TaskMap>;
  /** listId -> uid -> row id. */
  taskIdByUid: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Sorted by order, then id. */
  columnsByBoard: ReadonlyMap<string, readonly Column[]>;
  /** Non-archived, sorted by order, then id. */
  cardsByColumn: ReadonlyMap<string, readonly Card[]>;
  /** Sorted by title, then id. */
  labelsByBoard: ReadonlyMap<string, readonly Label[]>;
  /** Sorted by createdAt, then id. */
  commentsByCard: ReadonlyMap<string, readonly Comment[]>;
}

export interface StoreState {
  tables: Tables;
  index: Indexes;
}

export interface Tx {
  /** Tombstoned rows are hidden. */
  get<K extends TableName>(table: K, id: string): Row<DataOf<K>> | undefined;
  /** Includes tombstones. */
  raw<K extends TableName>(table: K, id: string): Row<DataOf<K>> | undefined;
  /** Keeps the row's sync, origin and formerRemote. */
  put<K extends TableName>(table: K, id: string, data: DataOf<K>): void;
  /** Tombstones a row that has `sync`, deletes any other. */
  remove(table: TableName, id: string, reason?: 'user' | 'clear'): void;
  /** Writes data, sync, origin and formerRemote exactly as given (replacing a tombstone). */
  putRow<K extends TableName>(table: K, id: string, row: Row<DataOf<K>>): void;
  /** Replaces a row's sync metadata; the row's data, origin and formerRemote stay. */
  setSync(table: TableName, id: string, sync: SyncMeta | undefined): void;
  /** Deletes the row outright, tombstone or not. */
  purge(table: TableName, id: string): void;
  /** Includes this transaction's changes. */
  state(): StoreState;
  newId(): string;
}
