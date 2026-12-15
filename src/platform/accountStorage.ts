import * as SecureStore from 'expo-secure-store';

import type { NextcloudAccount } from '../data/account';

/**
 * The signed-in account (server, login name, app password) in the iOS Keychain via
 * expo-secure-store. AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: never synced to iCloud or restored
 * to another device; readable after the first unlock (enough for foreground use).
 */
const KEY = 'nextcloud.account.v1';
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export async function loadStoredAccount(): Promise<NextcloudAccount | null> {
  const raw = await SecureStore.getItemAsync(KEY, OPTIONS);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as NextcloudAccount;
    return parsed.server && parsed.loginName && parsed.appPassword ? parsed : null;
  } catch {
    return null;
  }
}

export async function storeAccount(account: NextcloudAccount): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(account), OPTIONS);
}

export async function forgetAccount(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY, OPTIONS);
}
