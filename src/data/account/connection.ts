import type { NextcloudAccount } from '../account';
import type { BackendAdapter } from '../backends/types';
import type { DemoFaults, DemoServer } from '../demo/server';
import { errorCategory } from '../errorText';
import { LOGIN_CANCELLED } from '../loginFlow';
import type { Workspace } from '../workspace';
import { accountKey } from './formerRemote';
import type { Pending } from './leave';

/** The record that says the demo server is connected (in the device's records, beside `demo/…`). */
export const DEMO_CONNECTED = 'demo/connected';
/** The record that says the demo's conflicts are being made: one still there at launch is a seed the app quit during. */
export const DEMO_SEEDING = 'demo/seeding';

/** What the app is connected to: nothing, a Nextcloud account (never its app password), or the demo server. */
export type AccountState =
  | { kind: 'none' }
  | { kind: 'nextcloud'; loginName: string; server: string }
  | { kind: 'demo' };

/** Where the signed-in account is kept (SecureStore on the phone, `nextcloud.account.v1`). */
export interface AccountStorage {
  load(): Promise<NextcloudAccount | null>;
  store(account: NextcloudAccount): Promise<void>;
  forget(): Promise<void>;
}

export interface AccountConnectionOptions {
  workspace: Workspace;
  storage: AccountStorage;
  /** Login Flow v2 at the server the user typed (the browser login on the phone). `lifetime` aborting cancels it. */
  login: (server: string, lifetime?: AbortSignal) => Promise<NextcloudAccount>;
  /** Deletes the account's app password on the server. */
  revoke: (account: NextcloudAccount) => Promise<void>;
  /** The adapter for the account (on the phone: Nextcloud with Deck probed). */
  makeAdapter: (account: NextcloudAccount) => Promise<BackendAdapter>;
  /** The demo server, over the workspace's own records. */
  demo: () => Promise<DemoServer>;
  /** Categories only: never server URLs, login names, passwords or raw messages. */
  log?: (message: string) => void;
}

const NONE: AccountState = { kind: 'none' };
const DEMO: AccountState = { kind: 'demo' };
const NEXTCLOUD = 'nextcloud';

/**
 * The app's one account (docs/architecture.md, "Account, demo server and locations"): a Nextcloud
 * account signed in through Login Flow v2, or the demo server used as if it were one. It connects the workspace's backend and lets it go again:
 *
 * - `restore` (at launch, after Home rendered) connects the stored account, or the demo server if
 *   it was connected (a seed the app quit during is cleared first, `cleanDemo`); nothing at launch
 *   waits for it.
 * - `signIn` and `useDemo` connect; the account's lists and boards come in with the passes, and
 *   device items stay on the device. Lists and boards kept at an earlier sign-out from the same
 *   account re-link (#54). A fresh demo server starts with its conflicts (`seedDemo`).
 * - `signOut` (disconnecting the demo too) stops syncing, then removes the account's lists and
 *   boards from the device or keeps them as device items (`formerRemote`), then forgets the stored
 *   account and only then revokes its app password (the demo: clears its records). The sheet asks
 *   first (`pending` says what would go).
 * - `renew` is Sign In Again after the server refused the sign-in (sync pauses meanwhile; editing
 *   never does): the same account only.
 *
 * One operation at a time: each waits for the one before.
 */
export class AccountConnection {
  private current: AccountState = NONE;
  private account: NextcloudAccount | undefined;
  private server: DemoServer | undefined;
  private readonly listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  /** The last `dispose`'s save and disconnect: a `restore` after it waits for them. */
  private closing: Promise<void> = Promise.resolve();
  private readonly log: (message: string) => void;

  constructor(private readonly options: AccountConnectionOptions) {
    this.log = options.log ?? (() => undefined);
  }

  get state(): AccountState {
    return this.current;
  }

  /** Calls `listener` when `state` changes; returns the undo. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The demo server's faults while the demo is connected (Home's Demo submenu). */
  get faults(): DemoFaults | undefined {
    return this.current.kind === 'demo' ? this.server?.faults : undefined;
  }

