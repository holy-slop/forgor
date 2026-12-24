import { ownerKey, type Conflict } from '../sync/conflicts';
import type { DeckBoardController } from './boardController';
import { BoardCreates } from './boardCreates';
import { BoardListCache } from './boardListCache';
import { BoardListCore, OWNER, type BoardListHost, type BoardListOptions, type BoardListSnapshot } from './boardListCore';
import { BoardMoves } from './boardMoves';
import type { RecordBatch } from './boardRecords';
import type { BoardListing } from './tagEdits';
import type { DeckBoard } from './types';

export { BoardsUnreadable, type BoardListHost, type BoardListOptions, type BoardListSnapshot } from './boardListCore';

/**
 * The account's board list, offline too (decisions 8 and 11 in docs/conflicts.md; docs/architecture.md,
 * "Local storage" and "Sync passes"):
 *
 * - `boards`: the last listing (`DeckBoard[]`), so Home, the routes and the tag views show the
 *   boards offline and at a cold start.
 * - A new board is queued (`create`) as a `createBoard` op under a temporary (negative) id and shows
 *   at once. Its own board controller queues changes under that id; they wait until the create ran
 *   (`DeckBoardController.boardCreated`). The create is stamped (`sent`) and stored before its POST,
 *   so one whose answer was lost is adopted by title and colour rather than posted twice (executor.ts,
 *   decision 8 in docs/conflicts.md). Then the board's records, conflicts and controller move to
 *   the server id (the host's `created`) and `current(temp)` leads there, so its routes follow
 *   (`controllerId` leads there as soon as the controller moves). `boardcreates` stores the queued
 *   creates and the moves not done yet: a move is forgotten in the same batch that moves the
 *   board's records, and a restart finishes the rest (the host treats one whose records already
 *   moved as done).
 * - A create is stamped only over a live listing (its `known` boards are never adopted).
 * - A board deleted or archived here before its create ran is dropped with its queue (`cancel`).
 *   Discard drops the create in the same batch as the board's records.
 * - A create the server refuses waits on a readOnly conflict (owner `{ kind: 'boards' }`): Try
 *   Again, or Discard with the board's texts to Copy. Without a conflict center it is dropped and
 *   reported (`onFailure`).
 * - `refresh({ full })` lists the boards (a live listing, for the tag edits planned over it). A full
 *   one also caches the stacks of every non-archived board whose `lastModified` differs from its
 *   cache (`board/<id>`): one stack request per changed board, so every board works offline, in tag
 *   views and tag edits too. Each listed board is also handed to the host (`listed`) to check its
 *   rights (#48).
 * - `boardcreates` that can't be read: nothing is sent, a new board is refused (`create` throws
 *   `BoardsUnreadable`), and the account's status line says why (`storageError`).
 */
export class BoardListController {
  /** The state and records the parts share. */
  private readonly core: BoardListCore;
  /** The listing and the boards' cache. */
  private readonly listing: BoardListCache;
  /** Created boards moving to their server ids. */
  private readonly mover: BoardMoves;
  /** The queued creates and their worker. */
  private readonly worker: BoardCreates;
  private readonly unregister: (() => void) | undefined;

  constructor(options: BoardListOptions) {
    this.core = new BoardListCore(options);
    this.listing = new BoardListCache(this.core);
    this.mover = new BoardMoves(this.core);
    this.worker = new BoardCreates(this.core, this.listing, this.mover);
    this.core.kick = () => this.worker.kick();
    this.unregister = options.conflicts?.register(ownerKey(OWNER), (conflict, resolution) => this.worker.resolve(conflict, resolution));
  }

  /** Connects the board controllers (the account runtime, or the demo's screen). Returns the undo. */
  attach(host: BoardListHost): () => void {
    this.core.host = host;
    return () => {
      if (this.core.host === host) this.core.host = undefined;
    };
  }

  subscribe = (listener: () => void): (() => void) => this.core.subscribe(listener);

  getSnapshot = (): BoardListSnapshot => this.core.getSnapshot();

  /** For the account's counts (unsent work). */
  pendingCount(): number {
    return this.core.snapshot.pending;
  }

  /** A refused create's or a stuck move's conflict: the create or move counts in `pendingCount`. */
  covers(conflict: Conflict): boolean {
    if (conflict.owner.kind !== 'boards') return false;
    const temp = Number(conflict.object.key);
    return this.core.creates.some((op) => op.tempId === temp) || this.core.stuck.has(temp);
  }

