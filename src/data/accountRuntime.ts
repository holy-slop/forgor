import { authHeader, type NextcloudAccount } from './account';
import { AccountStore } from './accountStore';
import { createCalDav } from './caldav';
import {
  BoardListController, createDeckClient, DeckBoardController, DeckDueItemsSource, LiveBoards, type BoardListing, type DeckBoard,
} from './deck';
import { boardRecordKeys, boardsWithOps, movedConflict, type RecordBatch } from './deck/boardRecords';
import { AuthError } from './errors';
import { errorCategory } from './errorText';
import type { KeyValueStore, LocalMeta } from './local';
import { sessionAction, WriteSession } from './session';
import { ConflictCenter } from './sync/conflicts';
import { ManualConnectivity, type Connectivity } from './sync/connectivity';
import { SyncScheduler } from './sync/scheduler';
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
  /** Calls `listener` each time the app comes to the foreground; returns the undo (`start` listens). */
  onForeground?: (listener: () => void) => () => void;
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
 * (`boardController` follows it), its view preferences too. Records of a temporary board no create
 * knows (a discard cut short) are cleared at start.
 */
export class AccountRuntime {
  /** The live board controllers by board id: the store counts their queued ops (status line, Discard). */
  readonly controllers = new LiveBoards();
  readonly store: AccountStore;
  /** The boards, cached, and the boards created here (deck/boardList.ts). */
  readonly boards: BoardListController;
  readonly lists;
  readonly deck;
  readonly meta: LocalMeta;
  /**
   * Every sync trigger and the passes they run (sync/scheduler.ts): its `offline` is the account's
   * (the store follows it). Listens once `start` was called; stops with the runtime.
   */
  readonly sync: SyncScheduler;
  private readonly session: WriteSession;
  /** The account's records as this runtime writes them: closed by `dispose`. */
  private readonly records: ClosableSyncStore | undefined;
  private readonly conflicts: ConflictCenter | undefined;
  /** Every board controller made here (also those the screen dropped): disposed with the runtime. */
  private readonly made = new Set<DeckBoardController>();
  private boardEvents: BoardEvents = {};
  /** Failures reported before the screen presents them. */
  private readonly failures: string[] = [];
  private disposed = false;
  /** What `boardController` gives after `dispose`. */
  private inert: DeckBoardController | undefined;
  /** The store's cold start (conflicts first), once `hydrate` began it. */
  private storeHydrated: Promise<void> | undefined;
  /** The cold start (`hydrate`), once begun. */
  private hydration: Promise<void> | undefined;
  private started = false;
  private readonly undo: (() => void)[] = [];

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
      onEdit: () => this.sync.noteEdit(),
    });
    this.boards = new BoardListController({
      api: this.deck, records, conflicts, log: storage.log, onFailure: (message) => this.reportFailure(message),
      onEdit: () => this.sync.noteEdit(),
    });
    this.boards.attach({
      created: (temp, id, board, done) => this.boardCreated(temp, id, board, done),
      discarded: (temp, done) => this.boardDiscarded(temp, done),
      listed: (board) => {
        const controller = this.controllers.get(board.id);
        if (controller?.getSnapshot().pending) void controller.holdForRights(board);
      },
      controller: (id) => this.controllers.get(id),
    });
    this.store.countPending(this.boards);
    this.store.countPending(this.controllers);
    this.sync = new SyncScheduler({
      collections: this.store.collections,
      store: this.store,
      boards: this.boards,
      boardControllers: () => [...this.controllers.values()],
      replayTagEdits: (listing) => this.replayPendingTagEdits(listing),
      refreshDue: () => this.store.refreshDueItems(),
      stalled: () => this.stalled(),
      deckPending: () => this.boards.getSnapshot().pending > 0 || this.store.tagEdits.count > 0 ||
        [...this.controllers.values()].some((board) => board.getSnapshot().pending > 0),
    }, storage.connectivity ?? new ManualConnectivity(), {
      // The cold start comes before any pass.
      ready: () => this.hydrate(),
      log: storage.log,
    });
    this.undo.push(this.store.followSync(this.sync));
  }

  /**
   * Work waits after a failure another try may get past (the sync scheduler's backoff retries it):
   * the account store's (lists, list changes, queued moves), a board create's or a board's queue.
   */
  stalled(): boolean {
    return this.store.stalled() || this.boards.stalled() || [...this.controllers.values()].some((board) => board.stalled());
  }

  /**
   * Starts syncing: the cold start (`hydrate`), then the launch pass (full), and from then on every
   * trigger (connectivity, foreground, edits, backoff). Call once, after construction.
   */
  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    void this.hydrate();
    this.sync.start();
    const stop = this.storage.onForeground?.(() => this.sync.foreground());
    if (stop) this.undo.push(stop);
  }

  /**
   * Restores the account from its records (`AccountStore.hydrate`), then the boards with queued
   * ops. Runs once (later calls share it). Never rejects.
   */
  hydrate(): Promise<void> {
    this.hydration ??= this.restore();
    return this.hydration;
  }

  private async restore(): Promise<void> {
    this.storeHydrated = this.store.hydrate();
    await this.storeHydrated;
    // Boards made before the conflicts were read release their orphan holds now.
    for (const controller of this.controllers.values()) void this.releaseOrphanHolds(controller);
    await this.boards.hydrate();
    if (this.disposed) return;
    if (this.store.conflictsLoaded()) {
      this.boards.releaseOrphanHolds();
      // A move tried before the conflicts were read waited (`boardCreated`).
      this.boards.resume();
    }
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
    // A temporary board no create or move knows was discarded (a crash cut it short): garbage.
    const garbage = ids.filter((id) => id < 0 && !this.boards.knows(id) && !this.controllers.has(id));
    await Promise.all(garbage.map((id) => this.clearBoard(id)));
    if (this.disposed) return;
    await Promise.all(ids.filter((id) => !garbage.includes(id)).map((id) => this.boardController(id).hydrate()));
  }

  /** Clears a discarded temporary board's records and conflicts (never rejects). */
  private async clearBoard(id: number): Promise<void> {
    try {
      await this.dropBoard(id, { puts: [], deletes: [] });
      this.storage.log?.('boards: cleared the records of a board no create knows');
    } catch (err) {
      this.storage.log?.(`boards: clearing a discarded board failed: ${errorCategory(err)}`);
    }
  }

  /** The board's records and conflicts go, with `done`, in one batch. */
  private async dropBoard(id: number, done: RecordBatch): Promise<void> {
    const keys = this.records ? await boardRecordKeys(this.records, id) : [];
    const batch = { puts: done.puts, deletes: [...done.deletes, ...keys] };
    if (this.conflicts) await this.conflicts.dropOwner({ kind: 'board', id }, batch);
    else if (batch.puts.length || batch.deletes.length) await this.records?.batch(batch.puts, batch.deletes);
  }

  /**
   * The board's controller, made on first use. With records it hydrates at once, so it shows from
   * the board cache (`board` is only what it shows until then; its id is enough). After `dispose`
   * none is made: an inert one comes back (disposed, without records: it queues and sends nothing).
   */
  boardController(boardId: number, shown?: DeckBoard): DeckBoardController {
    // A board created here leads to its server id as soon as its controller moves there.
    const id = this.boards.controllerId(boardId);
    const board = shown?.id === id ? shown : (this.boards.board(id) ?? (shown ? { ...shown, id } : unknownBoard(id)));
    if (this.disposed) {
      this.inert ??= inertController(this.deck, board);
      return this.inert;
    }
    return this.controllers.get(id) ?? this.makeController(id, board);
  }

  private makeController(id: number, board: DeckBoard): DeckBoardController {
    const controller: DeckBoardController = new DeckBoardController(this.deck, board, {
      records: this.records,
      conflicts: this.conflicts,
      // Its id now: a board created here commits under its server id.
      onBoardCommit: (saved) => {
        this.boards.noteCommit(controller.boardId, saved);
        this.boardEvents.onBoardCommit?.(controller.boardId, saved);
      },
      onWriteFailure: (message) => this.reportFailure(message),
      onEdit: () => this.sync.noteEdit(),
    });
    this.controllers.set(id, controller);
    this.made.add(controller);
    void this.releaseOrphanHolds(controller);
    // Deleted or archived before its create ran: the create and its queue go (boardList.ts).
    if (id < 0) {
      controller.subscribe(() => {
        if (controller.boardId < 0 && controller.getSnapshot().removed) this.boards.cancel(controller.boardId);
      });
    }
    return controller;
  }

  private reportFailure(message: string) {
    if (this.boardEvents.onWriteFailure) this.boardEvents.onWriteFailure(message);
    else this.failures.push(message);
  }

  /**
   * A board created here got its server id: its controller (made now if its records need one),
   * records and conflicts move there, with `done` in the same batch. One whose records are there
   * already (a restart came after that batch), or that has none, only stores `done`: a second
   * controller is never made. Waits (rejects) while the conflicts couldn't be read: they'd stay
   * behind under the temporary id.
   */
  private async boardCreated(temp: number, id: number, board: DeckBoard, done: RecordBatch): Promise<void> {
    if (this.disposed) return;
    if (this.conflicts && !this.store.conflictsLoaded()) throw new Error('The conflicts are not loaded.');
    let controller = this.controllers.get(temp);
    if (!controller && !this.controllers.has(id) && this.records) {
      const stored = (await boardRecordKeys(this.records, temp)).length > 0;
      if (this.disposed) return;
      controller = this.controllers.get(temp) ?? (stored ? this.makeController(temp, { ...board, id: temp }) : undefined);
    }
    if (controller && !this.controllers.has(id)) {
      await this.boards.moveController(this.controllers, controller, temp, id, done);
    } else {
      this.boards.follow(temp, id);
      if (controller) {
        // Made under the temporary id after the move's batch (a restart): the server id's one stays.
        this.controllers.delete(temp);
        await controller.persisted();
        controller.dispose();
        this.storage.log?.('boards: dropped a second controller of a created board');
      }
      const owner = { kind: 'board', id: temp } as const;
      if (this.conflicts) await this.conflicts.moveOwner(owner, (c) => movedConflict(c, temp, id), done);
      else if (done.puts.length) await this.records?.batch(done.puts, done.deletes);
    }
    await this.movePrefs(temp, id);
  }

  /** The board's view preferences follow it to its server id (never rejects). */
  private async movePrefs(temp: number, id: number): Promise<void> {
    await this.meta.moveBoardPrefs(temp, id).catch((err) =>
      this.storage.log?.(`boards: moving a board's preferences failed: ${errorCategory(err)}`));
  }

  /**
   * A board's create was discarded: its controller, records and conflicts go (with `done`, in one
   * batch), and its screens close. Rejects when the batch couldn't be stored.
   */
  private async boardDiscarded(temp: number, done: RecordBatch): Promise<void> {
    const controller = this.controllers.get(temp);
    // One try to store its changes so far (those marked before it hydrated too): the batch then
    // has their keys. Discard means drop, so one that couldn't be stored doesn't hold it up.
    if (controller) {
      await controller.hydrate();
      await controller.stored();
    }
    await this.dropBoard(temp, done);
    // Only once that is stored: a failed Discard leaves its screen a live controller. One a screen
    // made meanwhile goes too. (A change stored meanwhile is left under the temporary id: the next
    // start clears it as garbage.)
    const now = this.controllers.get(temp);
    this.controllers.delete(temp);
    controller?.dispose();
    now?.dispose();
    await this.meta.forgetBoard(temp).catch(() => undefined);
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

  /** The account's unsent work: the store counts the live board controllers too (`controllers`). */
  pendingCount() {
    return this.store.pendingCount();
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
      // Any request's offline failure is the scheduler's (the offline state and its backoff).
      this.sync.noteFailure(error);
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
    this.sync.dispose();
    for (const undo of this.undo.splice(0)) undo();
    this.session.stop();
    this.records?.close();
    this.store.dispose();
    this.boards.dispose();
    for (const board of this.made) board.dispose();
    this.controllers.clear();
    this.storage.connectivity?.dispose?.();
  }
}
