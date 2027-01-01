import type { Task, TaskList } from '../model';
import { tagKey } from '../model/tags';
import { conflictsOf, containersOf, keepAll, pendingOf, removeAll, type Pending } from './account/leave';
import type { BackendAdapter, BoardsBackend } from './backends/types';
import { DEVICE_NAME } from './deviceName';
import { hasComments } from './engine/contentRows';
import { SyncEngine } from './engine/engine';
import { errorCategory } from './errorText';
import type { LocalMeta } from './local';
import { holdsOtherText } from './losses';
import { BoardSession } from './store/boardSession';
import { createBoard, deleteBoard, deleteLabel, mergeLabel, setBoardLocation, updateLabel } from './store/boards';
import { createList, deleteList, moveTasks, reorderLists, retagAllTasks, setListLocation, updateList } from './store/lists';
import { ListSession } from './store/listSession';
import { LocalStore, storageIssue, type StorageIssue, type StorageIssues } from './store/localStore';
import { listConfirmed, type BoardSync, type ListSync } from './engine/types';
import type { SyncMeta, TableName } from './store/types';
import { ConflictCenter, type Resolution } from './sync/conflicts';
import type { Connectivity } from './sync/connectivity';
import { SyncScheduler, type SyncTarget } from './sync/scheduler';
import type { SyncStore } from './sync/store';
import { realTimers, type Timers } from './timers';

export interface WorkspaceOptions {
  records: SyncStore;
  meta: LocalMeta;
  now?: () => string;
  newId?: () => string;
  timers?: Timers;
  /** The device's network, for the scheduler of a connected backend (online by default). */
  connectivity?: Connectivity;
  /** Categories only: never names, titles, URLs or raw messages. */
  log?: (message: string) => void;
}

/** What the screens know about the connected backend. */
export interface ConnectedBackend {
  id: string;
  label: string;
  lists: boolean;
  boards: boolean;
}

/**
 * The sync state for the UI: the connected backend, and the scheduler's offline and sign-in flags
 * (never a banner: Sign In Again reads `auth`). Nothing connected: both false.
 */
export interface WorkspaceStatus {
  backend?: { id: string; label: string };
  offline: boolean;
  auth: boolean;
}

const UNCONNECTED: WorkspaceStatus = { offline: false, auth: false };

/** Where a list or board lives: a backend's id, or null for On This iPhone. */
export interface Location {
  id: string | null;
  label: string;
}

const DEVICE: Location = { id: null, label: `On This ${DEVICE_NAME}` };

/** A board on the device keeps everything. */
const ALL_BOARD_FEATURES: BoardsBackend['supports'] = { comments: true, labels: true, doneColumns: true };

/** What was found out before a list or board moves to this device (`Workspace.checkMove`). */
export interface MoveCheck {
  /** It can't move, and why. */
  refused?: string;
  /** What a board's server copy has that the device doesn't keep (`losses.ts`), for the question to name. */
  losses?: string[];
  /** The server can't say what a board has: the engine finds out, and asks before it deletes any (#55). */
  unknown?: true;
}

/** How long a delete or a move waits for its check; then it goes on as if offline (the engine checks again). */
const CHECK_MS = 8_000;

/** A connected backend: its engine, the scheduler driving it, and the hooks to undo. */
interface Connection {
  backend: ConnectedBackend;
  /** What its boards part can store (comments only with every comment call, as the engine syncs them). */
  boards?: BoardsBackend['supports'];
  adapter: BackendAdapter;
  engine: SyncEngine;
  scheduler: SyncScheduler;
  /** Resolves once the engine's pass in progress (if any) has ended. */
  settled: () => Promise<void>;
  close: (() => void)[];
}

/**
 * The workspace's conflicts. A resolution is written as a sync-source transaction, so no edit
 * trigger sees it: it asks for a pass itself (`resolved`), which sends what it chose.
 */
class WorkspaceConflicts extends ConflictCenter {
  constructor(records: SyncStore, now: () => Date, private readonly resolved: () => void) {
    super(records, now);
  }

