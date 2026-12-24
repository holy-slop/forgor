import { authHeader, type NextcloudAccount } from './account';
import { AccountStore } from './accountStore';
import { createCalDav } from './caldav';
import {
  BoardListController, createDeckClient, DeckBoardController, DeckDueItemsSource, moveController, type BoardListing, type DeckBoard,
} from './deck';
import { boardsWithOps, clearBoardRecords } from './deck/boardRecords';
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

/** Where an account's board controllers report: the signed-in screen (`presentBoards`). */
export interface BoardEvents {
  /** A write changed the board (`undefined`: it was archived or deleted). */
  onBoardCommit?(id: number, board?: DeckBoard): void;
  onWriteFailure?(message: string): void;
}

/** A disposed controller without records: every write is refused, nothing is sent or stored. */
function inertController(deck: ConstructorParameters<typeof DeckBoardController>[0], board: DeckBoard) {
  const controller = new DeckBoardController(deck, board);
  controller.dispose();
  return controller;
}

/** A board known only by its id until its cache or a read fills it in. */
const unknownBoard = (id: number): DeckBoard => ({ id, title: '', color: '', archived: false, labels: [], canManage: true });

/**
 * One mounted account. Only storage outlives sign-out; Discard (`discard`) clears the account's
 * records, a same-account sign-in (`resume`, or a new runtime over the same records) keeps them.
 * Call `hydrate()` once at start: the account shows from its records before any request. Board
 * controllers come from `boardController` (they share the records and conflicts and hydrate from
 * the board cache); boards with queued ops get theirs at start. The board list (`boards`) caches
 * the boards and queues new ones; a board created here moves to its server id with its controller
 * (`boardController` follows it).
 */
