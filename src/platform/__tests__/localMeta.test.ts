import { createDeviceMeta, SqliteKeyValueStore } from '../localMeta';

/** In-memory stand-in for expo-sqlite's SQLiteStorage (one instance = one database file). */
jest.mock('expo-sqlite/kv-store', () => {
  class FakeSQLiteStorage {
    static opened: string[] = [];
    readonly rows = new Map<string, string>();
    readonly databaseName: string;
    constructor(name: string) {
      this.databaseName = name;
      FakeSQLiteStorage.opened.push(name);
    }
    async getItemAsync(key: string) { return this.rows.get(key) ?? null; }
    async setItemAsync(key: string, value: string) { this.rows.set(key, value); }
    async removeItemAsync(key: string) { return this.rows.delete(key); }
    async getAllKeysAsync() { return [...this.rows.keys()]; }
    async multiRemove(keys: string[]) { keys.forEach((key) => this.rows.delete(key)); }
  }
  return { SQLiteStorage: FakeSQLiteStorage };
});

type Fake = { rows: Map<string, string>; databaseName: string };
const { SQLiteStorage } = jest.requireMock('expo-sqlite/kv-store') as {
  SQLiteStorage: { new (name: string): Fake; opened: string[] };
};

describe('SqliteKeyValueStore', () => {
  it('reads, writes and removes values under its namespace only', async () => {
    const db = new SQLiteStorage('test.db');
    const a = new SqliteKeyValueStore('a', db as never);
    const b = new SqliteKeyValueStore('b', db as never);
    await a.set('groups', '1');
    await b.set('groups', '2');
    expect(await a.get('groups')).toBe('1');
    expect(await b.get('groups')).toBe('2');
    expect(await a.get('missing')).toBeNull();
    expect([...db.rows.keys()].sort()).toEqual(['a/groups', 'b/groups']);
    await a.remove('groups');
    expect(await a.get('groups')).toBeNull();
    expect(await b.get('groups')).toBe('2');
  });

  it('clears only its own namespace, also when another namespace shares its prefix', async () => {
    const db = new SQLiteStorage('test.db');
    const a = new SqliteKeyValueStore('a', db as never);
    const ab = new SqliteKeyValueStore('ab', db as never);
    await a.set('x', '1');
    await a.set('sections:https://h/l/', '2');
    await ab.set('x', '3');
    await a.clear();
    expect([...db.rows.keys()]).toEqual(['ab/x']);
  });

  it('rejects a namespace that could overlap with another one', () => {
    expect(() => new SqliteKeyValueStore('a/b', new SQLiteStorage('t.db') as never)).toThrow();
    expect(() => new SqliteKeyValueStore('', new SQLiteStorage('t.db') as never)).toThrow();
  });

  it('propagates storage failures to the caller', async () => {
    const db = new SQLiteStorage('test.db') as Fake & { getItemAsync: () => Promise<never> };
    db.getItemAsync = () => Promise.reject(new Error('disk I/O error'));
    await expect(new SqliteKeyValueStore('a', db as never).get('k')).rejects.toThrow('disk I/O error');
  });
});

describe('createDeviceMeta', () => {
  it('keeps the device’s metadata under the device namespace', async () => {
    const db = new SQLiteStorage('shared.db');
    await createDeviceMeta(db as never).setGroups([{ id: 'g', name: 'Home', listIds: [] }]);
    expect(await createDeviceMeta(db as never).getGroups()).toHaveLength(1);
    expect([...db.rows.keys()]).toEqual(['device/groups']);
  });
});
