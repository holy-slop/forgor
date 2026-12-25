import { authHeader, type NextcloudAccount } from './account';
import { createCalDav } from './caldav';
import { createDeckClient } from './deck';
import { AuthError } from './errors';
import { sessionAction, WriteSession } from './session';
import { SyncedAccount, type AccountStorage } from './syncedAccount';

export type { AccountStorage, BoardEvents } from './syncedAccount';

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

/**
 * One signed-in account (syncedAccount.ts holds everything it shares with the demo): its clients
 * send every request with the account's credentials through `request`, which reports offline
 * failures to the sync scheduler and pauses writes after a 401 (the `WriteSession`) until a
 * same-account sign-in (`resume`).
 */
export class AccountRuntime extends SyncedAccount {
  /** Pauses writes after a 401 until a same-account sign-in (`resume`). */
  private readonly writes: WriteSession;

  constructor(
    private credentials: NextcloudAccount,
    storage: AccountStorage,
    expire: () => void,
    private readonly send: typeof fetch = globalThis.fetch,
  ) {
    const session = new WriteSession(expire);
    // The clients are made before the runtime exists: their requests go through it once it does.
    const route: { request?: typeof fetch } = {};
    const account = { ...credentials, request: ((input, init) => route.request!(input, init)) as typeof fetch, session };
    const { todos, lists } = createCalDav(account);
    const deck = createDeckClient(account, undefined, { log: storage.log });
    super({ todos, lists, deck, session }, storage);
    this.writes = session;
    route.request = this.request;
  }

  private request: typeof fetch = async (input, init) => {
    if (this.writes.blocked) throw new AuthError();
    const generation = this.writes.generation;
    const headers = new Headers(init?.headers);
    headers.set('Authorization', authHeader(this.credentials));
    try {
      const response = await this.send(input, { ...init, headers, signal: this.writes.signal });
      if (response.status === 401) throw new AuthError();
      return response;
    } catch (error) {
      // Any request's offline failure is the scheduler's (the offline state and its backoff).
      this.sync.noteFailure(error);
      if (sessionAction(error) !== 'sign-in') throw error;
      this.writes.rejectLogin(generation);
      throw new AuthError();
    }
  };

  resume(account: NextcloudAccount): boolean {
    if (this.credentials.server !== account.server || this.credentials.loginName !== account.loginName ||
        !this.writes.renew()) return false;
    this.credentials = { ...account };
    this.store.resumeWrites();
    return true;
  }
}