  override async resolve(id: string, resolution: Resolution): Promise<void> {
    try {
      await super.resolve(id, resolution);
    } finally {
      this.resolved();
    }
  }
}

/** A `watchComments` watch: the card, and the connected engine's watch of it (none while nothing is connected). */
interface Watch {
  cardId: string;
  off?: () => void;
}

/** A commit that touches only these tables changes nothing a backend holds: it wakes no pass. */
const LOCAL_ONLY: ReadonlySet<TableName> = new Set(['drafts']);

/**
 * What the screens talk to: the local store, its sessions, the device-only metadata (loaded by
 * `start` for synchronous reads), the conflicts, and at most one connected backend (`connect`),
 * synced by a `SyncEngine` that a `SyncScheduler` drives (passes on launch, on connectivity, after
 * user edits, on `foreground` and on `sync`), with its state in `status`.
 */
export class Workspace implements StorageIssues {
  readonly store: LocalStore;
  readonly meta: LocalMeta;
  /** Over `records` (`conflict/…`); hydrated by `start`. */
  readonly conflicts: ConflictCenter;
  private readonly now: () => string;
  private readonly date = () => new Date(this.now());
  private readonly connectivity?: Connectivity;
  private readonly timers?: Timers;
  private readonly log?: (message: string) => void;
  private readonly lists = new Map<string, ListSession>();
  private readonly boards = new Map<string, BoardSession>();
  private started: Promise<void> | undefined;
  /** `start` loaded the store and the conflicts; until then (or after it failed) nothing syncs. */
  private loaded = false;
  private startFailed = false;
  private connection: Connection | undefined;
  /** The engine `disconnect` is letting go of (its last pass finishing); `connect` waits for it. */
  private disconnecting: Promise<void> | undefined;
  /** Counts `disconnect` calls: a `connect` that waited past one gives up. */
  private disconnects = 0;
  private disposed = false;
  private statusSnapshot: WorkspaceStatus = UNCONNECTED;
  private readonly statusListeners = new Set<() => void>();
  /** The demo server was reset (`noteReset`), until dismissed. */
  private reset = false;
  private withReset?: { from: readonly StorageIssue[]; issues: readonly StorageIssue[] };
  private readonly storageListeners = new Set<() => void>();
  /** Open `watchComments` watches, each with the connected engine's watch while one is connected. */
  private readonly watches = new Set<Watch>();

  constructor(options: WorkspaceOptions) {
    this.meta = options.meta;
    this.now = options.now ?? (() => new Date().toISOString());
    this.connectivity = options.connectivity;
    this.timers = options.timers;
    this.log = options.log;
    this.store = new LocalStore(options.records, { timers: options.timers, newId: options.newId });
    this.conflicts = new WorkspaceConflicts(options.records, this.date, () => void this.connection?.scheduler.run());
  }

  /**
   * Loads the store, then the conflicts and the device metadata of its lists and boards. Metadata
   * that cannot be read fails nothing: its synchronous reads stay unknown (screens read it async).
   */
  start(): Promise<void> {
    this.started ??= (async () => {
      try {
        await this.store.hydrate();
        const { lists, boards } = this.store.getState().tables;
        const meta = this.meta.load({ lists: [...lists.keys()], boards: [...boards.keys()] })
          .catch((error) => this.log?.(`meta: loading failed: ${errorCategory(error)}`));
        await Promise.all([this.conflicts.hydrate(), meta]);
        this.loaded = true;
      } catch (error) {
        this.startFailed = true;
        throw error;
      }
    })();
    return this.started;
  }

  /** The connected backend, if any. */
  get backend(): ConnectedBackend | undefined {
    return this.connection?.backend;
  }

  /** The sync state (the same object while nothing changed). */
  get status(): WorkspaceStatus {
    return this.statusSnapshot;
  }

  /** Calls `listener` whenever `status` changes; returns the undo. */
  subscribeStatus = (listener: () => void): (() => void) => {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  };

