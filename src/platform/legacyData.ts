import { deleteDatabaseAsync } from 'expo-sqlite';

import { DEVICE_NAMESPACE, metaStorage } from './localMeta';

/** The offline-sync branch's records file: never read (nothing is imported); deleted at launch. */
const LEGACY_RECORDS = 'forgor-sync.db';
/** Set in the device namespace once the metadata of earlier versions is gone. */
const CLEARED = `${DEVICE_NAMESPACE}/legacy-cleared`;

/**
 * Removes what earlier versions kept on the device (nothing is imported): the records file
 * `forgor-sync.db` if present, and, once, every key of `forgor-local-meta.db` outside the device
 * namespace (groups, smart lists and preferences keyed by list URL and Deck id).
 */
export async function removeLegacyData(): Promise<void> {
  // Rejects when the file is missing (every launch after the first): nothing to remove then.
  await deleteDatabaseAsync(LEGACY_RECORDS).catch(() => undefined);
  const storage = metaStorage();
  if ((await storage.getItemAsync(CLEARED)) !== null) return;
  const old = (await storage.getAllKeysAsync()).filter((key) => !key.startsWith(DEVICE_NAMESPACE + '/'));
  if (old.length) await storage.multiRemove(old);
  await storage.setItemAsync(CLEARED, '1');
}
