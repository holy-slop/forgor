import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

import type { NextcloudAccount } from '../data/account';
import { decodeRecord, decodeScanned, encodeRecord, type ScanOptions, type SyncStore } from '../data/sync/store';
import { accountNamespace } from './localMeta';

/**
 * On-device `SyncStore`: one SQLite file for the app (the local store's records live in the
 * `device` namespace). App-only: Node scripts and tests use `MemorySyncStore`.
 */
const DATABASE_NAME = 'forgor.db';
const SEPARATOR = '/';

/** The smallest string above every string starting with `prefix` (the last code unit incremented). */
function upperBound(prefix: string): string {
  let end = prefix.length;
  while (end > 0 && prefix.charCodeAt(end - 1) === 0xffff) end--;
  return end === 0 ? '\uffff' : prefix.slice(0, end - 1) + String.fromCharCode(prefix.charCodeAt(end - 1) + 1);
}

/**
 * Every read, write and transaction of the app goes through this queue: one shared connection
 * cannot interleave statements of two transactions, and a read sees every write queued before it
 * (e.g. the next runtime of an account reads after the last batch of the one before). A failed
 * task does not block the next one.
 */
let writeQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task);
  writeQueue = run.catch(() => undefined);
  return run;
}

type Database = Pick<SQLiteDatabase, 'execAsync' | 'closeAsync' | 'runAsync' | 'getAllAsync' | 'getFirstAsync' | 'withTransactionAsync'>;

let sharedDatabase: Promise<Database> | null = null;

/** Opened lazily on first use, then shared (one connection for the whole app). */
function defaultDatabase(): Promise<Database> {
  sharedDatabase ??= (async () => {
    const db = await openDatabaseAsync(DATABASE_NAME);
    try {
      await db.execAsync('CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)');
    } catch (error) {
      await db.closeAsync().catch(() => undefined);
      throw error;
    }
    return db;
  })().catch((error) => {
    sharedDatabase = null;
    throw error;
  });
  return sharedDatabase;
}

export class SqliteSyncStore implements SyncStore {
  private readonly prefix: string;

  /** @param getDatabase the opened database with its table created; defaults to the app's shared one. */
  constructor(namespace: string, private readonly getDatabase: () => Promise<Database> = defaultDatabase) {
    if (!namespace || namespace.includes(SEPARATOR)) {
      throw new Error(`Invalid sync store namespace: ${JSON.stringify(namespace)}`);
    }
    this.prefix = namespace + SEPARATOR;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const db = await this.getDatabase();
    const row = await serialized(() =>
      db.getFirstAsync<{ value: string }>('SELECT value FROM records WHERE key = ?', [this.prefix + key])
    );
    return row ? decodeRecord<T>(key, row.value) : undefined;
  }

  async scan<T>(prefix: string, options?: ScanOptions): Promise<{ key: string; value: T }[]> {
    const db = await this.getDatabase();
    const full = this.prefix + prefix;
    const rows = await serialized(() =>
      db.getAllAsync<{ key: string; value: string }>(
        'SELECT key, value FROM records WHERE key >= ? AND key < ? ORDER BY key',
        [full, upperBound(full)]
      )
    );
    const result: { key: string; value: T }[] = [];
    for (const row of rows) {
      const key = row.key.slice(this.prefix.length);
      const value = decodeScanned<T>(key, row.value, options);
      if (value !== undefined) result.push({ key, value });
    }
    return result;
  }

  async batch(puts: { key: string; value: unknown }[], deletes: string[] = []): Promise<void> {
    const encoded = puts.map((put) => [this.prefix + put.key, encodeRecord(put.value)] as const);
    const db = await this.getDatabase();
    await serialized(() =>
      db.withTransactionAsync(async () => {
        for (const [key, text] of encoded) {
          await db.runAsync('INSERT OR REPLACE INTO records (key, value) VALUES (?, ?)', [key, text]);
        }
        for (const key of deletes) await db.runAsync('DELETE FROM records WHERE key = ?', [this.prefix + key]);
      })
    );
  }

  async clear(): Promise<void> {
    const db = await this.getDatabase();
    await serialized(() => db.runAsync('DELETE FROM records WHERE key >= ? AND key < ?', [this.prefix, upperBound(this.prefix)]));
  }
}

/** A `SyncStore` namespace of the app's shared database (`device` for the local store); the database opens on first use. */
export function openSyncStore(namespace: string): SyncStore {
  return new SqliteSyncStore(namespace);
}

/** The account's sync records: its own namespace (`accountNamespace`, as its local metadata). */
export function openAccountRecords(account: Pick<NextcloudAccount, 'server' | 'loginName'>): SyncStore {
  return openSyncStore(accountNamespace(account));
}