  private updateStatus(): void {
    const connection = this.connection;
    const sync = connection?.scheduler.getSnapshot();
    const next: WorkspaceStatus = connection && sync
      ? { backend: { id: connection.backend.id, label: connection.backend.label }, offline: sync.offline, auth: sync.auth }
      : UNCONNECTED;
    const prev = this.statusSnapshot;
    if (prev.backend?.id === next.backend?.id && prev.backend?.label === next.backend?.label &&
      prev.offline === next.offline && prev.auth === next.auth) return;
    this.statusSnapshot = next;
    for (const listener of [...this.statusListeners]) listener();
  }

  /**
   * Syncs the store with `adapter` from now on: its engine's resolvers are registered, user edits
   * (other than drafts) and the device going online start passes, and the launch pass runs (after
   * `start`). A `disconnect` still letting go of the previous engine is waited for first, so one
   * engine runs at a time; a `disconnect` asked meanwhile wins (this rejects). One backend at a
   * time: connecting another while one is connected rejects. A store that failed to load is never
   * synced (a pass would pull every server object again as new rows over it): connecting after a
   * failed `start` rejects, and passes wait for a `start` that loads. `account` is the account the
   * adapter connects to (`'<server>|<loginName>'`, or the demo server's `'demo:<instance>'`):
   * lists and boards kept on this iPhone when it signed out re-link (#54).
   */
  async connect(adapter: BackendAdapter, options: { account?: string } = {}): Promise<void> {
    const started = this.started;
    if (!started) throw new Error('Start the workspace before connecting a backend');
    if (this.startFailed) throw new Error('The device store could not be loaded');
    const disconnects = this.disconnects;
    await this.disconnecting;
    if (this.disposed) throw new Error('The workspace was disposed');
    if (this.disconnects !== disconnects) throw new Error('Disconnected before the backend was connected');
    if (this.connection) throw new Error('A backend is already connected');
    const engine = new SyncEngine({
      store: this.store,
      adapter,
      account: options.account,
      center: this.conflicts,
      now: this.date,
      log: this.log,
      onNotice: (containerId, message) => (this.existingListSession(containerId) ?? this.existingBoardSession(containerId))?.note(message),
      onListRemoved: (listId) => {
        this.dropListSession(listId);
        this.meta.removeList(listId).catch((error) => this.log?.(`sync: forgetting a list failed: ${errorCategory(error)}`));
      },
      onBoardRemoved: (boardId) => {
        this.dropBoardSession(boardId);
        this.meta.forgetBoard(boardId).catch((error) => this.log?.(`sync: forgetting a board failed: ${errorCategory(error)}`));
      },
    });
    let running: Promise<void> = Promise.resolve();
    const target: SyncTarget = {
      run: (options, report) => {
        if (!this.loaded) {
          this.log?.('sync: skipped: the device store is not loaded');
          return Promise.resolve();
        }
        return (running = engine.run(options, report));
      },
      stalled: () => engine.stalled(),
    };
    const scheduler = new SyncScheduler(target, this.connectivity, {
      now: this.date, ready: () => started, log: this.log, timers: this.timers,
    });
    this.connection = {
      backend: { id: adapter.id, label: adapter.label, lists: !!adapter.lists, boards: !!adapter.boards },
      boards: adapter.boards && { ...adapter.boards.supports, comments: hasComments(adapter.boards) },
      adapter,
      engine,
      scheduler,
      settled: () => running.catch(() => undefined),
      close: [
        engine.attach(),
        this.store.subscribeEdits((tables) => {
          if ([...tables].some((table) => !LOCAL_ONLY.has(table))) scheduler.noteEdit();
        }),
        scheduler.subscribe(() => this.updateStatus()),
      ],
    };
    for (const watch of this.watches) watch.off = engine.watch(watch.cardId);
    this.updateStatus();
    scheduler.start();
  }

