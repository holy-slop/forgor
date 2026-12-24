import { errorCategory } from '../errorText';
import type { ConflictCenter, ConflictOwner } from '../sync/conflicts';
import { isFiniteNumber, isObject, isString } from '../sync/guards';
import { PERSIST_FAILED } from '../sync/messages';
import type { SyncStore } from '../sync/store';
import { WriteBehind, type Timers } from '../sync/writeBehind';
import type { DeckBoardController } from './boardController';
import { opPrefix, type RecordBatch, type StoredOp } from './boardRecords';
import { opTexts } from './opQueue';
import type { DeckOp } from './ops';
import type { DeckApi, DeckBoard } from './types';

/**
 * The board list's state and its records (`boards`, `boardcreates`): what the listing, the create
 * worker and the moves share (boardList.ts). The worker is started through `kick`.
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

export type CreateOp = Extract<DeckOp, { kind: 'createBoard' }>;

/** A create that ran: the board's records and controller still have to move to its server id. */
export interface Move {
  temp: number;
  id: number;
  title: string;
  color: string;
}

interface StoredCreates {
  ops: CreateOp[];
  moves: Move[];
}

export const BOARDS = 'boards';
export const CREATES = 'boardcreates';
export const OWNER: ConflictOwner = { kind: 'boards' };
const UNREADABLE = "Boards created on this device couldn't be read.";
const STUCK = "Changes to a new board couldn't be read on this device.";

/** A new board while the boards created on this device can't be read (they'd be overwritten). */
export class BoardsUnreadable extends Error {
  constructor() {
    super(UNREADABLE);
    this.name = 'BoardsUnreadable';
  }
}

function isBoards(v: unknown): v is DeckBoard[] {
  return Array.isArray(v) && v.every((b) => isObject(b) && isFiniteNumber(b.id) && isString(b.title) && Array.isArray(b.labels));
}

function isCreates(v: unknown): v is StoredCreates {
  const op = (o: unknown) => isObject(o) && o.kind === 'createBoard' && isFiniteNumber(o.tempId) && isString(o.title) &&
    isString(o.color) && isString(o.opId) && isFiniteNumber(o.attempts) &&
    (o.hold === undefined || (isObject(o.hold) && isString(o.hold.conflict))) &&
    (o.refused === undefined || isString(o.refused)) &&
    (o.sent === undefined ||
      (isObject(o.sent) && isString(o.sent.at) && Array.isArray(o.sent.known) && o.sent.known.every(isFiniteNumber)));
  const move = (m: unknown) =>
    isObject(m) && isFiniteNumber(m.temp) && isFiniteNumber(m.id) && isString(m.title) && isString(m.color);
  return isObject(v) && Array.isArray(v.ops) && v.ops.every(op) && Array.isArray(v.moves) && v.moves.every(move);
}

/** A board as known before (or without) a listing that has it. */
export const newBoard = (id: number, title: string, color: string): DeckBoard => ({ id, title, color, archived: false, labels: [], canManage: true });

/** A random op id part: op ids stay unique across restarts. */
const randomId = () => Math.random().toString(36).slice(2, 12);

export class BoardListCore {
  listed: DeckBoard[] = [];
  creates: CreateOp[] = [];
  moves: Move[] = [];
  /** Temporary id -> server id, once the board's records and controller moved there. */
  readonly moved = new Map<number, number>();
  /** Temporary id -> server id while the board's controller moves there (`controllerId`). */
  readonly handing = new Map<number, number>();
  /** A live listing came in this session: creates are stamped over it (their `known` boards). */
  live = false;
  /** Moves and discards in progress: what is marked meanwhile is written after them. */
  holding = 0;
  /** Creates being discarded: never sent. */
  readonly dropping = new Set<number>();
  /**
   * Creates whose drop couldn't be stored (the status line says why until one is stored): the worker
   * tries them again when it next runs (a flush, the store's recovery); a board change doesn't.
   */
  readonly failedDrops = new Set<number>();
  /**
   * Moves whose board records can't be read: left as they are (a restart tries again), skipped by the
   * worker, and waiting on a readOnly conflict whose Discard drops them (`discardMove`).
   */
  readonly stuck = new Set<number>();
  /** Moves and discards run one at a time: each builds its `boardcreates` row after the last one. */
  section: Promise<unknown> = Promise.resolve();
  snapshot: BoardListSnapshot = { boards: [], loaded: false, pending: 0 };
  readonly listeners = new Set<() => void>();
  readonly writes: WriteBehind | undefined;
  readonly early = new Set<string>();
  hydration: Promise<void> | null = null;
  hydrated = false;
  /** `boardcreates` couldn't be read: nothing is sent, and it is never overwritten. */
  blocked = false;
  persistError: string | undefined;
  host: BoardListHost | undefined;
  disposed = false;
  nextTemp = -Date.now();
  seq = 0;
  readonly prefix = randomId();
  readonly now: () => Date;

  /** Starts the create worker (set by the board list). */
  kick: () => void = () => undefined;

  constructor(readonly options: BoardListOptions) {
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
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): BoardListSnapshot => this.snapshot;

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

  log(message: string) {
    this.options.log?.(`boards: ${message}`);
  }

  publish() {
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

  mark(token: string) {
    if (!this.writes) return;
    if (!this.hydrated || this.holding) this.early.add(token);
    else this.writes.mark(token);
  }

  /** Runs `task` after the moves and discards before it. */
  exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.section.then(task, task);
    this.section = run.catch(() => undefined);
    return run;
  }

  /** A move or discard ended: what was marked meanwhile is written now. */
  release() {
    if (--this.holding || !this.hydrated) return;
    for (const token of this.early) this.writes?.mark(token);
    this.early.clear();
  }

  /** The `boardcreates` row with these creates and moves, for a batch of the host's. */
  createsRow(ops: CreateOp[], moves: Move[]): RecordBatch {
    if (!this.writes || this.blocked) return { puts: [], deletes: [] };
    return { puts: [{ key: CREATES, value: { ops, moves } satisfies StoredCreates }], deletes: [] };
  }

  build(tokens: readonly string[]) {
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
  async stored(): Promise<boolean> {
    if (!this.writes) return true;
    while (!this.writes.idle) if (!(await this.writes.settle())) return false;
    return true;
  }

  /** Restores the cached boards and the queued creates once (later calls share the run). Never rejects. */
  hydrate(): Promise<void> {
    this.hydration ??= this.restore();
    return this.hydration;
  }

  async restore(): Promise<void> {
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

  /** The board's name and its queued card and comment texts (from its stored queue). */
  async texts(op: Pick<CreateOp, 'tempId' | 'title'>): Promise<string[]> {
    const rows = await this.options.records?.scan<StoredOp>(opPrefix(op.tempId), { onCorrupt: () => undefined }).catch(() => []) ?? [];
    return [...new Set([op.title, ...opTexts(rows.flatMap((r) => (r.value?.op ? [r.value.op] : [])))])];
  }
}
