import { LocalMeta } from '../../data/local';
import { accountNamespace, createAccountStorage, createLocalMeta, SqliteKeyValueStore } from '../localMeta';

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

const alice = { server: 'https://cloud.example.com/nc', loginName: 'alice', appPassword: 'secret' };
const bob = { ...alice, loginName: 'bob/x' };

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

describe('accountNamespace', () => {
  it('is stable per account and differs between accounts', () => {
    const rotated = { ...alice, appPassword: 'rotated' };
    expect(accountNamespace(alice)).toBe(accountNamespace(rotated));
    expect(accountNamespace(alice)).not.toBe(accountNamespace(bob));
    expect(accountNamespace(alice)).not.toBe(accountNamespace({ ...alice, server: 'https://other.example.com' }));
  });

  it('never contains the key separator', () => {
    expect(accountNamespace(bob)).not.toContain('/');
    expect(accountNamespace(alice)).not.toContain('/');
  });
});

describe('createLocalMeta', () => {
  it('persists an account’s metadata in one shared SQLite database, isolated per account', async () => {
    const first = createLocalMeta(alice);
    await first.setGroups([{ id: 'g', name: 'Home', listUrls: ['/l/'] }]);
    expect(await createLocalMeta(alice).getGroups()).toEqual([{ id: 'g', name: 'Home', listUrls: ['/l/'] }]);
    expect(await createLocalMeta(bob).getGroups()).toEqual([]);
    expect(new Set(SQLiteStorage.opened.filter((name) => name !== 'test.db' && name !== 't.db')).size).toBe(1);
  });

  it('keeps demo metadata in memory, so leaving the demo forgets it', async () => {
    const demo = createLocalMeta(null);
    expect(demo).toBeInstanceOf(LocalMeta);
    await demo.setGroups([{ id: 'g', name: 'Demo', listUrls: [] }]);
    expect(await demo.getGroups()).toHaveLength(1);
    expect(await createLocalMeta(null).getGroups()).toEqual([]);
  });
});

describe('createAccountStorage', () => {
  const record = 'transfer.v1.' + JSON.stringify(['/l1/', 'uid', '/l2/']);

  it('keeps move records and metadata in the same account namespace, isolated per account', async () => {
    const db = new SQLiteStorage('shared.db');
    const first = createAccountStorage(alice, db as never);
    await first.local.set(record, '{"uids":["uid"]}');
    await first.meta.setGroups([{ id: 'g', name: 'Home', listUrls: [] }]);
    const again = createAccountStorage(alice, db as never);
    expect(await again.local.get(record)).toBe('{"uids":["uid"]}');
    expect(await again.meta.getGroups()).toHaveLength(1);
    expect(await createAccountStorage(bob, db as never).local.get(record)).toBeNull();
    expect([...db.rows.keys()].every((key) => key.startsWith(accountNamespace(alice) + '/'))).toBe(true);
  });

  it('uses memory in demo mode', async () => {
    const demo = createAccountStorage(null);
    await demo.local.set(record, 'x');
    expect(await demo.local.get(record)).toBe('x');
    expect(await createAccountStorage(null).local.get(record)).toBeNull();
  });
});
