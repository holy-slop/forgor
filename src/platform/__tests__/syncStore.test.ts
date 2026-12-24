import { syncStoreContract } from '../../data/sync/__tests__/helpers/storeContract';
import { openSyncStore, SqliteSyncStore } from '../syncStore';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn() }));

/** A fake SQLiteDatabase that records SQL and keeps rows in a Map; transactions roll back on throw. */
class FakeDatabase {
  rows = new Map<string, string>();
  sql: string[] = [];
  failOn: string | null = null;
  failCreate = false;
  closed = false;
  busy = false;
  delay = 0;
  async execAsync(source: string) {
    this.sql.push(source);
    if (this.failCreate) throw new Error('no space');
  }
  async closeAsync() { this.closed = true; }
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
    if (this.busy) throw new Error('nested BEGIN');
    this.busy = true;
    const snapshot = new Map(this.rows);
    try {
      await new Promise((resolve) => setTimeout(resolve, this.delay));
      await task();
    } catch (error) {
      this.rows = snapshot;
      throw error;
    } finally {
      this.busy = false;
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
  it('rejects an invalid namespace', () => {
    expect(() => new SqliteSyncStore('', async () => ({}) as never)).toThrow();
    expect(() => new SqliteSyncStore('a/b', async () => ({}) as never)).toThrow();
  });

  it('serialises overlapping batches from different stores, in order', async () => {
    const db = new FakeDatabase();
    db.delay = 5;
    const a = new SqliteSyncStore('a', async () => db as never);
    const b = new SqliteSyncStore('b', async () => db as never);
    await Promise.all([a.batch([{ key: 'k', value: 1 }]), b.batch([{ key: 'k', value: 2 }]), a.batch([{ key: 'k', value: 3 }])]);
    expect(await a.get('k')).toBe(3);
    expect(await b.get('k')).toBe(2);
  });

  it('reads wait for the writes queued before them, also from another store of the namespace (C7)', async () => {
    const db = new FakeDatabase();
    db.delay = 5;
    const old = new SqliteSyncStore('a', async () => db as never);
    const fresh = new SqliteSyncStore('a', async () => db as never); // the next runtime of the account
    const write = old.batch([{ key: 'task/x', value: 1 }]);
    const [one, all] = await Promise.all([fresh.get('task/x'), fresh.scan('task/'), write]);
    expect(one).toBe(1);
    expect(all).toEqual([{ key: 'task/x', value: 1 }]);
    const cleared = old.clear();
    expect(await fresh.get('task/x')).toBeUndefined();
    await cleared;
  });

  it('does not let a failing batch block the next one', async () => {
    const db = new FakeDatabase();
    const store = new SqliteSyncStore('a', async () => db as never);
    db.failOn = 'a/bad';
    const failing = store.batch([{ key: 'bad', value: 1 }]);
    const next = store.batch([{ key: 'good', value: 2 }]);
    await expect(failing).rejects.toThrow('disk full');
    await next;
    expect(await store.get('good')).toBe(2);
  });

  it('closes the database when creating the table fails, and retries the next time', async () => {
    const bad = new FakeDatabase();
    bad.failCreate = true;
    let store!: ReturnType<typeof openSyncStore>;
    jest.isolateModules(() => {
      const { openDatabaseAsync } = jest.requireMock('expo-sqlite') as { openDatabaseAsync: jest.Mock };
      openDatabaseAsync.mockResolvedValueOnce(bad).mockResolvedValueOnce(new FakeDatabase());
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      store = (require('../syncStore') as typeof import('../syncStore')).openSyncStore('a');
    });
    await expect(store.get('x')).rejects.toThrow('no space');
    expect(bad.closed).toBe(true);
    expect(await store.get('x')).toBeUndefined();
  });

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
    openDatabaseAsync.mockReset();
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
