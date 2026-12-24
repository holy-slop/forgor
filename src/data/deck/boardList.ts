import { errorCategory } from '../errorText';
import { runInSession } from '../session';
import { conflictId, ownerKey, type Conflict, type ConflictCenter, type ConflictOwner, type Resolution } from '../sync/conflicts';
import type { SyncStore } from '../sync/store';
import { WriteBehind, type Timers } from '../sync/writeBehind';
import type { DeckBoardController } from './boardController';
import { boardKey, opPrefix, type StoredOp } from './boardRecords';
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
 *   host's `created`) and `current(temp)` leads there, so its routes follow. `boardcreates` stores
 *   the queued creates and the moves not done yet (a restart finishes them).
 * - A create the server refuses waits on a readOnly conflict (owner `{ kind: 'boards' }`): Try
 *   Again, or Discard with the board's texts to Copy. Without a conflict center it is dropped and
 *   reported (`onFailure`).
 * - `refresh({ full })` lists the boards (a live listing, for the tag edits planned over it). A full
 *   one also caches the stacks of every non-archived board whose `lastModified` differs from its
 *   cache (`board/<id>`): one stack request per changed board, so every board works offline, in tag
 *   views and tag edits too. Each listed board is also handed to the host (`listed`) to check its
 *   rights (#48).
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
}

/** Where the board list's boards meet their controllers: the account's runtime (or the demo's screen). */
export interface BoardListHost {
  /**
   * The board made here as `temp` is `id` on the server: its controller, records and conflicts move
   * there before its queue is sent. Rejects when they couldn't be moved (tried again later).
   */
  created(temp: number, id: number, board: DeckBoard): Promise<void>;
  /** The board's create was discarded: its controller, records and conflicts go. */
  discarded(temp: number): Promise<void>;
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

