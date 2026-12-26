import { SQLiteStorage } from 'expo-sqlite/kv-store';

import { type KeyValueStore, LocalMeta } from '../data/local';

/**
 * On-device storage for `LocalMeta` (list groups, smart lists, list/board preferences,
 * icon fallbacks): expo-sqlite's key-value store, which is part of Expo Go.
 *
 * App-only: the Node scripts never import this file (they use `MemoryKeyValueStore`).
 */

/** One SQLite file holds the metadata, under key namespaces (the device's is `DEVICE_NAMESPACE`). */
const DATABASE_NAME = 'forgor-local-meta.db';

/** Separates the namespace from `LocalMeta`'s own keys (`groups`, `list:<listId>`, …). */
const SEPARATOR = '/';

type Storage = Pick<SQLiteStorage, 'getItemAsync' | 'setItemAsync' | 'removeItemAsync' | 'getAllKeysAsync' | 'multiRemove'>;

let sharedStorage: Storage | null = null;

/** The namespace of the device's own metadata (groups, smart lists, preferences, recent tags). */
export const DEVICE_NAMESPACE = 'device';

/** The app's metadata database: opened lazily on first use, then shared (one connection for the whole app). */
export function metaStorage(): Storage {
  sharedStorage ??= new SQLiteStorage(DATABASE_NAME);
  return sharedStorage;
}

/** A `KeyValueStore` over expo-sqlite's kv-store, scoped to one namespace (one account). */
export class SqliteKeyValueStore implements KeyValueStore {
  private readonly prefix: string;

  /**
   * @param namespace non-empty and without `/`, so no namespace's keys can overlap another's.
   * @param storage the expo-sqlite store; defaults to the app's shared database.
   */
  constructor(namespace: string, private readonly storage: Storage = metaStorage()) {
    if (!namespace || namespace.includes(SEPARATOR)) {
      throw new Error(`Invalid key-value namespace: ${JSON.stringify(namespace)}`);
    }
    this.prefix = namespace + SEPARATOR;
  }

  get(key: string): Promise<string | null> {
    return this.storage.getItemAsync(this.prefix + key);
  }

  set(key: string, value: string): Promise<void> {
    return this.storage.setItemAsync(this.prefix + key, value);
  }

  async remove(key: string): Promise<void> {
    await this.storage.removeItemAsync(this.prefix + key);
  }

  /** Remove every key of this namespace (e.g. when the user chooses to erase an account's data). */
  async clear(): Promise<void> {
    const keys = (await this.storage.getAllKeysAsync()).filter((key) => key.startsWith(this.prefix));
    if (keys.length > 0) await this.storage.multiRemove(keys);
  }
}

/** The device's `LocalMeta`: one for the app, whatever account is connected (`DEVICE_NAMESPACE`). */
export function createDeviceMeta(storage?: Storage): LocalMeta {
  return new LocalMeta(new SqliteKeyValueStore(DEVICE_NAMESPACE, storage));
}