export class AccountRuntime {
  readonly controllers = new Map<number, DeckBoardController>();
  readonly store: AccountStore;
  /** The boards, cached, and the boards created here (deck/boardList.ts). */
  readonly boards: BoardListController;
  readonly lists;
  readonly deck;
  readonly meta: LocalMeta;
  private readonly session: WriteSession;
  /** The account's records as this runtime writes them: closed by `dispose`. */
  private readonly records: ClosableSyncStore | undefined;
  private readonly conflicts: ConflictCenter | undefined;
  /** Every board controller made here (also those the screen dropped): disposed with the runtime. */
  private readonly made = new Set<DeckBoardController>();
  /** Boards created here: temporary id -> server id, once their controller moved there. */
  private readonly retargeted = new Map<number, number>();
  private boardEvents: BoardEvents = {};
  /** Failures reported before the screen presents them. */
  private readonly failures: string[] = [];
  private disposed = false;
  /** What `boardController` gives after `dispose`. */
  private inert: DeckBoardController | undefined;
  /** The store's cold start (conflicts first), once `hydrate` began it. */
  private storeHydrated: Promise<void> | undefined;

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
    this.deck = createDeckClient(account, undefined, { log: storage.log });
    const records = storage.records && new ClosableSyncStore(storage.records);
    this.records = records;
    const conflicts = records && new ConflictCenter(records);
    this.conflicts = conflicts;
    this.store = new AccountStore({
      session: this.session,
      local: storage.local,
      todos,
      lists,
      dueItems: new DeckDueItemsSource(this.deck),
      records,
      conflicts,
      connectivity: storage.connectivity,
      log: storage.log,
    });
    this.boards = new BoardListController({
      api: this.deck, records, conflicts, log: storage.log, onFailure: (message) => this.reportFailure(message),
    });
    this.boards.attach({
      created: (temp, id, board) => this.boardCreated(temp, id, board),
      discarded: (temp) => this.boardDiscarded(temp),
      listed: (board) => {
        const controller = this.controllers.get(board.id);
        if (controller?.getSnapshot().pending) void controller.holdForRights(board);
      },
      controller: (id) => this.controllers.get(id),
    });
    this.store.countPending(this.boards);
  }

  /** Restores the account from its records (`AccountStore.hydrate`), then the boards with queued ops. Never rejects. */
  async hydrate(): Promise<void> {
    this.storeHydrated = this.store.hydrate();
    await this.storeHydrated;
    // Boards made before the conflicts were read release their orphan holds now.
    for (const controller of this.controllers.values()) void this.releaseOrphanHolds(controller);
    await this.boards.hydrate();
    if (this.disposed) return;
    if (this.store.conflictsLoaded()) this.boards.releaseOrphanHolds();
    const records = this.records;
    if (!records || this.disposed) return;
    let ids: number[];
    try {
      ids = await boardsWithOps(records);
    } catch (err) {
      this.storage.log?.(`loading queued board changes failed: ${errorCategory(err)}`);
      return;
    }
    if (this.disposed) return;
    await Promise.all(ids.map((id) => this.boardController(id).hydrate()));
  }

  /**
   * The board's controller, made on first use. With records it hydrates at once, so it shows from
   * the board cache (`board` is only what it shows until then; its id is enough). After `dispose`
   * none is made: an inert one comes back (disposed, without records: it queues and sends nothing).
   */
  boardController(boardId: number, shown?: DeckBoard): DeckBoardController {
    // A board created here leads to its server id once its controller moved there.
    const id = this.retargeted.get(boardId) ?? this.boards.current(boardId);
    const board = shown?.id === id ? shown : (this.boards.board(id) ?? (shown ? { ...shown, id } : unknownBoard(id)));
    if (this.disposed) {
      this.inert ??= inertController(this.deck, board);
      return this.inert;
    }
    const existing = this.controllers.get(id);
    if (existing) return existing;
    const controller: DeckBoardController = new DeckBoardController(this.deck, board, {
      records: this.records,
      conflicts: this.conflicts,
      // Its id now: a board created here commits under its server id.
      onBoardCommit: (saved) => {
        this.boards.noteCommit(controller.boardId, saved);
        this.boardEvents.onBoardCommit?.(controller.boardId, saved);
      },
      onWriteFailure: (message) => this.reportFailure(message),
    });
    this.controllers.set(id, controller);
    this.made.add(controller);
    void this.releaseOrphanHolds(controller);
    return controller;
  }

  private reportFailure(message: string) {
    if (this.boardEvents.onWriteFailure) this.boardEvents.onWriteFailure(message);
    else this.failures.push(message);
  }

  /** A board created here got its server id: its controller (made now if needed), records and conflicts move there. */
  private async boardCreated(temp: number, id: number, board: DeckBoard): Promise<void> {
    if (this.disposed) return;
    const controller = this.boardController(temp, { ...board, id: temp });
    this.retargeted.set(temp, id);
    try {
      await moveController(this.controllers, controller, temp, id);
    } catch (err) {
      this.retargeted.delete(temp);
      throw err;
    }
  }

  /** A board's create was discarded: its controller, records and conflicts go, and its screens close. */
  private async boardDiscarded(temp: number): Promise<void> {
    const controller = this.controllers.get(temp);
    this.controllers.delete(temp);
    if (controller) {
      await controller.persisted();
      controller.dispose();
    }
    if (this.records) await clearBoardRecords(this.records, temp);
    await this.conflicts?.dropOwner({ kind: 'board', id: temp });
    this.boardEvents.onBoardCommit?.(temp, undefined);
  }

  /**
   * Once the board and the conflicts have been read, the board's holds whose conflict is missing
   * end (as the lists' do). Before `hydrate` started there is nothing to compare with: it comes back.
   */
  private async releaseOrphanHolds(controller: DeckBoardController): Promise<void> {
    await controller.hydrate();
    if (!this.storeHydrated) return;
    await this.storeHydrated;
    if (!this.disposed && this.store.conflictsLoaded()) controller.releaseOrphanHolds();
  }

  /** The signed-in screen presents board commits and failures (those reported before, too). Returns the undo. */
  presentBoards(events: BoardEvents): () => void {
    this.boardEvents = events;
    for (const message of this.failures.splice(0)) events.onWriteFailure?.(message);
    return () => {
      if (this.boardEvents === events) this.boardEvents = {};
    };
  }

  pendingCount() {
    let count = this.store.pendingCount();
    for (const board of this.controllers.values()) count += board.getSnapshot().pending;
    return count;
  }

  /**
   * A live board listing arrived: the tag edits made everywhere without one are planned again over
   * it, on this account's board controllers, then forgotten (deck/tagEdits.ts). Returns how many
   * boards refused a change.
   */
  replayPendingTagEdits(listing: BoardListing): Promise<number> {
    return this.store.tagEdits.replay(listing, (board) => this.boardController(board.id, board));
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
    this.boards.dispose();
    for (const board of this.made) board.dispose();
    this.controllers.clear();
    this.storage.connectivity?.dispose?.();
  }
}
