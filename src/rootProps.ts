/** What both platforms' `Root` take; apart, since an import of `./Root` from `Root.android.tsx` is itself. */
import type { NextcloudAccount } from './data/account';
import type { AccountStorage } from './data/account/connection';
import type { BackendAdapter } from './data/backends/types';
import type { LocalMeta } from './data/local';
import type { SyncStore } from './data/sync/store';

/** Where the device keeps everything: the records (`forgor.db`, namespace `device`) and the device metadata. */
export interface DeviceStorage {
  records: SyncStore;
  meta: LocalMeta;
}

/** The account's platform pieces: where the account is kept, Login Flow v2, revoking, and the adapter. */
export interface AccountPlatform {
  storage: AccountStorage;
  login: (server: string, lifetime?: AbortSignal) => Promise<NextcloudAccount>;
  revoke: (account: NextcloudAccount) => Promise<void>;
  makeAdapter: (account: NextcloudAccount) => Promise<BackendAdapter>;
}

export interface RootProps {
  device?: () => DeviceStorage;
  clearLegacy?: () => Promise<void>;
  account?: AccountPlatform;
}
