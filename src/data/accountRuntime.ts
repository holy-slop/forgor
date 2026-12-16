import { authHeader, type NextcloudAccount } from './account';
import { AccountStore } from './accountStore';
import { createCalDav } from './caldav';
import { createDeckClient, DeckDueItemsSource, type DeckBoardController } from './deck';
import { AuthError } from './errors';
import type { KeyValueStore, LocalMeta } from './local';
import { sessionAction } from './session';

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
  private paused?: { ready: Promise<void>; wake: () => void };
  private disposed = false;

  constructor(
    private credentials: NextcloudAccount,
    storage: { local: KeyValueStore; meta: LocalMeta },
    private readonly expire: () => void,
    private readonly send: typeof fetch = globalThis.fetch,
  ) {
    const account = { ...credentials, request: this.request };
    const { todos, lists } = createCalDav(account);
    this.lists = lists;
    this.meta = storage.meta;
    this.deck = createDeckClient(account);
    this.store = new AccountStore({ local: storage.local, todos, lists, dueItems: new DeckDueItemsSource(this.deck) });
  }

  pending() {
    let count = this.store.getSnapshot().pending;
    for (const board of this.controllers.values()) count += board.getSnapshot().pending;
    return count;
  }

  // Park the exact request, including conditional headers and body. Replaying a whole
  // Deck operation could duplicate a successful POST whose readback got the 401.
  private request: typeof fetch = async (input, init) => {
    while (!this.disposed) {
      if (this.paused) {
        await this.paused.ready;
        continue;
      }
      const sent = this.credentials;
      const headers = new Headers(init?.headers);
      headers.set('Authorization', authHeader(sent));
      try {
        const response = await this.send(input, { ...init, headers });
        if (response.status !== 401) return response;
      } catch (error) {
        if (sessionAction(error) !== 'sign-in') throw error;
      }
      // A late 401 from an earlier login must not expire its replacement.
      if (!this.disposed && sent === this.credentials && !this.paused) {
        let wake!: () => void;
        const ready = new Promise<void>(resolve => { wake = resolve; });
        this.paused = { ready, wake };
        this.expire();
      }
    }
    throw new AuthError();
  };

  resume(account: NextcloudAccount): boolean {
    if (this.disposed || !this.paused || this.credentials.server !== account.server ||
        this.credentials.loginName !== account.loginName) return false;
    this.credentials = { ...account };
    this.paused.wake();
    this.paused = undefined;
    void this.store.flush();
    return true;
  }

  dispose() {
    this.disposed = true;
    this.paused?.wake();
    this.store.dispose();
    this.controllers.clear();
  }
}
