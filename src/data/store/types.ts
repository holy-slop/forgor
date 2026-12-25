import type { Board, Card, Column, Comment, Label, TaskList, TaskMap, TaskRecord } from '../../model';

export interface SyncMeta {
  backend: string;
  remote?: unknown;
  base?: unknown;
  deleted?: { reason: 'user' | 'clear' };
  held?: string;
  refused?: { message: string; attempts: number };
  uncertain?: unknown[];
  sent?: { at: string; known: string[] };
}

export interface Row<T> {
  data: T;
  sync?: SyncMeta;
  origin?: unknown;
}

/** Key is `comment:<cardId>` or `description:<cardId>`. */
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
  storage?: string;
}

export interface Tx {
  /** Tombstoned rows are hidden. */
  get<K extends TableName>(table: K, id: string): Row<DataOf<K>> | undefined;
  /** Keeps the row's sync and origin. */
  put<K extends TableName>(table: K, id: string, data: DataOf<K>): void;
  /** Tombstones a row that has `sync`, deletes any other. */
  remove(table: TableName, id: string, reason?: 'user' | 'clear'): void;
  /** Includes this transaction's changes. */
  state(): StoreState;
  newId(): string;
}
