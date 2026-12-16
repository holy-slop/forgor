import { authHeader, type NextcloudAccount } from './account';
import { AccountStore } from './accountStore';
import { createCalDav } from './caldav';
import { createDeckClient, DeckDueItemsSource, type DeckBoardController } from './deck';
import { AuthError } from './errors';
import type { KeyValueStore, LocalMeta } from './local';
import { sessionAction, WriteSession } from './session';

export function expiryMessage(pending: number) {
  return pending
    ? `${pending} change${pending === 1 ? '' : 's'} will sync after you sign in to this account.`
    : 'Sign in again to continue syncing.';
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