  private set(state: AccountState): void {
    this.current = state;
    for (const listener of [...this.listeners]) listener();
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private get workspace(): Workspace {
    return this.options.workspace;
  }

  /**
   * At launch: the stored account connects, else the demo server if it was connected. Failures are
   * logged. After `dispose` it works again: an effect that runs, is cleaned up and runs again
   * (Strict Mode, Fast Refresh) leaves the connection working, not inert.
   */
  restore(): Promise<void> {
    this.disposed = false;
    return this.serial(async () => {
      await this.closing;
      if (this.disposed || this.current.kind !== 'none') return;
      try {
        const stored = await this.options.storage.load();
        if (this.disposed) return;
        if (stored) {
          this.signedIn(stored);
          await this.attach(stored);
          return;
        }
        const records = this.workspace.store.records;
        if (!(await records.get<boolean>(DEMO_CONNECTED)) || this.disposed) return;
        if (await records.get<boolean>(DEMO_SEEDING)) await this.cleanDemo();
        else await this.connectDemo();
      } catch (error) {
        this.log(`account: restoring failed: ${errorCategory(error)}`);
      }
    });
  }

  /**
   * Login Flow v2 at `server`; the account is stored, then connected. `lifetime` (Android's Cancel)
   * ends it until then: also when access was granted just before, nothing stays stored and the new
   * app password is let go; so it is when storing it fails.
   */
  signIn(server: string, lifetime?: AbortSignal): Promise<void> {
    return this.serial(async () => {
      if (this.current.kind !== 'none') throw new Error('Sign out first.');
      const account = await this.login(server, lifetime);
      try {
        await this.options.storage.store(account);
      } catch (error) {
        this.log(`account: storing failed: ${errorCategory(error)}`);
        this.letGo(account);
        throw error;
      }
      if (lifetime?.aborted) {
        this.letGo(account);
        // Once more if it fails: what stays stored would sign in at the next launch.
        const forget = () => this.options.storage.forget();
        await forget().catch(forget).catch((error) => this.log(`account: forgetting failed: ${errorCategory(error)}`));
        throw new Error(LOGIN_CANCELLED);
      }
      this.signedIn(account);
      await this.attach(account);
    });
  }

  /**
   * Connects the demo server as the account (it stays connected across restarts). A fresh one
   * (the first time, or after a Disconnect) starts with its conflicts, made before this resolves.
   */
  useDemo(): Promise<void> {
    return this.serial(async () => {
      if (this.current.kind !== 'none') throw new Error('Sign out first.');
      await this.connectDemo(true);
    });
  }

  /**
   * Sign In Again for the signed-in account (its sign-in was refused): a new app password, and the
   * backend connected anew (sync resumes). Once the new one is stored and the old adapter let go,
   * the old app password is revoked (a failure is logged: the server refused it anyway). Another
   * account is refused: its new app password is let go, and nothing changes. The new adapter is
   * made before anything changes: if that fails, the new app password is let go too and the
   * account stays as it was (sync paused, Sign In Again still offered); so it is when storing it
   * fails, or when the app quits before it is stored. If the app quits once it is stored, the next
   * launch uses it and nothing else changes. `lifetime` (Android's Cancel) ends it until the new one
   * is about to be stored, and changes nothing. `granted` is called once the account granted access.
   */
  renew(lifetime?: AbortSignal, granted?: () => void): Promise<void> {
    return this.serial(async () => {
      const current = this.account;
      if (this.current.kind !== 'nextcloud' || !current) throw new Error('Not signed in.');
      const next = await this.login(current.server, lifetime);
      if (accountKey(next) !== accountKey(current)) {
        this.letGo(next);
        throw new Error(`Sign in as ${current.loginName} to keep syncing, or sign out first.`);
      }
      granted?.();
      let adapter: BackendAdapter;
      try {
        adapter = await this.options.makeAdapter(next);
      } catch (error) {
        this.log(`account: connecting failed: ${errorCategory(error)}`);
        this.letGo(next);
        throw error;
      }
      if (this.disposed) {
        this.letGo(next); // the app quits: nothing changes, the new app password goes unused
        return;
      }
      if (lifetime?.aborted) {
        this.letGo(next);
        throw new Error(LOGIN_CANCELLED);
      }
      try {
        await this.options.storage.store(next);
      } catch (error) {
        this.log(`account: storing failed: ${errorCategory(error)}`);
        this.letGo(next);
        throw error;
      }
      if (this.disposed) {
        // The app quit while it was stored: the next launch uses the new one, and once the dispose
        // has let the old adapter go, nothing uses the old app password any more.
        if (current.appPassword !== next.appPassword) void this.closing.then(() => this.letGo(current));
        return;
      }
      this.account = next;
      try {
        await this.workspace.disconnect();
        if (this.disposed) return;
        await this.workspace.connect(adapter, { account: accountKey(next) });
      } finally {
        // The old adapter's pass is over: nothing uses the old app password any more.
        if (current.appPassword !== next.appPassword) this.letGo(current);
      }
    });
  }

  /** The login; one granted at the moment `lifetime` was aborted counts as cancelled. */
  private async login(server: string, lifetime?: AbortSignal): Promise<NextcloudAccount> {
    if (!lifetime) return this.options.login(server);
    const account = await this.options.login(server, lifetime);
    if (lifetime.aborted) {
      this.letGo(account);
      throw new Error(LOGIN_CANCELLED);
    }
    return account;
  }

  /** Revokes an app password this connection won't use (a failure is logged). */
  private letGo(account: NextcloudAccount): void {
    this.options.revoke(account).catch((error) => this.log(`account: revoking failed: ${errorCategory(error)}`));
  }

  /** What signing out would affect: the account's lists and boards on the device, and their unsent changes. */
  pending(): Pending {
    const backend = this.backend();
    return backend ? this.workspace.pending(backend) : { lists: 0, boards: 0, unsent: 0 };
  }

  /**
   * Signs out (or disconnects the demo server): syncing stops (a running pass finishes first), the
   * account's lists and boards are removed or kept (`choice`) and stored, then the stored account is
   * forgotten and its app password revoked (a failure is logged: signing out works offline too), or
   * the demo's records cleared. A failure leaves the state as it was, so Sign Out can be tried
   * again (every step repeats harmlessly).
   */
  signOut(choice: 'remove' | 'keep'): Promise<void> {
    return this.serial(async () => {
      const backend = this.backend();
      if (!backend) return;
      // Captured now: a `dispose` while the backend is let go (Fast Refresh) clears both.
      const account = this.account;
      const server = this.server;
      await this.workspace.disconnect();
      await this.workspace.leave(backend, choice === 'remove' ? 'remove' : { keep: account ? accountKey(account) : server!.account });
      await this.workspace.persisted();
      if (account) {
        // First: a silent server can take a minute, and the app may be ended meanwhile.
        await this.options.storage.forget();
        await this.options.revoke(account).catch((error) => this.log(`account: revoking failed: ${errorCategory(error)}`));
      } else {
        await server?.clear();
        await this.workspace.store.records.batch([], [DEMO_CONNECTED, DEMO_SEEDING]);
      }
      this.account = undefined;
      this.server = undefined;
      this.set(NONE);
    });
  }

  /** Saves the demo server's state now (the app goes to the background). Never rejects. */
  flush(): Promise<void> {
    return this.server?.save() ?? Promise.resolve();
  }

  /**
   * The app quits (or the effect that holds it is cleaned up, as Fast Refresh does): the demo
   * server's state is saved and the workspace's backend let go (the stored account and the demo's
   * connected record stay), so `restore` on this connection, or a new connection over the same
   * workspace, connects again. Nothing connects after this until `restore` runs. Listeners leave by
   * their own undo.
   */
  dispose(): void {
    this.disposed = true;
    const saved = this.flush();
    const connected = this.current.kind !== 'none';
    const letGo = connected ? this.workspace.disconnect() : Promise.resolve();
    this.closing = Promise.all([saved, letGo]).then(() => undefined, () => undefined);
    this.account = undefined;
    this.server = undefined;
    if (connected) this.set(NONE);
  }

  private backend(): string | undefined {
    return this.current.kind === 'nextcloud' ? NEXTCLOUD : this.current.kind === 'demo' ? 'demo' : undefined;
  }

  private signedIn(account: NextcloudAccount): void {
    this.account = account;
    this.set({ kind: 'nextcloud', loginName: account.loginName, server: account.server });
  }

  private async attach(account: NextcloudAccount): Promise<void> {
    const adapter = await this.options.makeAdapter(account);
    if (this.disposed) return;
    await this.workspace.connect(adapter, { account: accountKey(account) });
  }

  private async connectDemo(fresh = false): Promise<void> {
    const server = await this.options.demo();
    if (this.disposed) return;
    if (fresh) {
      await this.workspace.store.records.batch([{ key: DEMO_CONNECTED, value: true }]);
      if (this.disposed) return; // the record stays: the next launch connects the demo
    }
    // Its saved state couldn't be read and was seeded again: Sync Issues says so.
    if (server.restoreFailed) this.workspace.noteReset();
    this.server = server;
    if (fresh && server.startsWithConflicts) await this.workspace.quietly(() => this.seedDemo(server));
    else await this.workspace.connect(server.adapter, { account: server.account });
    if (this.disposed) {
      // Quit while it connected: its dispose found nothing connected yet, so the backend goes here.
      await this.workspace.disconnect();
      return;
    }
    this.set(DEMO);
  }

  /**
   * A fresh demo server (Use Demo Server, also after a Disconnect) starts with its conflicts
   * (`DemoServer.seedConflicts`), all made before the screens hear of any of it (`quietly`). A seed
   * that fails is logged (its category) and leaves a clean demo: what it made is removed, the
   * server cleared, and a new one connected without conflicts. While it runs the `DEMO_SEEDING`
   * record stays, so a launch after the app quit during it clears it the same way (`cleanDemo`).
   */
  private async seedDemo(server: DemoServer): Promise<void> {
    const records = this.workspace.store.records;
    await records.batch([{ key: DEMO_SEEDING, value: true }]);
    await this.workspace.connect(server.adapter, { account: server.account });
    try {
      await server.seedConflicts(this.workspace);
    } catch (error) {
      this.log(`demo: seeding the conflicts failed: ${errorCategory(error)}`);
      if (this.disposed) return; // the record stays: the next launch clears it
      await this.workspace.disconnect();
      await this.startClean(server);
      return;
    }
    await records.batch([], [DEMO_SEEDING]);
  }

  /**
   * At launch, the demo the app quit during the seed of (`DEMO_SEEDING`): as when the seed fails,
   * what it made is removed, the server cleared, and a new one connected without conflicts.
   */
  private async cleanDemo(): Promise<void> {
    const half = await this.options.demo();
    if (this.disposed) return;
    this.log('demo: clearing an unfinished seed');
    await this.startClean(half);
    if (this.disposed) {
      await this.workspace.disconnect();
      return;
    }
    this.set(DEMO);
  }

  /**
   * The demo's rows leave the device and `server` is cleared; a new demo server, without
   * conflicts, is connected (the workspace not connected before). Then the seed's record goes.
   */
  private async startClean(server: DemoServer): Promise<void> {
    await this.workspace.leave(server.adapter.id, 'remove');
    await server.clear();
    const clean = await this.options.demo();
    if (this.disposed) return;
    this.server = clean;
    await this.workspace.connect(clean.adapter, { account: clean.account });
    await this.workspace.store.records.batch([], [DEMO_SEEDING]);
  }
}