  /**
   * Stops syncing: no pass starts from now on, the running one finishes, then the engine lets go
   * (resolves then; a second call meanwhile gets the same promise). Rows keep their sync metadata.
   */
  disconnect(): Promise<void> {
    this.disconnects++;
    const connection = this.connection;
    if (!connection) return this.disconnecting ?? Promise.resolve();
    this.connection = undefined;
    this.close(connection);
    this.updateStatus();
    const disconnecting: Promise<void> = connection.settled()
      .then(() => connection.engine.dispose())
      .finally(() => {
        if (this.disconnecting === disconnecting) this.disconnecting = undefined;
      });
    this.disconnecting = disconnecting;
    return disconnecting;
  }

  /** What leaving `backend` (signing out) affects: its lists and boards on the device, and their unsent changes. */
  pending(backend: string): Pending {
    return pendingOf(this.store, backend);
  }

  /**
   * Sign-out, once `backend` is disconnected: its lists and boards are kept on this iPhone as device
   * items that remember `keep.account` (Keep on This iPhone; signing back in re-links them, #54), or
   * removed with their contents, their device metadata and their cached sessions (`'remove'`).
   * Their conflicts go either way.
   */
  async leave(backend: string, choice: { keep: string } | 'remove'): Promise<void> {
    if (this.connection?.backend.id === backend) throw new Error('Disconnect the backend before leaving it');
    const containers = containersOf(this.store.getState().tables, backend);
    const gone = this.store.transact((tx) =>
      (choice === 'remove' ? removeAll(tx, this.store, backend) : keepAll(tx, this.store, backend, choice.keep)), { source: 'sync' });
    for (const id of conflictsOf(this.conflicts.getSnapshot().conflicts, containers)) {
      await this.conflicts.drop(id).catch((error) => this.log?.(`account: dropping a conflict failed: ${errorCategory(error)}`));
    }
    for (const id of gone.lists) {
      this.dropListSession(id);
      await this.meta.removeList(id).catch((error) => this.log?.(`account: forgetting a list failed: ${errorCategory(error)}`));
    }
    for (const id of gone.boards) {
      this.dropBoardSession(id);
      await this.meta.forgetBoard(id).catch((error) => this.log?.(`account: forgetting a board failed: ${errorCategory(error)}`));
    }
  }

  /**
   * Runs `work` with the store's and the conflicts' listeners held back (`LocalStore.hold`,
   * `ConflictCenter.hold`): the screens see nothing of it until it settles, then everything at
   * once. The sessions' notices are told through the store (`LocalStore.touch`), so they wait too.
   * The demo server's conflicts are seeded under it, so Home never shows them half made.
   */
  async quietly<T>(work: () => Promise<T>): Promise<T> {
    const releases = [this.store.hold(), this.conflicts.hold()];
    try {
      return await work();
    } finally {
      for (const release of releases) release();
    }
  }

  /** A pass now (or the follow-up after the running one); resolves at once when nothing is connected. */
  sync(options: { full?: boolean } = {}): Promise<void> {
    return this.connection?.scheduler.run({ full: options.full }) ?? Promise.resolve();
  }

  /** The app came back to the foreground: a pass, full when the last full one is 5 minutes old. */
  foreground(): void {
    this.connection?.scheduler.foreground();
  }

  /**
   * Keeps the card's comments read every pass while watched (an open card: comments don't move
   * its board's token), on the backend connected now and on any connected later. Call the
   * returned function once the card closes.
   */
  watchComments(cardId: string): () => void {
    const watch: Watch = { cardId, off: this.connection?.engine.watch(cardId) };
    this.watches.add(watch);
    return () => {
      if (!this.watches.delete(watch)) return;
      watch.off?.();
      watch.off = undefined;
    };
  }

  private close(connection: Connection): void {
    for (const off of connection.close.splice(0)) off();
    for (const watch of this.watches) {
      watch.off?.();
      watch.off = undefined;
    }
    connection.scheduler.dispose();
  }

  listSession(listId: string): ListSession {
    let s = this.lists.get(listId);
    if (!s) this.lists.set(listId, (s = new ListSession(this.store, listId, () => this.left(listId))));
    return s;
  }