  /** Where a board route leads: the server id of a board created here once it moved there. */
  current(id: number): number {
    return this.moved.get(id) ?? id;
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
      pending: this.creates.length + (this.blocked ? 1 : 0),
      storage: this.blocked ? UNREADABLE : this.persistError,
    };
    for (const l of [...this.listeners]) l();
  }

  // -- records ---------------------------------------------------------------------------------

  private mark(token: string) {
    if (!this.writes) return;
    if (!this.hydrated) this.early.add(token);
    else this.writes.mark(token);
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
    const listing = await liveListing(() => runInSession(this.options.api.session, () => this.options.api.listBoards()));
    if (this.disposed) return listing;
    this.listed = [...listing.boards];
    this.snapshot = { ...this.snapshot, loaded: true };
    this.mark(BOARDS);
    this.publish();
    for (const board of listing.boards) this.host?.listed?.(board);
    if (this.creates.length || this.moves.length) this.kick();
    if (options.full) await this.cache(listing.boards);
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

  /** A board controller committed a change of its board (`undefined`: it was archived or deleted). */
  noteCommit(id: number, board?: DeckBoard) {
    const at = this.listed.findIndex((b) => b.id === id);
    if (at < 0) return;
    this.listed = board ? this.listed.map((b, i) => (i === at ? board : b)) : this.listed.filter((_, i) => i !== at);
    this.mark(BOARDS);
    this.publish();
  }

  // -- creates -----------------------------------------------------------------------------------

  /** Queues a new board; it shows at once. Returns its temporary id (its routes follow it: `current`). */
  create(input: { title: string; color: string }): number {
    const tempId = this.nextTemp--;
    const op: CreateOp = {
      kind: 'createBoard', tempId, title: input.title, color: normalizeColor(input.color),
      opId: `${this.prefix}-${++this.seq}`, attempts: 0,
    };
    this.creates = [...this.creates, op];
    this.mark(CREATES);
    this.publish();
    this.kick();
    return tempId;
  }

  /** Sends the queued creates (also those that waited, e.g. offline) and resolves when the worker stops. */
  async flush(): Promise<void> {
    if (this.creates.length || this.moves.length) this.kick();
    while (this.working) await this.working;
  }

  private kick() {
    if (this.working || this.disposed) return;
    this.stopped = false;
    this.working = Promise.resolve().then(() => this.work()).finally(() => {
      this.working = null;
      if (!this.stopped && (this.moves.length || this.next())) this.kick();
    });
  }

  private stop() {
    this.stopped = true;
  }

  /** The first create that may be sent: not held, not refused. */
  private next(): CreateOp | undefined {
    return this.creates.find((op) => !op.hold && op.refused === undefined);
  }

  private replace(op: CreateOp) {
    this.creates = this.creates.map((o) => (o.opId === op.opId ? op : o));
    this.mark(CREATES);
  }

  private async work(): Promise<void> {
    await this.hydrate();
    while (!this.disposed) {
      if (this.blocked) return this.stop();
      const move = this.moves[0];
      if (move) {
        if (!(await this.stored()) || !(await this.move(move))) return this.stop();
        continue;
      }
      const op = this.next();
      if (!op) return;
      if (!(await this.stored())) return this.stop();
      if (!op.sent) {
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
      await this.discard(op.tempId);
      return true;
    }
    const id = conflictId(OWNER, `board:${op.tempId}`, 'readOnly');
    try {
      await center.record({
        id, owner: OWNER, kind: 'readOnly',
        object: { type: 'board', key: String(op.tempId), title: op.title, where: 'Boards' },
        options: RIGHTS_LOST, detail: { texts: await this.texts(op) },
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
  private async texts(op: CreateOp): Promise<string[]> {
    const rows = await this.options.records?.scan<StoredOp>(opPrefix(op.tempId), { onCorrupt: () => undefined }).catch(() => []) ?? [];
    return [...new Set([op.title, ...opTexts(rows.flatMap((r) => (r.value?.op ? [r.value.op] : [])))])];
  }

  /** The create ran: the board's records and controller move to its id, then its routes lead there. */
  private async move(move: Move): Promise<boolean> {
    const board = this.listed.find((b) => b.id === move.id) ?? newBoard(move.id, move.title, move.color);
    try {
      await this.host?.created(move.temp, move.id, board);
    } catch (err) {
      this.log(`moving a created board failed: ${errorCategory(err)}`);
      return false;
    }
    if (this.disposed) return false;
    this.moves = this.moves.filter((m) => m !== move);
    this.moved.set(move.temp, move.id);
    if (!this.listed.some((b) => b.id === move.id)) this.listed = [...this.listed, board];
    this.mark(BOARDS);
    this.mark(CREATES);
    this.publish();
    return true;
  }

  /** The `ConflictCenter`'s resolution of a refused create: Try Again or Discard. */
  private async resolve(conflict: Conflict, resolution: Resolution): Promise<void> {
    const op = this.creates.find((o) => o.hold?.conflict === conflict.id);
    if (!op) return;
    const choice = resolution.kind === 'option' ? resolution.option : undefined;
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

  /** The create goes, and with it the board and every change queued on it. */
  private async discard(temp: number): Promise<void> {
    this.creates = this.creates.filter((o) => o.tempId !== temp);
    this.mark(CREATES);
    this.publish();
    try {
      await this.host?.discarded(temp);
    } catch (err) {
      this.log(`discarding a board failed: ${errorCategory(err)}`);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.writes?.dispose();
    this.unregister?.();
  }
}

/**
 * Moves a board's controller to the server id its create got (`DeckBoardController.boardCreated`).
 * It is found under the new id at once, so nothing makes a second one meanwhile; on failure it goes
 * back. Shared by the account's runtime and the demo.
 */
export async function moveController(
  controllers: Map<number, DeckBoardController>, controller: DeckBoardController, temp: number, id: number,
): Promise<void> {
  controllers.delete(temp);
  controllers.set(id, controller);
  try {
    await controller.boardCreated(id);
  } catch (err) {
    controllers.delete(id);
    controllers.set(temp, controller);
    throw err;
  }
}