  /** For the account's status line: the device store's trouble. */
  storageError(): string | undefined {
    return this.core.snapshot.storage;
  }

  /** Where a board route leads: the server id of a board created here once it moved there. */
  current(id: number): number {
    return this.core.current(id);
  }

  /**
   * Where a board's controller is: as `current`, and already while it moves to its server id (the
   * account's runtime and the demo look controllers up by it, so nothing makes a second one).
   */
  controllerId(id: number): number {
    return this.core.controllerId(id);
  }

  /** The board made here as `temp` is found under `id` from now on (its controller moves there). */
  follow(temp: number, id: number): void {
    this.core.follow(temp, id);
  }

  /** Whether the board list has the temporary id (a create, or a move done or not). Unreadable creates: it may. */
  knows(temp: number): boolean {
    return this.core.blocked || this.core.moved.has(temp) || this.core.handing.has(temp) ||
      this.core.creates.some((op) => op.tempId === temp) || this.core.moves.some((m) => m.temp === temp);
  }

  /** The board as known here (listed, or created here), by its id or temporary id. */
  board(id: number): DeckBoard | undefined {
    return this.core.snapshot.boards.find((b) => b.id === this.core.current(id));
  }

  /** Resolves when every change so far is stored (waits through retries). */
  persisted(): Promise<void> {
    return this.core.persisted();
  }

  /** Restores the cached boards and the queued creates once (later calls share the run). Never rejects. */
  hydrate(): Promise<void> {
    return this.core.hydrate();
  }

  /** Finishes the moves a restart (or a failure) left (e.g. once the account's conflicts were read). */
  resume(): void {
    this.core.resume();
  }

  /**
   * Ends the holds whose conflict the center doesn't have (lost in a crash between the two writes).
   * Call once both have hydrated.
   */
  releaseOrphanHolds(): void {
    this.worker.releaseOrphanHolds();
  }

  /**
   * Lists the boards (rejects when they can't be read: the cache stays). `full`: also caches the
   * stacks of each board that changed since it was cached. Resolves with the live listing.
   */
  async refresh(options: { full?: boolean } = {}): Promise<BoardListing> {
    await this.core.hydrate();
    const listing = await this.listing.list();
    if (this.core.disposed) return listing;
    if (this.core.creates.length || this.core.moves.length) this.worker.kick();
    if (options.full) {
      await this.listing.cache(listing.boards);
      await this.listing.prune(listing.boards);
    }
    return listing;
  }

  /** A board controller committed a change of its board (`undefined`: it was archived or deleted). */
  noteCommit(id: number, board?: DeckBoard) {
    this.listing.noteCommit(id, board);
  }

  /**
   * Queues a new board; it shows at once. Returns its temporary id (its routes follow it: `current`).
   * Throws `BoardsUnreadable` while the boards created here can't be read.
   */
  create(input: { title: string; color: string }): number {
    return this.worker.create(input);
  }

  /** Sends the queued creates (also those that waited, e.g. offline) and resolves when the worker stops. */
  flush(): Promise<void> {
    return this.worker.flush();
  }

  /**
   * A create waits after a failure another try may get past (offline, server trouble, a listing
   * that failed): the sync scheduler's backoff retries. Held or refused creates (they wait for the
   * user) and a paused sign-in are not stalled; a create is refused after 5 such tries (opQueue.ts).
   */
  stalled(): boolean {
    return this.worker.stalled();
  }

  /**
   * Moves a board's controller to the server id its create got (`DeckBoardController.boardCreated`,
   * with `done` in its batch). It is found under the new id at once (`controllerId` too), so nothing
   * makes a second one meanwhile; on failure it goes back. For the account's runtime and the demo.
   */
  moveController(
    controllers: Map<number, DeckBoardController>, controller: DeckBoardController, temp: number, id: number, done?: RecordBatch,
  ): Promise<void> {
    return this.mover.moveController(controllers, controller, temp, id, done);
  }

  /** The board, not created yet, was deleted or archived here: its create and its queue go (not sent). */
  cancel(temp: number): void {
    this.worker.cancel(temp);
  }

  dispose(): void {
    this.core.disposed = true;
    this.core.writes?.dispose();
    this.unregister?.();
  }
}