  boardSession(boardId: string): BoardSession {
    let s = this.boards.get(boardId);
    if (!s) this.boards.set(boardId, (s = new BoardSession(this.store, boardId, this.now, () => this.left(boardId))));
    return s;
  }

  /** The list's session while the list is on the device (made on first use); undefined once it is deleted or unknown, without making one. */
  existingListSession(listId: string): ListSession | undefined {
    const row = this.store.getState().tables.lists.get(listId);
    if (!row || row.sync?.deleted) return undefined;
    return this.listSession(listId);
  }

  /**
   * The board's session while the board is on the device (made on first use, archived boards
   * included); undefined once it is deleted or unknown, without making one.
   */
  existingBoardSession(boardId: string): BoardSession | undefined {
    const row = this.store.getState().tables.boards.get(boardId);
    if (!row || row.sync?.deleted) return undefined;
    return this.boardSession(boardId);
  }

  /** The session of a board that was deleted elsewhere while a screen shows it. */
  goneBoardSession(boardId: string): BoardSession | undefined {
    const session = this.boards.get(boardId);
    return session?.isWatched && session.getSnapshot().gone ? session : undefined;
  }

  /** At `location` (`newLocation`): without one on the connected backend when it has lists, else on the device. */
  createList({ location, ...input }: { name: string; color: string; icon?: string; location?: string | null }): string {
    const backend = this.newLocation('list', location) ?? undefined;
    return this.store.transact((tx) => createList(tx, input, backend));
  }

  updateList(id: string, patch: Partial<Pick<TaskList, 'name' | 'color' | 'icon' | 'order'>>): void {
    this.store.transact((tx) => updateList(tx, id, patch));
  }

  reorderLists(ids: readonly string[]): void {
    this.store.transact((tx) => reorderLists(tx, ids));
  }

  /**
   * Deletes the list. Resolves with why not when its server says at once that it holds more than
   * reminders (#56); unknown now (offline, no answer), it goes, and the engine checks before it deletes
   * anything. A synced list can still come back, so its device metadata (its group, its icon) stays
   * until the engine is done with it (`onListRemoved`).
   */
  async deleteList(id: string): Promise<string | void> {
    const other = await this.listHoldsOther(id);
    if (other) return holdsOtherText('delete', other === 'shared');
    this.lists.get(id)?.deleteHere();
    this.store.transact((tx) => deleteList(tx, id));
    this.dropListSession(id);
    if (!this.store.getState().tables.lists.has(id)) await this.meta.removeList(id);
  }

  /** What there is to say before the list or board moves to this device (nothing: `{}`). */
  async checkMove(kind: 'list' | 'board', id: string): Promise<MoveCheck> {
    if (kind === 'list') {
      const other = await this.listHoldsOther(id);
      return other ? { refused: holdsOtherText('move', other === 'shared') } : {};
    }
    const sync = this.store.getState().tables.boards.get(id)?.sync as BoardSync | undefined;
    if (!sync?.remote) return {}; // not on a server yet
    const boards = this.reachable(sync)?.boards;
    const losses = boards && (await this.answerOf(boards.readLosses(sync.remote)));
    return losses ? { losses } : { unknown: true };
  }

  /** The list's server says now that it holds more than reminders (#56). False when that isn't known. */
  private async listHoldsOther(id: string): Promise<false | 'own' | 'shared'> {
    const sync = this.store.getState().tables.lists.get(id)?.sync as ListSync | undefined;
    const lists = this.reachable(sync)?.lists;
    if (!sync || !lists || sync.deleted || !listConfirmed(sync)) return false;
    return (await this.answerOf(lists.holdsOther({ href: sync.remote!.href }))) ?? false;
  }

  /** The adapter that syncs the row, while it is connected and not known offline. */
  private reachable(sync: SyncMeta | undefined): BackendAdapter | undefined {
    const connection = this.connection;
    return sync && connection?.adapter.id === sync.backend && !this.statusSnapshot.offline ? connection.adapter : undefined;
  }

