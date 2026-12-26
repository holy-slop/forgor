import { defaultNewUid } from '../../model/tree';
import type { SyncStore } from '../sync/store';
import { WriteBehind, type Timers, type WriteBatch } from '../sync/writeBehind';
import { emptyIndexes, emptyTables, live, updateIndexes } from './indexes';
import { hasShape, parentOf } from './shapes';
import type { DataOf, Row, StoreState, SyncMeta, TableName, Tables, Tx } from './types';

/** Loading order: a row's owner (`parentOf`) loads before it. */
const TABLES: TableName[] = ['lists', 'tasks', 'boards', 'columns', 'cards', 'labels', 'comments', 'drafts'];
const CORRUPT_TEXT = "Some saved items couldn't be read.";
const FAILED_TEXT = "Couldn't save changes on this iPhone. Retrying…";

/** Told the tables a user commit changed. */
export type EditListener = (tables: ReadonlySet<TableName>) => void;

export interface LocalStoreOptions {
  timers?: Timers;
  newId?: () => string;
}

class Transaction implements Tx {
  private tables: Record<string, ReadonlyMap<string, Row<unknown>>>;
  private copied = new Set<string>();
  readonly changed = new Map<TableName, Set<string>>();
  private cached?: StoreState;
  private closed = false;

  constructor(private readonly base: StoreState, private readonly makeId: () => string) {
    this.tables = { ...base.tables };
  }

  close(): void {
    this.closed = true;
  }

  private open(): void {
    if (this.closed) throw new Error('Transaction is closed');
  }

  private mark(table: TableName, id: string): Map<string, Row<unknown>> {
    this.open();
    this.cached = undefined;
    if (!this.copied.has(table)) {
      this.tables[table] = new Map(this.tables[table]);
      this.copied.add(table);
    }
    let ids = this.changed.get(table);
    if (!ids) this.changed.set(table, (ids = new Set()));
    ids.add(id);
    return this.tables[table] as Map<string, Row<unknown>>;
  }

  get<K extends TableName>(table: K, id: string): Row<DataOf<K>> | undefined {
    this.open();
    return live(this.tables[table].get(id)) as Row<DataOf<K>> | undefined;
  }

  raw<K extends TableName>(table: K, id: string): Row<DataOf<K>> | undefined {
    this.open();
    return this.tables[table].get(id) as Row<DataOf<K>> | undefined;
  }

  putRow<K extends TableName>(table: K, id: string, row: Row<DataOf<K>>): void {
    const rows = this.mark(table, id);
    const next: Row<unknown> = { data: row.data };
    if (row.sync) next.sync = row.sync;
    if (row.origin !== undefined) next.origin = row.origin;
    if (row.formerRemote) next.formerRemote = row.formerRemote;
    rows.set(id, next);
  }

  purge(table: TableName, id: string): void {
    this.open();
    if (!this.tables[table].has(id)) return;
    this.mark(table, id).delete(id);
  }

  put<K extends TableName>(table: K, id: string, data: DataOf<K>): void {
    const rows = this.mark(table, id);
    const prev = rows.get(id);
    const row: Row<unknown> = { data };
    if (prev?.sync) {
      const { deleted: _deleted, ...sync } = prev.sync;
      row.sync = sync;
    }
    if (prev?.origin !== undefined) row.origin = prev.origin;
    if (prev?.formerRemote) row.formerRemote = prev.formerRemote;
    rows.set(id, row);
  }

  remove(table: TableName, id: string, reason: 'user' | 'clear' = 'user'): void {
    this.open();
    const prev = this.tables[table].get(id);
    if (!prev || prev.sync?.deleted) return;
    const rows = this.mark(table, id);
    if (prev.sync) rows.set(id, { ...prev, sync: { ...prev.sync, deleted: { reason } } });
    else rows.delete(id);
  }

  setSync(table: TableName, id: string, sync: SyncMeta | undefined): void {
    this.open();
    const prev = this.tables[table].get(id);
    if (!prev) return;
    const rows = this.mark(table, id);
    const row: Row<unknown> = { data: prev.data };
    if (sync) row.sync = sync;
    if (prev.origin !== undefined) row.origin = prev.origin;
    if (prev.formerRemote) row.formerRemote = prev.formerRemote;
    rows.set(id, row);
  }

  state(): StoreState {
    this.open();
    if (this.changed.size === 0) return this.base;
    this.cached ??= this.build();
    return this.cached;
  }

  private build(): StoreState {
    const tables = this.tables as unknown as Tables;
    const state: StoreState = {
      tables,
      index: updateIndexes(this.base.index, tables, this.changed, this.base.tables),
    };
    if (this.base.storage !== undefined) state.storage = this.base.storage;
    return state;
  }

  newId(): string {
    this.open();
    return this.makeId();
  }
}

export class LocalStore {
  private state: StoreState = { tables: emptyTables(), index: emptyIndexes() };
  private listeners = new Set<() => void>();
  private editListeners = new Set<EditListener>();
  private readonly makeId: () => string;
  private readonly writes: WriteBehind;
  /** Keys of records that could not be read: never written or deleted. */
  private readonly corrupt = new Set<string>();
  readonly timers?: Timers;

  constructor(readonly records: SyncStore, options: LocalStoreOptions = {}) {
    this.makeId = options.newId ?? defaultNewUid;
    this.timers = options.timers;
    this.writes = new WriteBehind(records, {
      build: (tokens) => this.buildBatch(tokens),
      onFailure: (error) => this.setStorage(error === undefined ? this.baseStorage() : FAILED_TEXT),
      timers: options.timers,
    });
  }

