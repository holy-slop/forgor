import { authHeader, type NextcloudAccount } from './account';
import { AccountStore } from './accountStore';
import { createCalDav } from './caldav';
import { createDeckClient, DeckDueItemsSource, type DeckBoardController } from './deck';
import { AuthError } from './errors';
import { errorCategory } from './errorText';
import type { KeyValueStore, LocalMeta } from './local';
import { sessionAction, WriteSession } from './session';
import { ConflictCenter } from './sync/conflicts';
import type { Connectivity } from './sync/connectivity';
import { ClosableSyncStore, type SyncStore } from './sync/store';

/**
 * `pending` is all unsaved work; `kept` the part of it that is kept titles (FX6), which never
 * sync: they are only copied or discarded, so they are named apart.
 */
export function expiryMessage(pending: number, kept = 0) {
  const syncing = pending - kept;
  const sync = syncing > 0
    ? `${syncing} change${syncing === 1 ? '' : 's'} will sync after you sign in to this account.`
    : 'Sign in again to continue syncing.';
  if (kept <= 0) return sync;
  return kept === 1
    ? `${sync} 1 unsaved title is kept on this device for copying; it won’t sync.`
    : `${sync} ${kept} unsaved titles are kept on this device for copying; they won’t sync.`;
}

/** What a mounted account keeps on the device, how it sees the network, and where it logs. */
export interface AccountStorage {
  local: KeyValueStore;
  meta: LocalMeta;
  /**
   * The account's sync records (on the device: SQLite, `openSyncStore`): unsent work, conflicts and
   * the cache for an offline start. Absent: nothing outlives the runtime.
   */
  records?: SyncStore;
  /** The runtime owns it: disposed with the runtime. */
  connectivity?: Connectivity & { dispose?(): void };
  /** Never receives task contents, credentials, URLs or raw error messages (also the account store's). */
  log?: (message: string) => void;
}

/**
 * One mounted account. Only storage outlives sign-out; Discard (`discard`) clears the account's
 * records, a same-account sign-in (`resume`, or a new runtime over the same records) keeps them.
 * Call `hydrate()` once at start: the account shows from its records before any request.
 */
export class AccountRuntime {
  readonly controllers = new Map<number, DeckBoardController>();
  readonly store: AccountStore;
  readonly lists;
  readonly deck;
  readonly meta: LocalMeta;
  private readonly session: WriteSession;
  /** The account's records as this runtime writes them: closed by `dispose`. */
  private readonly records: ClosableSyncStore | undefined;
  private disposed = false;

  constructor(
    private credentials: NextcloudAccount,
    private readonly storage: AccountStorage,
    expire: () => void,
    private readonly send: typeof fetch = globalThis.fetch,
  ) {
    this.session = new WriteSession(expire);
    const account = { ...credentials, request: this.request, session: this.session };
    const { todos, lists } = createCalDav(account);
    this.lists = lists;
    this.meta = storage.meta;
    this.deck = createDeckClient(account);
    const records = storage.records && new ClosableSyncStore(storage.records);
    this.records = records;
    this.store = new AccountStore({
      session: this.session,
      local: storage.local,
      todos,
      lists,
      dueItems: new DeckDueItemsSource(this.deck),
      records,
      conflicts: records && new ConflictCenter(records),
      connectivity: storage.connectivity,
      log: storage.log,
    });
  }

  /** Restores the account from its records (`AccountStore.hydrate`). Never rejects. */
  hydrate(): Promise<void> {
    return this.store.hydrate();
  }

  pendingCount() {
    let count = this.store.pendingCount();
    for (const board of this.controllers.values()) count += board.getSnapshot().pending;
    return count;
  }

  /** Kept titles (part of `pendingCount`): never synced, only copied or discarded. */
  keptCount() {
    return this.store.keptCount();
  }

  private request: typeof fetch = async (input, init) => {
    if (this.session.blocked) throw new AuthError();
    const generation = this.session.generation;
    const headers = new Headers(init?.headers);
    headers.set('Authorization', authHeader(this.credentials));
    try {
      const response = await this.send(input, { ...init, headers, signal: this.session.signal });
      if (response.status === 401) throw new AuthError();
      return response;
    } catch (error) {
      if (sessionAction(error) !== 'sign-in') throw error;
      this.session.rejectLogin(generation);
      throw new AuthError();
    }
  };

  resume(account: NextcloudAccount): boolean {
    if (this.credentials.server !== account.server || this.credentials.loginName !== account.loginName ||
        !this.session.renew()) return false;
    this.credentials = { ...account };
    this.store.resumeWrites();
    return true;
  }

  /**
   * Discard (sign-out or switching accounts): stops everything, runs `cleanup`, then clears the
   * account's records. Rejects when they couldn't be cleared: `clearRecords` tries again.
   */
  async discard(cleanup: () => Promise<void>) {
    this.session.stop();
    try {
      await cleanup();
    } finally {
      this.dispose();
    }
    await this.clearRecords();
  }

  /** Clears the account's records (after `dispose`: nothing writes them back). Rejects on a store failure. */
  async clearRecords(): Promise<void> {
    try {
      await this.storage.records?.clear();
    } catch (err) {
      this.storage.log?.(`clearing the account's records failed: ${errorCategory(err)}`);
      throw err;
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.session.stop();
    this.records?.close();
    this.store.dispose();
    this.controllers.clear();
    this.storage.connectivity?.dispose?.();
  }
}