  /** The answer, or undefined when the request fails or takes too long. */
  private async answerOf<T>(request: Promise<T>): Promise<T | undefined> {
    let cancel: () => void = () => undefined;
    const late = new Promise<undefined>((resolve) => {
      cancel = (this.timers ?? realTimers).set(() => resolve(undefined), CHECK_MS);
    });
    try {
      return await Promise.race([request, late]);
    } catch (error) {
      this.log?.(`check before a delete or move failed: ${errorCategory(error)}`);
      return undefined;
    } finally {
      cancel();
    }
  }

  /** The last screen of a list or board has closed: gone meanwhile, its session goes too. A moment later, as a screen can subscribe again at once. */
  private left(id: string): void {
    queueMicrotask(() => {
      const { lists, boards } = this.store.getState().tables;
      const row = lists.get(id) ?? boards.get(id);
      if (row && !row.sync?.deleted) return;
      this.dropListSession(id);
      this.dropBoardSession(id);
    });
  }

  /** A list gone from the device: its cached session lets go, unless a screen shows it. The list can come back there. */
  private dropListSession(id: string): void {
    if (this.lists.get(id)?.isWatched) return;
    this.lists.get(id)?.dispose();
    this.lists.delete(id);
  }

  private dropBoardSession(id: string): void {
    if (this.boards.get(id)?.isWatched) return;
    this.boards.get(id)?.dispose();
    this.boards.delete(id);
  }

  /** At `location` (`newLocation`): without one on the connected backend when it has boards, else on the device. */
  createBoard({ location, ...input }: { title: string; color: string; location?: string | null }): string {
    const backend = this.newLocation('board', location) ?? undefined;
    return this.store.transact((tx) => createBoard(tx, input, backend));
  }

  async deleteBoard(id: string): Promise<void> {
    this.boards.get(id)?.deleteHere();
    this.store.transact((tx) => deleteBoard(tx, id));
    this.dropBoardSession(id);
    await this.meta.forgetBoard(id);
  }

  /** Where a list or board may live: On This iPhone, and the connected backend when it has that part. */
  locations(kind: 'list' | 'board'): Location[] {
    const backend = this.connection?.backend;
    const has = kind === 'list' ? backend?.lists : backend?.boards;
    return backend && has ? [DEVICE, { id: backend.id, label: backend.label }] : [DEVICE];
  }

  /**
   * Where a new list or board goes now: a backend's id, or null for the device. That is `chosen` while
   * `locations(kind)` has it, and the device once it doesn't; with nothing chosen, the connected backend
   * when it has that part.
   */
  newLocation(kind: 'list' | 'board', chosen?: string | null): string | null {
    const locations = this.locations(kind);
    const place = chosen === undefined ? locations.find((l) => l.id !== null) : locations.find((l) => l.id === chosen);
    return place?.id ?? null;
  }

  /**
   * What the board's backend can store, for the screens to hide what it cannot (the data stays on
   * the rows). A board on the device, or on a backend not connected now, has every feature.
   */
  boardSupports(boardId: string): BoardsBackend['supports'] {
    const backend = this.store.getState().tables.boards.get(boardId)?.sync?.backend;
    const connection = this.connection;
    const supports = backend !== undefined && connection?.backend.id === backend ? connection.boards : undefined;
    return supports ?? ALL_BOARD_FEATURES;
  }

  /**
   * Moves a list or board, recorded at once (docs/conflicts.md #55): to the connected backend
   * (`backend`, which the engine then creates it on with everything in it) or to the device
   * (null: the engine pulls it once, then deletes it on the server and keeps it here). Throws for
   * a backend not in `locations(kind)`. `told`: what the question before a board's move said is
   * deleted with it (`MoveCheck.losses`); without it the engine asks about anything there is.
   */
  setLocation(kind: 'list' | 'board', id: string, backend: string | null, told?: readonly string[]): void {
    if (backend !== null && !this.locations(kind).some((l) => l.id === backend)) {
      throw new Error('That location is not connected');
    }
    this.store.transact((tx) => (kind === 'list' ? setListLocation(tx, id, backend) : setBoardLocation(tx, id, backend, told)));
  }

