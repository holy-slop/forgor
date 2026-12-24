import { errorCategory, errorText } from '../errorText';
import { runInSession } from '../session';
import { conflictId, ownerKey, type Conflict, type ConflictCenter, type ConflictOwner, type Resolution } from '../sync/conflicts';
import type { SyncStore } from '../sync/store';
import { WriteBehind, type Timers } from '../sync/writeBehind';
import type { DeckBoardController } from './boardController';
import { boardKey, BoardRecordsUnreadable, opPrefix, type RecordBatch, type StoredOp } from './boardRecords';
import { RIGHTS_LOST } from './conflicts';
import { normalizeColor } from './dates';
import { runOp, sentStamp } from './executor';
import { classifyFailure, opTexts } from './opQueue';
import type { DeckOp } from './ops';
import { liveListing, type BoardListing } from './tagEdits';
import type { DeckApi, DeckBoard } from './types';

/**
 * The account's board list, offline too (spec decisions 8 and 11, "Persistence (SyncStore)",
 * "Connectivity and scheduling"):
 *
 * - `boards`: the last listing (`DeckBoard[]`), so Home, the routes and the tag views show the
 *   boards offline and at a cold start.
 * - A new board is queued (`create`) as a `createBoard` op under a temporary (negative) id and shows
 *   at once. Its own board controller queues changes under that id; they wait until the create ran
 *   (`DeckBoardController.boardCreated`). The create is stamped (`sent`) and stored before its POST,
 *   so one whose answer was lost is adopted by title and colour rather than posted twice (decision 8,
 *   executor.ts). Then the board's records, conflicts and controller move to the server id (the
 *   host's `created`) and `current(temp)` leads there, so its routes follow (`controllerId` leads
 *   there as soon as the controller moves). `boardcreates` stores the queued creates and the moves
 *   not done yet: a move is forgotten in the same batch that moves the board's records, and a
 *   restart finishes the rest (the host treats one whose records already moved as done).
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

export interface BoardListSnapshot {
  /** The listed boards, then those created here (temporary ids until their create ran). */
  boards: DeckBoard[];
  /** Listed or read from the cache at least once. */
  loaded: boolean;
  /** Board creates not done yet (also held or refused ones, and unreadable ones). */
  pending: number;
  /** The device store's trouble while it lasts. */
  storage?: string;
  /** Why the last listing failed (display text; never for being offline). A listing clears it. */
  error?: string;
}

/** Where the board list's boards meet their controllers: the account's runtime (or the demo's screen). */
export interface BoardListHost {
  /**
   * The board made here as `temp` is `id` on the server: its controller, records and conflicts move
   * there before its queue is sent, and `done` (the board list without the move) is stored in the
   * same batch. Already moved (a restart came after that batch), only `done` is stored. Rejects when
   * nothing could be moved (tried again later).
   */
  created(temp: number, id: number, board: DeckBoard, done: RecordBatch): Promise<void>;
  /**
   * The board's create was discarded: its controller, records and conflicts go, in the same batch
   * as `done` (the board list without the create). Rejects when they couldn't (nothing changed).
   */
  discarded(temp: number, done: RecordBatch): Promise<void>;
  /** A board as listed: its queued changes may need rights it no longer gives (#48). */
  listed?(board: DeckBoard): void;
  /** The board's controller, if one was made (a full sync refreshes it instead of writing its cache). */
  controller?(id: number): DeckBoardController | undefined;
}

export interface BoardListOptions {
  api: DeckApi;
  /** The cache and the queued creates. Absent: memory only, and a full sync caches nothing. */
  records?: SyncStore;
  /** Where a refused create waits. Absent: it is dropped and reported. */
  conflicts?: ConflictCenter;
  now?: () => Date;
  /** Never receives board names, URLs or raw error messages. */
  log?: (message: string) => void;
  /** A refused create's notice (without a conflict center). */
  onFailure?: (message: string) => void;
  /** The records' retry timers (tests). */
  timers?: Timers;
  /** A board was queued here (the sync scheduler's `noteEdit`). */
  onEdit?: () => void;
}

type CreateOp = Extract<DeckOp, { kind: 'createBoard' }>;

/** A create that ran: the board's records and controller still have to move to its server id. */
interface Move {
  temp: number;
  id: number;
  title: string;
  color: string;
}

interface StoredCreates {
  ops: CreateOp[];
  moves: Move[];
}

