import type { Task, TaskList } from '../model';
import { tagKey } from '../model/tags';
import type { BackendAdapter } from './backends/types';
import { SyncEngine } from './engine/engine';
import { errorCategory } from './errorText';
import type { LocalMeta } from './local';
import { BoardSession } from './store/boardSession';
import { createBoard, deleteBoard, deleteLabel, mergeLabel, updateLabel } from './store/boards';
import { createList, deleteList, moveTasks, reorderLists, retagAllTasks, updateList } from './store/lists';
import { ListSession } from './store/listSession';
import { LocalStore } from './store/localStore';
import type { TableName } from './store/types';
import { ConflictCenter, type Resolution } from './sync/conflicts';
import type { Connectivity } from './sync/connectivity';
import { SyncScheduler, type SyncTarget } from './sync/scheduler';
import type { SyncStore } from './sync/store';
import type { Timers } from './sync/writeBehind';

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

/** A connected backend: its engine, the scheduler driving it, and the hooks to undo. */
interface Connection {
  backend: ConnectedBackend;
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
 * What the screens talk to: the local store, its sessions, the device-only metadata, the
 * conflicts, and at most one connected backend (`connect`), synced by a `SyncEngine` that a
 * `SyncScheduler` drives (passes on launch, on connectivity, after user edits and on `sync`).
 */
export class Workspace {
  readonly store: LocalStore;
  readonly meta: LocalMeta;
  /** Over `records` (`conflict/…`); hydrated by `start`. */
  readonly conflicts: ConflictCenter;
  private readonly now: () => string;
  private readonly date = () => new Date(this.now());
  private readonly connectivity?: Connectivity;
  private readonly log?: (message: string) => void;
  private readonly lists = new Map<string, ListSession>();
  private readonly boards = new Map<string, BoardSession>();
  private started: Promise<void> | undefined;
  /** `start` loaded the store and the conflicts; until then (or after it failed) nothing syncs. */
  private loaded = false;
  private startFailed = false;
  private connection: Connection | undefined;
  /** Open `watchComments` watches, each with the connected engine's watch while one is connected. */
  private readonly watches = new Set<Watch>();

  constructor(options: WorkspaceOptions) {
    this.meta = options.meta;
    this.now = options.now ?? (() => new Date().toISOString());
    this.connectivity = options.connectivity;
    this.log = options.log;
    this.store = new LocalStore(options.records, { timers: options.timers, newId: options.newId });
    this.conflicts = new WorkspaceConflicts(options.records, this.date, () => void this.connection?.scheduler.run());
  }

  /** Loads the store, then the conflicts. */
  start(): Promise<void> {
    this.started ??= (async () => {
      try {
        await this.store.hydrate();
        await this.conflicts.hydrate();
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

  /**
   * Syncs the store with `adapter` from now on: its engine's resolvers are registered, user edits
   * (other than drafts) and the device going online start passes, and the launch pass runs (after
   * `start`). One backend at a time: connecting another while one is connected throws. A store
   * that failed to load is never synced (a pass would pull every server object again as new rows
   * over it): connecting after a failed `start` throws, and passes wait for a `start` that loads.
   */
  connect(adapter: BackendAdapter): void {
    if (this.connection) throw new Error('A backend is already connected');
    const started = this.started;
    if (!started) throw new Error('Start the workspace before connecting a backend');
    if (this.startFailed) throw new Error('The device store could not be loaded');
    const engine = new SyncEngine({
      store: this.store,
      adapter,
      center: this.conflicts,
      now: this.date,
      log: this.log,
      onNotice: (containerId, message) => (this.existingListSession(containerId) ?? this.existingBoardSession(containerId))?.note(message),
      onListRemoved: (listId) => {
        this.meta.removeList(listId).catch((error) => this.log?.(`sync: forgetting a list failed: ${errorCategory(error)}`));
      },
      onBoardRemoved: (boardId) => {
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
    const scheduler = new SyncScheduler(target, this.connectivity, { now: this.date, ready: () => started, log: this.log });
    this.connection = {
      backend: { id: adapter.id, label: adapter.label, lists: !!adapter.lists, boards: !!adapter.boards },
      engine,
      scheduler,
      settled: () => running.catch(() => undefined),
      close: [
        engine.attach(),
        this.store.subscribeEdits((tables) => {
          if ([...tables].some((table) => !LOCAL_ONLY.has(table))) scheduler.noteEdit();
        }),
      ],
    };
    for (const watch of this.watches) watch.off = engine.watch(watch.cardId);
    scheduler.start();
  }

  /**
   * Stops syncing: no pass starts from now on, the running one finishes, then the engine lets go.
   * Rows keep their sync metadata (part 5 asks whether to remove or keep them).
   */
  async disconnect(): Promise<void> {
    const connection = this.connection;
    if (!connection) return;
    this.connection = undefined;
    this.close(connection);
    await connection.settled();
    connection.engine.dispose();
  }

  /** A pass now (or the follow-up after the running one); resolves at once when nothing is connected. */
  sync(options: { full?: boolean } = {}): Promise<void> {
    return this.connection?.scheduler.run({ full: options.full }) ?? Promise.resolve();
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
    if (!s) this.lists.set(listId, (s = new ListSession(this.store, listId, this.now)));
    return s;
  }

  boardSession(boardId: string): BoardSession {
    let s = this.boards.get(boardId);
    if (!s) this.boards.set(boardId, (s = new BoardSession(this.store, boardId, this.now)));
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

  /** On the connected backend when it has lists, else on the device. */
  createList(input: { name: string; color: string; icon?: string }): string {
    const backend = this.connection?.backend;
    return this.store.transact((tx) => createList(tx, input, backend?.lists ? backend.id : undefined));
  }

  updateList(id: string, patch: Partial<Pick<TaskList, 'name' | 'color' | 'icon' | 'order'>>): void {
    this.store.transact((tx) => updateList(tx, id, patch));
  }

  reorderLists(ids: readonly string[]): void {
    this.store.transact((tx) => reorderLists(tx, ids));
  }

  async deleteList(id: string): Promise<void> {
    this.store.transact((tx) => deleteList(tx, id));
    this.lists.get(id)?.dispose();
    this.lists.delete(id);
    await this.meta.removeList(id);
  }

  /** On the connected backend when it has boards, else on the device. */
  createBoard(input: { title: string; color: string }): string {
    const backend = this.connection?.backend;
    return this.store.transact((tx) => createBoard(tx, input, backend?.boards ? backend.id : undefined));
  }

  async deleteBoard(id: string): Promise<void> {
    this.store.transact((tx) => deleteBoard(tx, id));
    this.boards.get(id)?.dispose();
    this.boards.delete(id);
    await this.meta.forgetBoard(id);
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

  dispose(): void {
    const connection = this.connection;
    this.connection = undefined;
    if (connection) {
      this.close(connection);
      connection.engine.dispose();
    }
    for (const s of this.lists.values()) s.dispose();
    for (const s of this.boards.values()) s.dispose();
    this.lists.clear();
    this.boards.clear();
    this.store.dispose();
  }
}
