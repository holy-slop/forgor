import { defaultNewUid } from '../../model/tree';
import { DEVICE_NOUN } from '../deviceName';
import type { SyncStore } from '../sync/store';
import type { Timers } from '../timers';
import { WriteBehind, type WriteBatch } from '../sync/writeBehind';
import { emptyIndexes, emptyTables, live, updateIndexes } from './indexes';
import { parseRowKey, rowKey } from './rowKeys';
import { hasShape, parentOf } from './shapes';
import type { DataOf, Row, StoreState, SyncMeta, TableName, Tables, Tx } from './types';

/** Loading order: a row's owner (`parentOf`) loads before it. */
const TABLES: TableName[] = ['lists', 'tasks', 'boards', 'columns', 'cards', 'labels', 'comments', 'drafts'];

/**
 * Something wrong with what the device keeps (Sync Issues): changes that couldn't be saved yet
 * (`saving`: the write-behind retries them; it goes once a save succeeds), records kept at launch
 * that couldn't be read (`unreadable`: corrupt, of another version, or whose list, board or card is
 * gone; `discardUnreadable` deletes them), or the demo server's saved state that couldn't be read
 * and was seeded again (`reset`, the workspace's: `dismissReset` dismisses it). `message` is plain
 * copy: no titles, keys or error text.
 */
export interface StorageIssue {
  kind: 'saving' | 'unreadable' | 'reset';
  count: number;
  message: string;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const TEXT: Record<StorageIssue['kind'], (count: number) => string> = {
  saving: (count) => `Couldn't save ${plural(count, 'change', 'changes')} on this ${DEVICE_NOUN}. Retrying…`,
  unreadable: (count) => `${plural(count, 'saved item', 'saved items')} couldn't be read on this ${DEVICE_NOUN}.`,
  reset: () => 'The demo server couldn’t be restored and was reset.',
};

/** The issue of that kind with `count` records, in plain words. */
export const storageIssue = (kind: StorageIssue['kind'], count: number): StorageIssue => ({ kind, count, message: TEXT[kind](count) });

/** No storage issues: the one empty array (`storageIssues()` answers it while nothing is wrong). */
export const NO_STORAGE_ISSUES: readonly StorageIssue[] = [];

/**
 * Where the Sync Issues sheet and Home's count read the storage issues (the workspace routes the
 * device store's and the demo server's reset), and their Discard.
 */
export interface StorageIssues {
  /** What is wrong now (the same array until that changes). */
  storageIssues(): readonly StorageIssue[];
  /** Runs whenever `storageIssues()` changes; returns the undo. */
  subscribeStorage(listener: () => void): () => void;
  /** Deletes what couldn't be read; rejects, keeping it, when the device store fails. */
  discardUnreadable(): Promise<void>;
  /** Dismisses the note that the demo server was reset (`reset`; only the workspace has one). */
  dismissReset?(): void;
}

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
    return state;
  }

  newId(): string {
    this.open();
    return this.makeId();
  }
}

export class LocalStore implements StorageIssues {
  private state: StoreState = { tables: emptyTables(), index: emptyIndexes() };
  private listeners = new Set<() => void>();
  private editListeners = new Set<EditListener>();
  private readonly makeId: () => string;
  private readonly writes: WriteBehind;
  /** Keys of records that could not be read: never written or deleted (until `discardUnreadable`). */
  private readonly corrupt = new Set<string>();
  /** Records waiting to be saved after the last failed write (0 while saving works). */
  private unsaved = 0;
  private issues: readonly StorageIssue[] = NO_STORAGE_ISSUES;
  private storageListeners = new Set<() => void>();
  /** Open `hold`s, and whether a commit was left untold meanwhile. */
  private holds = 0;
  private untold = false;
  readonly timers?: Timers;

  constructor(readonly records: SyncStore, options: LocalStoreOptions = {}) {
    this.makeId = options.newId ?? defaultNewUid;
    this.timers = options.timers;
    this.writes = new WriteBehind(records, {
      build: (tokens) => this.buildBatch(tokens),
      onFailure: (error) => {
        // A record kept unreadable is never written: a row made under its key doesn't wait to be saved.
        const waiting = this.writes.waitingTokens().filter((token) => !this.corrupt.has(token)).length;
        this.unsaved = error === undefined ? 0 : Math.max(1, waiting);
        this.updateIssues();
      },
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

  /**
   * Holds back the `subscribe` listeners (the screens, through the sessions) until the returned
   * release runs: commits still change the state and run the edit listeners, and the last release
   * tells the listeners once if anything changed meanwhile. The demo's seeding runs under it, so
   * the screens never show a half-made state. Calling a release again does nothing.
   */
  hold(): () => void {
    this.holds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.holds > 0 || !this.untold) return;
      this.untold = false;
      this.notify(true);
    };
  }

  /**
   * Tells the `subscribe` listeners as a commit would, changing nothing: now, or when the `hold`
   * ends. A session's own state the sync engine changed (a notice) reaches its screen this way, so
   * a hold covers it too. The edit listeners don't run.
   */
  touch(): void {
    this.notify(true);
  }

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
        for (const [table, ids] of tx.changed) for (const id of ids) this.writes.mark(rowKey(table, id));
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
    const held = this.holds > 0;
    if (held) this.untold = true;
    const all: (() => void)[] = held ? [] : [...this.listeners];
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

  /** What is wrong with the device's storage now (the same array until that changes). */
  storageIssues = (): readonly StorageIssue[] => this.issues;

  /** Runs whenever `storageIssues()` changes. */
  subscribeStorage = (listener: () => void): (() => void) => {
    this.storageListeners.add(listener);
    return () => {
      this.storageListeners.delete(listener);
    };
  };

  /**
   * Deletes the records kept at launch because they couldn't be read (the Sync Issues sheet's
   * Discard). A row made here since under one of their keys is saved afterwards. Rejects, keeping
   * them, when the device store fails.
   */
  async discardUnreadable(): Promise<void> {
    const keys = [...this.corrupt];
    if (!keys.length) return;
    await this.records.batch([], keys);
    for (const key of keys) {
      this.corrupt.delete(key);
      const { table, id } = parseRowKey(key);
      const rows = this.state.tables[table] as ReadonlyMap<string, Row<unknown>> | undefined;
      if (rows?.has(id)) this.writes.mark(key);
    }
    this.updateIssues();
  }

  private updateIssues(): void {
    const next: StorageIssue[] = [];
    if (this.unsaved > 0) next.push(storageIssue('saving', this.unsaved));
    if (this.corrupt.size > 0) next.push(storageIssue('unreadable', this.corrupt.size));
    const prev = this.issues;
    if (next.length === prev.length && next.every((issue, i) => issue.kind === prev[i].kind && issue.count === prev[i].count)) return;
    this.issues = next.length ? next : NO_STORAGE_ISSUES;
    // Background callers (a write's outcome): one listener's error doesn't stop the others.
    for (const listener of [...this.storageListeners]) {
      try {
        listener();
      } catch {
        // ignored
      }
    }
  }

  private buildBatch(tokens: readonly string[]): WriteBatch {
    const puts: { key: string; value: unknown }[] = [];
    const deletes: string[] = [];
    for (const token of tokens) {
      if (this.corrupt.has(token)) continue;
      const { table, id } = parseRowKey(token);
      const row = (this.state.tables[table] as ReadonlyMap<string, Row<unknown>>).get(id);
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
      const prefix = rowKey(table, '');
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
    this.state = next;
    this.updateIssues();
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
    this.storageListeners.clear();
    this.writes.dispose();
  }
}