  task(listId: string, uid: string): Task | undefined {
    return this.store.getState().index.tasksByList.get(listId)?.[uid];
  }

  moveTask(fromListId: string, uid: string, toListId: string): { uid: string } {
    return this.store.transact((tx) => moveTasks(tx, fromListId, uid, toListId));
  }

  /** Renames or (with null) removes a tag on every reminder and every manageable board, in one transaction. */
  editTag(from: string, to: string | null): { changed: number } {
    const changed = this.store.transact((tx) => {
      const before = tx.state().tables.cards;
      let count = retagAllTasks(tx, from, to);
      const key = tagKey(from);
      const { tables, index } = tx.state();
      for (const [boardId, row] of tables.boards) {
        if (row.sync?.deleted || !row.data.canManage) continue;
        // Every label with the tag's key (a board may have "Urgent" and "urgent"): deleted, or merged into one renamed.
        const [label, ...same] = (index.labelsByBoard.get(boardId) ?? []).filter((l) => tagKey(l.title) === key);
        if (!label) continue;
        if (to === null) {
          for (const l of [label, ...same]) deleteLabel(tx, l.id);
          continue;
        }
        for (const l of same) mergeLabel(tx, l.id, label.id);
        updateLabel(tx, label.id, { title: to });
      }
      for (const [id, row] of tx.state().tables.cards) {
        if (row.sync?.deleted) continue;
        const prev = before.get(id)?.data.labelIds;
        const next = row.data.labelIds;
        if (prev && (prev.length !== next.length || prev.some((l, i) => l !== next[i]))) count++;
      }
      return count;
    });
    this.meta.renameRecentTag(from, to).catch(() => undefined);
    return { changed };
  }

  persisted(): Promise<void> {
    return this.store.persisted();
  }

  /**
   * What is wrong with the device's storage (Sync Issues lists and counts it beside the conflicts):
   * the device store's issues, then the demo server's reset (`noteReset`) until it is dismissed.
   * The same array until that changes.
   */
  storageIssues = (): readonly StorageIssue[] => {
    const own = this.store.storageIssues();
    if (!this.reset) return own;
    if (this.withReset?.from !== own) this.withReset = { from: own, issues: [...own, storageIssue('reset', 1)] };
    return this.withReset.issues;
  };

  /** Runs whenever `storageIssues()` changes; returns the undo. */
  subscribeStorage = (listener: () => void): (() => void) => {
    this.storageListeners.add(listener);
    const stop = this.store.subscribeStorage(listener);
    return () => {
      this.storageListeners.delete(listener);
      stop();
    };
  };

  /**
   * The demo server's saved state couldn't be read and was seeded again: Sync Issues says so
   * (`reset`), so it isn't replaced silently, until `dismissReset`.
   */
  noteReset(): void {
    if (this.reset) return;
    this.reset = true;
    this.tellStorage();
  }

  /** Dismisses the demo server's reset (its Discard in Sync Issues: nothing is left to delete). */
  dismissReset(): void {
    if (!this.reset) return;
    this.reset = false;
    this.tellStorage();
  }

  /** Deletes the records kept at launch because they couldn't be read (Sync Issues' Discard). */
  discardUnreadable(): Promise<void> {
    return this.store.discardUnreadable();
  }

  private tellStorage(): void {
    for (const listener of [...this.storageListeners]) {
      try {
        listener();
      } catch {
        // ignored: one listener's error doesn't stop the others
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.disconnects++;
    const connection = this.connection;
    this.connection = undefined;
    if (connection) {
      this.close(connection);
      connection.engine.dispose();
    }
    this.statusListeners.clear();
    this.storageListeners.clear();
    for (const s of this.lists.values()) s.dispose();
    for (const s of this.boards.values()) s.dispose();
    this.lists.clear();
    this.boards.clear();
    this.store.dispose();
  }
}