const BOARDS = 'boards';
const CREATES = 'boardcreates';
const OWNER: ConflictOwner = { kind: 'boards' };
const UNREADABLE = "Boards created on this device couldn't be read.";
const PERSIST_FAILED = "Changes couldn't be saved on this device.";
const STUCK = "Changes to a new board couldn't be read on this device.";

/** A new board while the boards created on this device can't be read (they'd be overwritten). */
export class BoardsUnreadable extends Error {
  constructor() {
    super(UNREADABLE);
    this.name = 'BoardsUnreadable';
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === 'string';

function isBoards(v: unknown): v is DeckBoard[] {
  return Array.isArray(v) && v.every((b) => isObject(b) && num(b.id) && str(b.title) && Array.isArray(b.labels));
}

function isCreates(v: unknown): v is StoredCreates {
  const op = (o: unknown) => isObject(o) && o.kind === 'createBoard' && num(o.tempId) && str(o.title) && str(o.color) &&
    str(o.opId) && num(o.attempts) && (o.hold === undefined || (isObject(o.hold) && str(o.hold.conflict))) &&
    (o.refused === undefined || str(o.refused)) &&
    (o.sent === undefined || (isObject(o.sent) && str(o.sent.at) && Array.isArray(o.sent.known) && o.sent.known.every(num)));
  const move = (m: unknown) => isObject(m) && num(m.temp) && num(m.id) && str(m.title) && str(m.color);
  return isObject(v) && Array.isArray(v.ops) && v.ops.every(op) && Array.isArray(v.moves) && v.moves.every(move);
}

/** A board as known before (or without) a listing that has it. */
const newBoard = (id: number, title: string, color: string): DeckBoard => ({ id, title, color, archived: false, labels: [], canManage: true });

/** A random op id part: op ids stay unique across restarts. */
const randomId = () => Math.random().toString(36).slice(2, 12);

export class BoardListController {
  private listed: DeckBoard[] = [];
  private creates: CreateOp[] = [];
  private moves: Move[] = [];
  /** Temporary id -> server id, once the board's records and controller moved there. */
  private readonly moved = new Map<number, number>();
  /** Temporary id -> server id while the board's controller moves there (`controllerId`). */
  private readonly handing = new Map<number, number>();
  /** A live listing came in this session: creates are stamped over it (their `known` boards). */
  private live = false;
  /** Moves and discards in progress: what is marked meanwhile is written after them. */
  private holding = 0;
  /** Creates being discarded: never sent. */
  private readonly dropping = new Set<number>();
  /** The create whose POST is out (it can't be cancelled meanwhile). */
  private sending: number | undefined;
  /**
   * Creates whose drop couldn't be stored (the status line says why until one is stored): the worker
   * tries them again when it next runs (a flush, the store's recovery); a board change doesn't.
   */
  private readonly failedDrops = new Set<number>();
  /**
   * Moves whose board records can't be read: left as they are (a restart tries again), skipped by the
   * worker, and waiting on a readOnly conflict whose Discard drops them (`discardMove`).
   */
  private readonly stuck = new Set<number>();
  /** Moves and discards run one at a time: each builds its `boardcreates` row after the last one. */
  private section: Promise<unknown> = Promise.resolve();
  private snapshot: BoardListSnapshot = { boards: [], loaded: false, pending: 0 };
  private readonly listeners = new Set<() => void>();
  private readonly writes: WriteBehind | undefined;
  private readonly early = new Set<string>();
  private hydration: Promise<void> | null = null;
  private hydrated = false;
  /** `boardcreates` couldn't be read: nothing is sent, and it is never overwritten. */
  private blocked = false;
  private persistError: string | undefined;
  private host: BoardListHost | undefined;
  private working: Promise<void> | null = null;
  /** The worker stopped with work left (offline, store trouble): only a new start resumes it. */
  private stopped = false;
  /** The worker's last run stopped on a failure another try may get past (`stalled`). */
  private retryWanted = false;
  private disposed = false;
  private nextTemp = -Date.now();
  private seq = 0;
  private readonly prefix = randomId();
  private readonly now: () => Date;
  private readonly unregister: (() => void) | undefined;

  constructor(private readonly options: BoardListOptions) {
    this.now = options.now ?? (() => new Date());
    if (options.records) {
      this.writes = new WriteBehind(options.records, {
        build: (tokens) => this.build(tokens),
        timers: options.timers,
        onFailure: (err) => {
          if (err !== undefined) this.log(`persist failed: ${errorCategory(err)}`);
          const message = err === undefined ? undefined : PERSIST_FAILED;
          if (message !== this.persistError) {
            this.persistError = message;
            this.publish();
          }
          if (err === undefined && (this.creates.length || this.moves.length)) this.kick();
        },
      });
    }
    this.unregister = options.conflicts?.register(ownerKey(OWNER), (conflict, resolution) => this.resolve(conflict, resolution));
  }

  /** Connects the board controllers (the account runtime, or the demo's screen). Returns the undo. */
  attach(host: BoardListHost): () => void {
    this.host = host;
    return () => {
      if (this.host === host) this.host = undefined;
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): BoardListSnapshot => this.snapshot;

  /** For the account's counts (unsent work). */
  pendingCount(): number {
    return this.snapshot.pending;
  }

  /** A refused create's or a stuck move's conflict: the create or move counts in `pendingCount`. */
  covers(conflict: Conflict): boolean {
    if (conflict.owner.kind !== 'boards') return false;
    const temp = Number(conflict.object.key);
    return this.creates.some((op) => op.tempId === temp) || this.stuck.has(temp);
  }

  /** For the account's status line: the device store's trouble. */
  storageError(): string | undefined {
    return this.snapshot.storage;
  }

  /** Where a board route leads: the server id of a board created here once it moved there. */
  current(id: number): number {
    return this.moved.get(id) ?? id;
  }

  /**
   * Where a board's controller is: as `current`, and already while it moves to its server id (the
   * account's runtime and the demo look controllers up by it, so nothing makes a second one).
   */
  controllerId(id: number): number {
    return this.handing.get(id) ?? this.current(id);
  }

  /** The board made here as `temp` is found under `id` from now on (its controller moves there). */
  follow(temp: number, id: number): void {
    this.handing.set(temp, id);
  }

  /** Whether the board list has the temporary id (a create, or a move done or not). Unreadable creates: it may. */
  knows(temp: number): boolean {
    return this.blocked || this.moved.has(temp) || this.handing.has(temp) ||
      this.creates.some((op) => op.tempId === temp) || this.moves.some((m) => m.temp === temp);
  }

  /** The board as known here (listed, or created here), by its id or temporary id. */
  board(id: number): DeckBoard | undefined {
    return this.snapshot.boards.find((b) => b.id === this.current(id));
  }

  private log(message: string) {
    this.options.log?.(`boards: ${message}`);
  }

  private publish() {
    const moving = new Set(this.moves.map((m) => m.id));
    const boards = [
      ...this.listed.filter((b) => !moving.has(b.id)),
      ...this.moves.map((m) => newBoard(m.temp, m.title, m.color)),
      ...this.creates.map((op) => newBoard(op.tempId, op.title, op.color)),
    ];
    this.snapshot = {
      boards,
      loaded: this.snapshot.loaded,
      pending: this.creates.length + this.stuck.size + (this.blocked ? 1 : 0),
      storage: this.blocked ? UNREADABLE : this.stuck.size ? STUCK
        : this.persistError ?? (this.failedDrops.size ? PERSIST_FAILED : undefined),
      ...(this.snapshot.error ? { error: this.snapshot.error } : {}),
    };
    for (const l of [...this.listeners]) l();
  }

  // -- records ---------------------------------------------------------------------------------

  private mark(token: string) {
    if (!this.writes) return;
    if (!this.hydrated || this.holding) this.early.add(token);
    else this.writes.mark(token);
  }

  /** Runs `task` after the moves and discards before it. */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.section.then(task, task);
    this.section = run.catch(() => undefined);
    return run;
  }

  /** A move or discard ended: what was marked meanwhile is written now. */
  private release() {
    if (--this.holding || !this.hydrated) return;
    for (const token of this.early) this.writes?.mark(token);
    this.early.clear();
  }

  /** The `boardcreates` row with these creates and moves, for a batch of the host's. */
  private createsRow(ops: CreateOp[], moves: Move[]): RecordBatch {
    if (!this.writes || this.blocked) return { puts: [], deletes: [] };
    return { puts: [{ key: CREATES, value: { ops, moves } satisfies StoredCreates }], deletes: [] };
  }

  private build(tokens: readonly string[]) {
    const puts: { key: string; value: unknown }[] = [];
    if (tokens.includes(BOARDS)) puts.push({ key: BOARDS, value: this.listed });
    if (tokens.includes(CREATES) && !this.blocked) puts.push({ key: CREATES, value: { ops: this.creates, moves: this.moves } satisfies StoredCreates });
    return { puts, deletes: [] };
  }

  /** Resolves when every change so far is stored (waits through retries). */
  persisted(): Promise<void> {
    return this.writes?.persisted() ?? Promise.resolve();
  }

  /** Everything marked is stored now; false when a write failed (the store's recovery restarts the worker). */
  private async stored(): Promise<boolean> {
    if (!this.writes) return true;
    while (!this.writes.idle) if (!(await this.writes.settle())) return false;
    return true;
  }

  /** Restores the cached boards and the queued creates once (later calls share the run). Never rejects. */
  hydrate(): Promise<void> {
    this.hydration ??= this.restore();
    return this.hydration;
  }

  private async restore(): Promise<void> {
    const records = this.options.records;
    if (records) {
      const listed = await records.get<unknown>(BOARDS).catch(() => undefined);
      // A listing that came meanwhile is newer.
      if (isBoards(listed) && !this.snapshot.loaded) {
        this.listed = listed;
        this.snapshot = { ...this.snapshot, loaded: true };
      }
      try {
        const stored = await records.get<unknown>(CREATES);
        if (isCreates(stored)) {
          this.creates = [...stored.ops, ...this.creates];
          this.moves = [...stored.moves, ...this.moves];
        } else if (stored !== undefined) {
          this.blocked = true;
        }
      } catch (err) {
        this.log(`hydrate failed: ${errorCategory(err)}`);
        this.blocked = true;
      }
      const temps = [...this.creates.map((op) => op.tempId), ...this.moves.map((m) => m.temp)];
      this.nextTemp = Math.min(this.nextTemp, ...temps.map((t) => t - 1));
    }
    this.hydrated = true;
    for (const token of this.early) this.writes?.mark(token);
    this.early.clear();
    this.publish();
    // Moves a restart cut short need no network: finish them.
    this.resume();
  }

  /** Finishes the moves a restart (or a failure) left (e.g. once the account's conflicts were read). */
  resume(): void {
    if (this.moves.length) this.kick();
  }

  /**
   * Ends the holds whose conflict the center doesn't have (lost in a crash between the two writes).
   * Call once both have hydrated.
   */
  releaseOrphanHolds(): void {
    const center = this.options.conflicts;
    let released = false;
    this.creates = this.creates.map((op) => {
      if (!op.hold || center?.has(op.hold.conflict)) return op;
      released = true;
      const { hold: _, ...free } = op;
      return free;
    });
    if (!released) return;
    this.mark(CREATES);
    this.publish();
    this.kick();
  }

  // -- listing -----------------------------------------------------------------------------------

  /**
   * Lists the boards (rejects when they can't be read: the cache stays). `full`: also caches the
   * stacks of each board that changed since it was cached. Resolves with the live listing.
   */
  async refresh(options: { full?: boolean } = {}): Promise<BoardListing> {
    await this.hydrate();
    const listing = await this.list();
    if (this.disposed) return listing;
    if (this.creates.length || this.moves.length) this.kick();
    if (options.full) {
      await this.cache(listing.boards);
      await this.prune(listing.boards);
    }
    return listing;
  }

  /** Lists the boards and stores the listing (rejects when they can't be read). */
  private async list(): Promise<BoardListing> {
    let listing: BoardListing;
    try {
      listing = await liveListing(() => runInSession(this.options.api.session, () => this.options.api.listBoards()));
    } catch (err) {
      if (!this.disposed) {
        const error = errorCategory(err) === 'offline' ? undefined : errorText(err);
        if (error !== this.snapshot.error) {
          this.snapshot = { ...this.snapshot, error };
          this.publish();
        }
      }
      throw err;
    }
    if (this.disposed) return listing;
    this.listed = [...listing.boards];
    this.live = true;
    this.snapshot = { ...this.snapshot, loaded: true, error: undefined };
    this.mark(BOARDS);
    this.publish();
    for (const board of listing.boards) this.host?.listed?.(board);
    return listing;
  }

  /** Decision 11: each non-archived board whose `lastModified` differs from its cache is read and cached. */
  private async cache(boards: readonly DeckBoard[]): Promise<void> {
    const records = this.options.records;
    if (!records) return;
    for (const board of boards) {
      if (board.archived || this.disposed) continue;
      const controller = this.host?.controller?.(board.id);
      try {
        if (controller) {
          const shown = controller.getSnapshot();
          if (!shown.loadedOnce || shown.board.lastModified !== board.lastModified) await controller.refresh();
          continue;
        }
        const cached = await records.get<{ board?: { lastModified?: unknown } }>(boardKey(board.id)).catch(() => undefined);
        if (board.lastModified !== undefined && cached?.board?.lastModified === board.lastModified) continue;
        const stacks = await runInSession(this.options.api.session, () => this.options.api.listStacks(board.id));
        await records.batch([{ key: boardKey(board.id), value: { board, stacks } }]);
      } catch (err) {
        const category = errorCategory(err);
        this.log(`caching a board failed: ${category}`);
        if (category === 'offline' || category === 'auth' || category === 'cancelled') return;
      }
    }
  }

  /**
   * After a full listing: the cached cards (`board/<id>`) and comments (`comments/<id>/…`) of boards
   * no longer listed (deleted, archived or unshared in the cloud) go, unless the board still has
   * queued changes, a create or move here, conflicts, or a live controller. Unreadable rows stay.
   */
  private async prune(listed: readonly DeckBoard[]): Promise<void> {
    const records = this.options.records;
    if (!records || this.disposed) return;
    const shown = new Set(listed.map((b) => b.id));
    const conflicts = this.options.conflicts?.getSnapshot().conflicts ?? [];
    const queued = async (id: number) => {
      let corrupt = false;
      const ops = await records.scan(opPrefix(id), { onCorrupt: () => { corrupt = true; } });
      return ops.length > 0 || corrupt;
    };
    const needed = async (id: number) =>
      this.creates.some((op) => op.tempId === id) || this.moves.some((m) => m.id === id || m.temp === id) ||
      conflicts.some((c) => c.owner.kind === 'board' && c.owner.id === id) || !!this.host?.controller?.(id) ||
      (await queued(id));
    try {
      const rows = [...(await records.scan('board/', { onCorrupt: () => undefined })),
        ...(await records.scan('comments/', { onCorrupt: () => undefined }))];
      const byBoard = new Map<number, string[]>();
      for (const { key } of rows) {
        const id = Number(key.split('/')[1]);
        if (!Number.isSafeInteger(id) || shown.has(id)) continue;
        byBoard.set(id, [...(byBoard.get(id) ?? []), key]);
      }
      const deletes: string[] = [];
      let removed = 0;
      for (const [id, keys] of byBoard) {
        if (await needed(id)) continue;
        deletes.push(...keys);
        removed++;
      }
      if (!deletes.length || this.disposed) return;
      await records.batch([], deletes);
      this.log(`removed the cache of ${removed} boards no longer listed`);
    } catch (err) {
      this.log(`removing caches failed: ${errorCategory(err)}`);
    }
  }

  /** A board controller committed a change of its board (`undefined`: it was archived or deleted). */
  noteCommit(id: number, board?: DeckBoard) {
    const at = this.listed.findIndex((b) => b.id === id);
    if (at < 0) return;
    this.listed = board ? this.listed.map((b, i) => (i === at ? board : b)) : this.listed.filter((_, i) => i !== at);
    this.mark(BOARDS);
    this.publish();
  }

  // -- creates -----------------------------------------------------------------------------------

  /**
   * Queues a new board; it shows at once. Returns its temporary id (its routes follow it: `current`).
   * Throws `BoardsUnreadable` while the boards created here can't be read.
   */
  create(input: { title: string; color: string }): number {
    if (this.blocked) throw new BoardsUnreadable();
    const tempId = this.nextTemp--;
    const op: CreateOp = {
      kind: 'createBoard', tempId, title: input.title, color: normalizeColor(input.color),
      opId: `${this.prefix}-${++this.seq}`, attempts: 0,
    };
    this.creates = [...this.creates, op];
    this.mark(CREATES);
    this.publish();
    this.kick();
    this.options.onEdit?.();
    return tempId;
  }

  /** Sends the queued creates (also those that waited, e.g. offline) and resolves when the worker stops. */
  async flush(): Promise<void> {
    if (this.creates.length || this.moves.length) this.kick();
    while (this.working) await this.working;
  }

  /**
   * A create waits after a failure another try may get past (offline, server trouble, a listing
   * that failed): the sync scheduler's backoff retries. Held or refused creates (they wait for the
   * user) and a paused sign-in are not stalled; a create is refused after 5 such tries (opQueue.ts).
   */
  stalled(): boolean {
    return this.retryWanted && !this.working && !this.disposed && this.next() !== undefined;
  }

  private kick() {
    if (this.working || this.disposed) return;
    this.stopped = false;
    this.retryWanted = false;
    this.working = Promise.resolve().then(() => this.work()).finally(() => {
      this.working = null;
      if (!this.stopped && (this.nextMove() || this.nextDrop() !== undefined || this.next())) this.kick();
    });
  }

  /** The first move that may be done: not one whose records can't be read. */
  private nextMove(): Move | undefined {
    return this.moves.find((m) => !this.stuck.has(m.temp));
  }

  /** A create whose drop couldn't be stored before (forgotten once its create is gone). */
  private nextDrop(): number | undefined {
    for (const temp of this.failedDrops) {
      if (this.creates.some((o) => o.tempId === temp)) return temp;
      this.failedDrops.delete(temp);
    }
    return undefined;
  }

  private stop() {
    this.stopped = true;
  }

  /** The first create that may be sent: not held, not refused, not being dropped. */
  private next(): CreateOp | undefined {
    return this.creates.find((op) => !op.hold && op.refused === undefined && !this.dropping.has(op.tempId));
  }

  private replace(op: CreateOp) {
    this.creates = this.creates.map((o) => (o.opId === op.opId ? op : o));
    this.mark(CREATES);
  }

  private async work(): Promise<void> {
    await this.hydrate();
    while (!this.disposed) {
      if (this.blocked) return this.stop();
      const move = this.nextMove();
      if (move) {
        if (!(await this.stored()) || !(await this.move(move))) return this.stop();
        continue;
      }
      const failed = this.nextDrop();
      if (failed !== undefined) {
        if (!(await this.drop(failed))) return this.stop();
        continue;
      }
      if (!this.next()) return;
      if (!(await this.stored())) return this.stop();
      const op = this.next(); // again: it may have been dropped meanwhile
      if (!op) continue;
      if (await this.removedHere(op.tempId)) {
        // A drop that couldn't be stored waits for the store's recovery or the next flush.
        if (!(await this.drop(op.tempId))) return this.stop();
        continue;
      }
      if (!op.sent) {
        // Only a live listing tells which boards exist already: they are never adopted.
        if (!this.live) {
          try {
            await this.list();
          } catch (err) {
            const category = errorCategory(err);
            this.log(`create waits for a listing: ${category}`);
            this.retryWanted = category !== 'auth' && category !== 'cancelled';
            return this.stop();
          }
          continue;
        }
        // Stamped and stored before its POST (decision 8): a lost answer is adopted later.
        const known = this.listed.map((b) => b.id);
        this.replace({ ...op, sent: sentStamp(op, { board: newBoard(op.tempId, op.title, op.color), stacks: [] }, this.now(), (id) => id, known) });
        continue;
      }
      if (!(await this.send(op))) return this.stop();
    }
  }

  /** Runs the create (executor.ts). False: the worker stops (offline, or not stored). */
  private async send(op: CreateOp): Promise<boolean> {
    let id: number | undefined;
    this.sending = op.tempId;
    try {
      await runOp(this.options.api, op, {
        resolveId: (x) => x,
        confirmed: () => ({ board: newBoard(op.tempId, op.title, op.color), stacks: [] }),
        now: () => this.now(),
        created: (_temp, made) => { id = made; },
        taken: (made) => this.moves.some((m) => m.id === made) || [...this.moved.values()].includes(made),
      });
    } catch (err) {
      return this.failed(op, err);
    } finally {
      this.sending = undefined;
    }
    if (this.disposed || id === undefined) return false;
    this.creates = this.creates.filter((o) => o.opId !== op.opId);
    this.moves = [...this.moves, { temp: op.tempId, id, title: op.title, color: op.color }];
    this.mark(CREATES);
    this.publish();
    this.log('created a board');
    return true;
  }

  /** What a failed create does next (opQueue.ts `classifyFailure`). False: the worker stops. */
  private async failed(op: CreateOp, err: unknown): Promise<boolean> {
    const failure = classifyFailure(op, err);
    if (failure.kind === 'wait') {
      this.log(`create waits: ${failure.category}`);
      if (failure.attempts !== op.attempts) this.replace({ ...op, attempts: failure.attempts });
      this.retryWanted = failure.category !== 'auth' && failure.category !== 'cancelled';
      return false;
    }
    const reason = failure.kind === 'refuse' ? failure.reason : 'It was refused.';
    this.log(`create refused: ${failure.kind === 'refuse' ? failure.category : failure.kind}`);
    return this.refuse(op, `Couldn't add the board "${op.title}". ${reason}`);
  }

  /**
   * A refused create waits on a readOnly conflict (Try Again, Discard; the board's texts to Copy),
   * stored before its hold. Without a center it is dropped and reported.
   */
  private async refuse(op: CreateOp, message: string): Promise<boolean> {
    const center = this.options.conflicts;
    if (!center) {
      this.options.onFailure?.(message);
      return this.drop(op.tempId);
    }
    const id = conflictId(OWNER, `board:${op.tempId}`, 'readOnly');
    try {
      await center.record({
        id, owner: OWNER, kind: 'readOnly',
        object: { type: 'board', key: String(op.tempId), title: op.title, where: 'Boards' },
        options: RIGHTS_LOST, detail: { texts: await this.texts(op), reason: 'createRefused' },
      });
    } catch (err) {
      this.log(`conflict record failed: ${errorCategory(err)}`);
      return false;
    }
    this.replace({ ...op, attempts: 0, hold: { conflict: id } });
    this.publish();
    return true;
  }

  /** The board's name and its queued card and comment texts (from its stored queue). */
  private async texts(op: Pick<CreateOp, 'tempId' | 'title'>): Promise<string[]> {
    const rows = await this.options.records?.scan<StoredOp>(opPrefix(op.tempId), { onCorrupt: () => undefined }).catch(() => []) ?? [];
    return [...new Set([op.title, ...opTexts(rows.flatMap((r) => (r.value?.op ? [r.value.op] : [])))])];
  }

  /**
   * The create ran: the board's records and controller move to its id, then its routes lead there.
   * The move is forgotten in the same batch (the host stores `done` with the board's records).
   */
  private move(move: Move): Promise<boolean> {
    return this.exclusive(() => this.moveNow(move));
  }

  private async moveNow(move: Move): Promise<boolean> {
    const board = this.listed.find((b) => b.id === move.id) ?? newBoard(move.id, move.title, move.color);
    this.holding++;
    try {
      if (!(await this.stored())) return false;
      await this.host?.created(move.temp, move.id, board, this.createsRow(this.creates, this.moves.filter((m) => m !== move)));
    } catch (err) {
      this.handing.delete(move.temp);
      this.log(`moving a created board failed: ${errorCategory(err)}`);
      if (!(err instanceof BoardRecordsUnreadable)) return false;
      // It stays as it is; the others go on.
      await this.stick(move);
      return true;
    } finally {
      this.release();
    }
    if (this.disposed) return false;
    // It had waited on unreadable records before (a restart read them): that conflict goes.
    this.stuck.delete(move.temp);
    const waited = conflictId(OWNER, `board:${move.temp}`, 'readOnly');
    if (this.options.conflicts?.has(waited)) {
      await this.options.conflicts.drop(waited).catch((err) => this.log(`dropping a conflict failed: ${errorCategory(err)}`));
    }
    this.moves = this.moves.filter((m) => m !== move);
    this.moved.set(move.temp, move.id);
    this.handing.delete(move.temp);
    if (!this.listed.some((b) => b.id === move.id)) this.listed = [...this.listed, board];
    this.mark(BOARDS);
    this.mark(CREATES);
    this.publish();
    return true;
  }

  /**
   * Moves a board's controller to the server id its create got (`DeckBoardController.boardCreated`,
   * with `done` in its batch). It is found under the new id at once (`controllerId` too), so nothing
   * makes a second one meanwhile; on failure it goes back. For the account's runtime and the demo.
   */
  async moveController(
    controllers: Map<number, DeckBoardController>, controller: DeckBoardController, temp: number, id: number, done?: RecordBatch,
  ): Promise<void> {
    this.follow(temp, id);
    controllers.delete(temp);
    controllers.set(id, controller);
    try {
      await controller.boardCreated(id, done);
    } catch (err) {
      this.handing.delete(temp);
      controllers.delete(id);
      controllers.set(temp, controller);
      throw err;
    }
  }

  /**
   * A move whose board records can't be read: counted, shown on the status line, and waiting on a
   * readOnly conflict (Discard; the board's readable texts to Copy).
   */
  private async stick(move: Move): Promise<void> {
    this.stuck.add(move.temp);
    this.publish();
    const center = this.options.conflicts;
    if (!center) return;
    const id = conflictId(OWNER, `board:${move.temp}`, 'readOnly');
    try {
      await center.record({
        id, owner: OWNER, kind: 'readOnly',
        object: { type: 'board', key: String(move.temp), title: move.title, where: 'Boards' },
        options: [{ id: 'discard', label: 'Discard' }],
        detail: { texts: await this.texts({ tempId: move.temp, title: move.title }), reason: 'unreadable' },
      });
    } catch (err) {
      this.log(`conflict record failed: ${errorCategory(err)}`);
    }
  }

  /**
   * Discard on a move whose records can't be read: the board's records here go (the unreadable ones
   * too) with the move, in one batch; the board itself exists on the server and shows from there.
   */
  private discardMove(move: Move): Promise<void> {
    return this.exclusive(async () => {
      this.holding++;
      try {
        await this.stored();
        const done = this.createsRow(this.creates, this.moves.filter((m) => m !== move));
        if (this.host) await this.host.discarded(move.temp, done);
        else if (done.puts.length) await this.options.records?.batch(done.puts, done.deletes);
        this.moves = this.moves.filter((m) => m !== move);
        this.stuck.delete(move.temp);
        this.moved.set(move.temp, move.id);
        if (!this.listed.some((b) => b.id === move.id)) this.listed = [...this.listed, newBoard(move.id, move.title, move.color)];
        this.mark(BOARDS);
        this.mark(CREATES);
      } finally {
        this.release();
        this.publish();
      }
    });
  }

  /** The `ConflictCenter`'s resolution of a refused create (Try Again, Discard) or of a move that can't be read (Discard). */
  private async resolve(conflict: Conflict, resolution: Resolution): Promise<void> {
    const choice = resolution.kind === 'option' ? resolution.option : undefined;
    const op = this.creates.find((o) => o.hold?.conflict === conflict.id);
    if (!op) {
      const move = this.moves.find((m) => conflictId(OWNER, `board:${m.temp}`, 'readOnly') === conflict.id);
      if (!move) return;
      if (choice !== 'discard') throw new Error(`The resolution does not fit the conflict (${conflict.kind}).`);
      return this.discardMove(move);
    }
    if (choice === 'retry') {
      const { hold: _, ...free } = op;
      this.replace({ ...free, attempts: 0 });
      this.publish();
      this.kick();
    } else if (choice === 'discard') {
      await this.discard(op.tempId);
    } else {
      throw new Error(`The resolution does not fit the conflict (${conflict.kind}).`);
    }
  }

  /**
   * The create goes, and with it the board and every change queued on it: in one batch (the host
   * stores the board list without the create with the board's records). Rejects when that batch
   * couldn't be stored: nothing changed.
   */
  private async discard(temp: number): Promise<void> {
    this.dropping.add(temp);
    try {
      await this.exclusive(async () => {
        this.holding++;
        try {
          await this.stored();
          const done = this.createsRow(this.creates.filter((o) => o.tempId !== temp), this.moves);
          if (this.host) await this.host.discarded(temp, done);
          else if (done.puts.length) await this.options.records?.batch(done.puts, done.deletes);
          this.creates = this.creates.filter((o) => o.tempId !== temp);
          this.failedDrops.delete(temp);
          this.mark(CREATES);
        } finally {
          this.release();
        }
      });
    } finally {
      this.dropping.delete(temp);
      this.publish();
    }
  }

  /**
   * Discards the create outside a resolution: its conflict (if refused) goes too. False when that
   * couldn't be stored: the create stays, and the status line says why until a drop succeeds.
   */
  private async drop(temp: number): Promise<boolean> {
    const op = this.creates.find((o) => o.tempId === temp);
    try {
      await this.discard(temp);
    } catch (err) {
      this.log(`discarding a board failed: ${errorCategory(err)}`);
      this.failedDrops.add(temp);
      this.publish();
      return false;
    }
    if (op?.hold) await this.options.conflicts?.drop(op.hold.conflict).catch((err) => this.log(`dropping a conflict failed: ${errorCategory(err)}`));
    return true;
  }

  /** The board, not created yet, was deleted or archived here: its create and its queue go (not sent). */
  cancel(temp: number): void {
    // One that failed is tried again by the worker (`removedHere`), not on every change of the board.
    if (this.sending === temp || this.dropping.has(temp) || this.failedDrops.has(temp) ||
      !this.creates.some((o) => o.tempId === temp)) return;
    this.log('dropped a board deleted before its create ran');
    void this.drop(temp);
  }

  /** The board's queue ends in its removal (deleted or archived before its create ran). */
  private async removedHere(temp: number): Promise<boolean> {
    const shown = this.host?.controller?.(temp);
    if (shown) return !!shown.getSnapshot().removed;
    const rows = await this.options.records?.scan<StoredOp>(opPrefix(temp), { onCorrupt: () => undefined }).catch(() => []) ?? [];
    return rows.some((r) => (r.value?.op.kind === 'deleteBoard' || r.value?.op.kind === 'archiveBoard') && r.value.op.refused === undefined);
  }

  dispose(): void {
    this.disposed = true;
    this.writes?.dispose();
    this.unregister?.();
  }
}
