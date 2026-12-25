import { removeLegacyData } from '../legacyData';
import { createDeviceMeta } from '../localMeta';

jest.mock('expo-sqlite', () => ({ deleteDatabaseAsync: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => {
  class FakeSQLiteStorage {
    static last: FakeSQLiteStorage;
    readonly rows = new Map<string, string>();
    readonly databaseName: string;
    constructor(file: string) {
      this.databaseName = file;
      FakeSQLiteStorage.last = this;
    }
    async getItemAsync(key: string) { return this.rows.get(key) ?? null; }
    async setItemAsync(key: string, value: string) { this.rows.set(key, value); }
    async removeItemAsync(key: string) { return this.rows.delete(key); }
    async getAllKeysAsync() { return [...this.rows.keys()]; }
    async multiRemove(keys: string[]) { keys.forEach((key) => this.rows.delete(key)); }
  }
  return { SQLiteStorage: FakeSQLiteStorage };
});

const { deleteDatabaseAsync } = jest.requireMock('expo-sqlite') as { deleteDatabaseAsync: jest.Mock };
const kv = jest.requireMock('expo-sqlite/kv-store') as { SQLiteStorage: { last: { databaseName: string; rows: Map<string, string> } } };

test('deletes the old records file and clears the old metadata once, keeping the device namespace', async () => {
  const meta = createDeviceMeta();
  const { rows, databaseName } = kv.SQLiteStorage.last;
  expect(databaseName).toBe('forgor-local-meta.db');
  rows.set('account:x:y/groups', '[]');
  rows.set('account:x:y/board:4', '{}');
  await meta.setGroups([{ id: 'g', name: 'Home', listUrls: [] }]);
  deleteDatabaseAsync.mockResolvedValueOnce(undefined);
  await removeLegacyData();
  expect(deleteDatabaseAsync).toHaveBeenCalledWith('forgor-sync.db');
  expect([...rows.keys()].sort()).toEqual(['device/groups', 'device/legacy-cleared']);
  // Later launches: the file is gone (the delete rejects) and nothing else is cleared.
  rows.set('account:x:y/groups', '[]');
  deleteDatabaseAsync.mockRejectedValueOnce(new Error('Database not found'));
  await expect(removeLegacyData()).resolves.toBeUndefined();
  expect(rows.has('account:x:y/groups')).toBe(true);
  expect(await meta.getGroups()).toEqual([{ id: 'g', name: 'Home', listUrls: [] }]);
});
