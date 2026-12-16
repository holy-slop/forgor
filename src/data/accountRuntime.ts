import { authHeader, type NextcloudAccount } from './account';
import { AccountStore } from './accountStore';
import { createCalDav } from './caldav';
import { createDeckClient, DeckDueItemsSource, type DeckBoardController } from './deck';
import { AuthError } from './errors';
import type { KeyValueStore, LocalMeta } from './local';
import { sessionAction, WriteSession } from './session';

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

/** One mounted account. Only storage outlives sign-out. */
export class AccountRuntime {
  readonly controllers = new Map<number, DeckBoardController>();
  readonly store: AccountStore;
  readonly lists;
  readonly deck;
  readonly meta: LocalMeta;
  private readonly session: WriteSession;

  constructor(
    private credentials: NextcloudAccount,
    storage: { local: KeyValueStore; meta: LocalMeta },
    expire: () => void,
    private readonly send: typeof fetch = globalThis.fetch,
  ) {
    this.session = new WriteSession(expire);
    const account = { ...credentials, request: this.request, session: this.session };
    const { todos, lists } = createCalDav(account);
    this.lists = lists;
    this.meta = storage.meta;
    this.deck = createDeckClient(account);
    this.store = new AccountStore({ session: this.session, local: storage.local, todos, lists, dueItems: new DeckDueItemsSource(this.deck) });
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

  async discard(cleanup: () => Promise<void>) {
    this.session.stop();
    try {
      await cleanup();
    } finally {
      this.dispose();
    }
  }

  dispose() {
    this.session.stop();
    this.store.dispose();
    this.controllers.clear();
  }
}