  getState = (): StoreState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** `subscribeEdits` listeners run only after a commit whose source is `'user'` (the default). */
  transact<T>(fn: (tx: Tx) => T, options: { source?: 'user' | 'sync' } = {}): T {
    const tx = new Transaction(this.state, this.makeId);
    return this.run(tx, () => fn(tx), options.source ?? 'user');
  }

  /** Runs after every user commit, not after the sync engine's, with the tables it changed. */
  subscribeEdits = (listener: EditListener): (() => void) => {
    this.editListeners.add(listener);
    return () => {
      this.editListeners.delete(listener);
    };
  };

  /** Internal: replaces a row's sync metadata (a sync-source transaction). */
  setSync(table: TableName, id: string, sync: SyncMeta | undefined): void {
    this.transact((tx) => tx.setSync(table, id, sync), { source: 'sync' });
  }

  private run<T>(tx: Transaction, fn: () => T, source: 'user' | 'sync'): T {
    try {
      const result = fn();
      if (typeof (result as { then?: unknown } | null | undefined)?.then === 'function') {
        throw new TypeError('transact callback must be synchronous');
      }
      if (tx.changed.size > 0) {
        this.state = tx.state();
        for (const [table, ids] of tx.changed) for (const id of ids) this.writes.mark(`${table}/${id}`);
      }
      tx.close();
      if (tx.changed.size > 0) this.notify(false, source === 'user' ? new Set(tx.changed.keys()) : undefined);
      return result;
    } catch (error) {
      tx.close();
      throw error;
    }
  }

  /**
   * Every listener runs (the edit listeners too after a user commit: `edited` is what it changed);
   * the first error is rethrown afterwards unless `swallow` (background callers).
   */
  private notify(swallow = false, edited?: ReadonlySet<TableName>): void {
    const errors: unknown[] = [];
    const all: (() => void)[] = [...this.listeners];
    if (edited) for (const listener of this.editListeners) all.push(() => listener(edited));
    for (const listener of all) {
      try {
        listener();
      } catch (error) {
        errors.push(error);
      }
    }
    if (!swallow && errors.length > 0) throw errors[0];
  }

  private baseStorage(): string | undefined {
    return this.corrupt.size > 0 ? CORRUPT_TEXT : undefined;
  }

  private setStorage(storage: string | undefined): void {
    if (this.state.storage === storage) return;
    const { storage: _old, ...rest } = this.state;
    this.state = storage === undefined ? rest : { ...rest, storage };
    this.notify(true);
  }

  private buildBatch(tokens: readonly string[]): WriteBatch {
    const puts: { key: string; value: unknown }[] = [];
    const deletes: string[] = [];
    for (const token of tokens) {
      if (this.corrupt.has(token)) continue;
      const slash = token.indexOf('/');
      const table = token.slice(0, slash) as TableName;
      const row = (this.state.tables[table] as ReadonlyMap<string, Row<unknown>>).get(token.slice(slash + 1));
      if (!row) {
        deletes.push(token);
        continue;
      }
      const value: Row<unknown> = { data: row.data };
      if (row.sync) value.sync = row.sync;
      if (row.origin !== undefined) value.origin = row.origin;
      if (row.formerRemote) value.formerRemote = row.formerRemote;
      puts.push({ key: token, value });
    }
    return { puts, deletes };
  }

  newId(): string {
    return this.makeId();
  }

  /** Loads every saved row, replacing the state; builds the indexes once and notifies once. */
  async hydrate(): Promise<void> {
    const tables = emptyTables() as { [K in TableName]: Map<string, Row<unknown>> };
    const changed = new Map<TableName, Set<string>>();
    this.corrupt.clear();
    for (const table of TABLES) {
      const prefix = `${table}/`;
      // A record of another version is kept as it is, like an unreadable one.
      const skip = (key: string) => void this.corrupt.add(key);
      const options = { onCorrupt: skip, onOtherVersion: skip };
      const records = await this.records.scan<string>(prefix, options);
      const ids = new Set<string>();
      for (const { key, value } of records) {
        // A row missing what its table needs, or whose list, board or card is gone, is skipped and kept.
        const data = (value as { data?: unknown } | null)?.data;
        const parent = hasShape(table, data) ? parentOf(table, data, (value as { sync?: unknown }).sync) : undefined;
        if (!hasShape(table, data) || (parent && !tables[parent.table].has(parent.id))) {
          this.corrupt.add(key);
          continue;
        }
        const id = key.slice(prefix.length);
        tables[table].set(id, value as unknown as Row<unknown>);
        ids.add(id);
      }
      changed.set(table, ids);
    }
    const loaded = tables as unknown as Tables;
    const next: StoreState = {
      tables: loaded,
      index: updateIndexes(emptyIndexes(), loaded, changed, emptyTables()),
    };
    const storage = this.writes.failing ? FAILED_TEXT : this.baseStorage();
    if (storage !== undefined) next.storage = storage;
    this.state = next;
    this.notify();
  }

  /** Resolves when every change so far is stored. */
  persisted(): Promise<void> {
    return this.writes.persisted();
  }

  /** True once every change so far is on disk; false when the device store fails. */
  async stored(): Promise<boolean> {
    for (;;) {
      if (!(await this.writes.settle())) return false;
      if (this.writes.idle) return true;
    }
  }

  dispose(): void {
    this.listeners.clear();
    this.editListeners.clear();
    this.writes.dispose();
  }
}
