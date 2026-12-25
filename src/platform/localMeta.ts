import { SQLiteStorage } from 'expo-sqlite/kv-store';

import type { NextcloudAccount } from '../data/account';
import { type KeyValueStore, LocalMeta, MemoryKeyValueStore } from '../data/local';

/**
 * On-device storage for `LocalMeta` (list groups, smart lists, list/board preferences,
 * icon fallbacks): expo-sqlite's key-value store, which is part of Expo Go.
 *
 * App-only: the Node scripts never import this file (they use `MemoryKeyValueStore`).
 */

/** One SQLite file holds every account's metadata; each account has its own key namespace. */
const DATABASE_NAME = 'forgor-local-meta.db';

/** Separates the namespace from `LocalMeta`'s own keys (`groups`, `list:<url>`, …). */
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
   * @param namespace non-empty and without `/`, so no namespace's keys can overlap another's
   *   (use `accountNamespace`).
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

/**
 * The namespace for an account's metadata: the same server and login name always give the same
 * namespace (signing in again finds the metadata again); the app password is not part of it.
 * Both parts are URI-encoded, so the result never contains the `/` separator.
 */
export function accountNamespace(account: Pick<NextcloudAccount, 'server' | 'loginName'>): string {
  return `account:${encodeURIComponent(account.server)}:${encodeURIComponent(account.loginName)}`;
}

/** The device's `LocalMeta`: one for the app, whatever account is connected (`DEVICE_NAMESPACE`). */
export function createDeviceMeta(storage?: Storage): LocalMeta {
  return new LocalMeta(new SqliteKeyValueStore(DEVICE_NAMESPACE, storage));
}

/**
 * The app's wiring point for `LocalMeta`: create one per session and hand it to the screens.
 * - a Nextcloud account: persisted in SQLite under the account's namespace;
 * - `null` (demo mode): in memory, so leaving the demo forgets it like the demo's tasks.
 */
export function createLocalMeta(account: Pick<NextcloudAccount, 'server' | 'loginName'> | null): LocalMeta {
  return new LocalMeta(account ? new SqliteKeyValueStore(accountNamespace(account)) : new MemoryKeyValueStore());
}

/**
 * Everything the signed-in tree keeps on the device for one account, in one SQLite namespace:
 * `local` backs `AccountStore`'s persisted move records (too large for SecureStore) and `meta` is
 * the `LocalMeta` over the same store (their key names never overlap). `null` (demo mode) gives
 * memory stores, so leaving the demo forgets them.
 */
export function createAccountStorage(
  account: Pick<NextcloudAccount, 'server' | 'loginName'> | null,
  storage?: Storage
): { local: KeyValueStore; meta: LocalMeta } {
  const local = account ? new SqliteKeyValueStore(accountNamespace(account), storage) : new MemoryKeyValueStore();
  return { local, meta: new LocalMeta(local) };
}
