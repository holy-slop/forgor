import { useEffect, useState } from 'react';

import { authHeader } from './data/account';
import { connectNextcloud } from './data/backends/nextcloud';
import { revokeAppPassword } from './data/loginFlow';
import { Workspace } from './data/workspace';
import { browserLogin } from './features/auth/browserLogin';
import { forgetAccount, loadStoredAccount, storeAccount } from './platform/accountStorage';
import { networkConnectivity } from './platform/connectivity';
import { removeLegacyData } from './platform/legacyData';
import { createDeviceMeta } from './platform/localMeta';
import { openSyncStore } from './platform/syncStore';
import type { AccountPlatform, DeviceStorage, RootProps } from './rootProps';

const openDevice = (): DeviceStorage => ({ records: openSyncStore('device'), meta: createDeviceMeta() });

/** On the phone: SecureStore (`nextcloud.account.v1`), the browser login, and Nextcloud with Deck probed. */
export const PHONE_ACCOUNT: AccountPlatform = {
  storage: { load: loadStoredAccount, store: storeAccount, forget: forgetAccount },
  login: (server, lifetime) => browserLogin(server, lifetime),
  revoke: (account) => revokeAppPassword(account, authHeader(account)),
  makeAdapter: connectNextcloud,
};

/**
 * Opens the workspace on the device's own store: first the data of earlier versions goes
 * (`removeLegacyData`), then every saved row and the device metadata load. `launch` numbers the opened
 * workspaces; `failed` is a store that can't be read, and `retry` opens it again.
 */
export function useWorkspaceLaunch({ device = openDevice, clearLegacy = removeLegacyData }: Pick<RootProps, 'device' | 'clearLegacy'>) {
  // Each opened workspace gets its own `Device` (keyed by `launch`), so its account connection is never another workspace's.
  const [{ workspace, launch }, setOpened] = useState<{ workspace?: Workspace; launch: number }>({ launch: 0 });
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    let opened: Workspace | undefined;
    const connectivity = networkConnectivity();
    void (async () => {
      // The old files are best effort: a failure to remove them never blocks the launch.
      await clearLegacy().catch(() => undefined);
      if (!live) return;
      opened = new Workspace({ ...device(), connectivity });
      try {
        await opened.start();
        const ready = opened;
        if (live) setOpened(({ launch }) => ({ workspace: ready, launch: launch + 1 }));
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
      connectivity.dispose();
      // What was changed is still stored before the store lets go.
      const closing = opened;
      if (closing) void closing.persisted().then(() => closing.dispose());
    };
  }, [device, clearLegacy, attempt]);

  return { workspace, launch, failed, retry: () => { setFailed(false); setAttempt(n => n + 1); } };
}
