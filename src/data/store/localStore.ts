import { defaultNewUid } from '../../model/tree';
import type { SyncStore } from '../sync/store';
import type { Timers } from '../sync/writeBehind';
import { emptyIndexes, emptyTables, live, updateIndexes } from './indexes';
import type { DataOf, Row, StoreState, SyncMeta, TableName, Tables, Tx } from './types';

export interface LocalStoreOptions {
  timers?: Timers;
  newId?: () => string;
}

class Transaction implements Tx {
  private tables: Record<string, ReadonlyMap<string, Row<unknown>>>;
  private copied = new Set<string>();
  readonly changed = new Map<TableName, Set<string>>();
  private cached?: StoreState;

  constructor(private readonly base: StoreState, private readonly makeId: () => string) {
    this.tables = { ...base.tables };
  }

  private mark(table: TableName, id: string): Map<string, Row<unknown>> {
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
    return live(this.tables[table].get(id)) as Row<DataOf<K>> | undefined;
  }

  put<K extends TableName>(table: K, id: string, data: DataOf<K>): void {
    const rows = this.mark(table, id);
    const prev = rows.get(id);
    const row: Row<unknown> = { data };
    if (prev?.sync) row.sync = prev.sync;
    if (prev?.origin !== undefined) row.origin = prev.origin;
    rows.set(id, row);
  }

  remove(table: TableName, id: string, reason: 'user' | 'clear' = 'user'): void {
    const prev = this.tables[table].get(id);
    if (!prev || prev.sync?.deleted) return;
    const rows = this.mark(table, id);
    if (prev.sync) rows.set(id, { ...prev, sync: { ...prev.sync, deleted: { reason } } });
    else rows.delete(id);
  }

  setSync(table: TableName, id: string, sync: SyncMeta | undefined): void {
    const prev = this.tables[table].get(id);
    if (!prev) return;
    const rows = this.mark(table, id);
    const row: Row<unknown> = { data: prev.data };
    if (sync) row.sync = sync;
    if (prev.origin !== undefined) row.origin = prev.origin;
    rows.set(id, row);
  }

  state(): StoreState {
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
    return this.makeId();
  }
}

export class LocalStore {
  private state: StoreState = { tables: emptyTables(), index: emptyIndexes() };
  private listeners = new Set<() => void>();
  private readonly makeId: () => string;
  readonly timers?: Timers;

  constructor(readonly records: SyncStore, options: LocalStoreOptions = {}) {
    this.makeId = options.newId ?? defaultNewUid;
    this.timers = options.timers;
  }

  getState = (): StoreState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  transact<T>(fn: (tx: Tx) => T): T {
    const tx = new Transaction(this.state, this.makeId);
    return this.run(tx, () => fn(tx));
  }

  /** Internal: replaces a row's sync metadata. */
  setSync(table: TableName, id: string, sync: SyncMeta | undefined): void {
    const tx = new Transaction(this.state, this.makeId);
    this.run(tx, () => tx.setSync(table, id, sync));
  }

  private run<T>(tx: Transaction, fn: () => T): T {
    const result = fn();
    if (tx.changed.size > 0) {
      this.state = tx.state();
      for (const listener of [...this.listeners]) listener();
    }
    return result;
  }

  newId(): string {
    return this.makeId();
  }

  async hydrate(): Promise<void> {
    // Task 3
  }

  async persisted(): Promise<void> {
    // Task 3
  }

  dispose(): void {
    this.listeners.clear();
  }
}
