import { syncStoreContract } from '../../data/sync/storeContract';
import { openSyncStore, SqliteSyncStore } from '../syncStore';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn() }));

/** A fake SQLiteDatabase that records SQL and keeps rows in a Map; transactions roll back on throw. */
class FakeDatabase {
  rows = new Map<string, string>();
  sql: string[] = [];
  failOn: string | null = null;
  async execAsync(source: string) { this.sql.push(source); }
  async runAsync(source: string, params: string[]) {
    this.sql.push(source);
    if (this.failOn && params[0] === this.failOn) throw new Error('disk full');
    if (source.startsWith('INSERT OR REPLACE')) this.rows.set(params[0], params[1]);
    else if (source.startsWith('DELETE FROM records WHERE key = ?')) this.rows.delete(params[0]);
    else if (source.startsWith('DELETE FROM records WHERE key >=')) {
      for (const key of [...this.rows.keys()]) if (key >= params[0] && key < params[1]) this.rows.delete(key);
    } else throw new Error(`unexpected SQL: ${source}`);
  }
  async getFirstAsync(source: string, params: string[]) {
    this.sql.push(source);
    const value = this.rows.get(params[0]);
    return value === undefined ? null : { value };
  }
  async getAllAsync(source: string, params: string[]) {
    this.sql.push(source);
    return [...this.rows.keys()]
      .filter((key) => key >= params[0] && key < params[1])
      .sort()
      .map((key) => ({ key, value: this.rows.get(key)! }));
  }
  async withTransactionAsync(task: () => Promise<void>) {
    const snapshot = new Map(this.rows);
    try {
      await task();
    } catch (error) {
      this.rows = snapshot;
      throw error;
    }
  }
}

syncStoreContract('SqliteSyncStore', (namespace) => {
  const db = new FakeDatabase();
  const open = (ns: string) => new SqliteSyncStore(ns, async () => db as never);
  return {
    store: open(namespace),
    other: open,
    raw: async (key, text) => {
      db.rows.set(`${namespace}/${key}`, text);
    },
  };
});

describe('SqliteSyncStore', () => {
  it('prefixes keys with the namespace and wraps values as { v: 1, value }', async () => {
    const db = new FakeDatabase();
    const store = new SqliteSyncStore('a', async () => db as never);
    await store.batch([{ key: 'task/x', value: { n: 1 } }]);
    expect([...db.rows]).toEqual([['a/task/x', '{"v":1,"value":{"n":1}}']]);
  });

  it('rolls back puts when the transaction fails midway', async () => {
    const db = new FakeDatabase();
    const store = new SqliteSyncStore('a', async () => db as never);
    db.failOn = 'a/second';
    await expect(store.batch([{ key: 'first', value: 1 }, { key: 'second', value: 2 }])).rejects.toThrow('disk full');
    expect(db.rows.size).toBe(0);
  });

  it('opens the database once, creates the table, and shares the connection', async () => {
    const { openDatabaseAsync } = jest.requireMock('expo-sqlite') as { openDatabaseAsync: jest.Mock };
    const db = new FakeDatabase();
    openDatabaseAsync.mockResolvedValue(db);
    const a = openSyncStore('a');
    const b = openSyncStore('b');
    expect(openDatabaseAsync).not.toHaveBeenCalled();
    await Promise.all([a.get('x'), b.get('x')]);
    expect(openDatabaseAsync).toHaveBeenCalledTimes(1);
    expect(openDatabaseAsync).toHaveBeenCalledWith('forgor-sync.db');
    expect(db.sql[0]).toBe('CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)');
  });
});
