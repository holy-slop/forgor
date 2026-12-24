import type { ConflictResolver } from '../sync/conflicts';
import { PERSIST_FAILED } from '../sync/messages';
import { BoardRecords } from './boardRecords';
import type { DeckBoardControllerOptions, DeckBoardSnapshot, RefusedOp } from './boardTypes';
import { BoardComments } from './comments';
import { DescriptionDrafts } from './descriptionDrafts';
import { cardOf, DeckHolds } from './holds';
import { OpQueue, shownOp } from './opQueue';
import { resolveOp } from './ops';
import { TagLog } from './tagLog';
import { applyOp, findCard, type BoardState } from './transforms';
import type { DeckBoard, DeckCard } from './types';

export interface BoardCoreHost {
  /** The device store recovered: the queue may be sent again (`BoardSync.recovered`). */
  recovered(): void;
  /** The `ConflictCenter`'s resolution of one of the board's conflicts. */
  resolve: ConflictResolver;
}

function sameRefused(a: readonly RefusedOp[], b: readonly RefusedOp[]): boolean {
  return a.length === b.length && a.every((r, i) => r.opId === b[i].opId && r.message === b[i].message);
}

function sameIds(a: readonly number[], b: readonly number[]): boolean {
  const set = new Set(b);
  return a.length === set.size && a.every((id) => set.has(id));
}

/**
 * What a Deck board controller knows (boardController.ts), shared by its parts: the last confirmed
 * server state, the queue of pending ops (opQueue.ts) with their holds and records, the temporary
 * id map, comment listings and description drafts, the tag log, and the snapshot derived from the
 * confirmed state with the queue on top (`publish`).
 */
export class BoardCore {
  /** The last confirmed server state. */
  confirmed: BoardState;
  snapshot: DeckBoardSnapshot;
  private noticeSeq = 0;
  private readonly listeners = new Set<() => void>();
  /** Pending writes as plain data, oldest first (opQueue.ts). */
  readonly queue: OpQueue;
  readonly idMap = new Map<number, number>();
  /** Below every temporary id handed out before, also before a restart (`hydrate` lowers it further). */
  nextTemp = -Date.now();
  readonly records: BoardRecords | undefined;
  readonly holds: DeckHolds;
  /** Each card's comment listing and composer draft (stored with the board's records). */
  readonly comments: BoardComments;
  /** Unsent description drafts by card: kept after the card's sheet closes (the account owns the board controller). */
  readonly drafts: DescriptionDrafts;
  /** This board's last committed tag changes (for `boardOver`). */
  readonly tagLog = new TagLog();
  readonly now: () => Date;
  disposed = false;
  /** The confirmed state may be out of date: read the board before the next send. */
  stale = false;
  /** Read the board again once the worker is idle. */
  needsRefresh = false;
  /** The op being sent (it can't take a merge). */
  running: string | undefined;
  /** The op whose conflict couldn't be stored: the storage trouble shows until that op is done or gone. */
  unstoredConflict: string | undefined;

  constructor(board: DeckBoard, private readonly options: DeckBoardControllerOptions, host: BoardCoreHost) {
    this.comments = new BoardComments({
      resolve: (id) => this.resolveId(id),
      changed: (cardId) => this.records?.markComments(cardId),
    });
    this.drafts = new DescriptionDrafts((id) => this.resolveId(id));
    this.now = options.now ?? (() => new Date());
    this.confirmed = { board, stacks: [] };
    this.snapshot = { board, stacks: [], loading: false, loadedOnce: false, pending: 0, refused: [], held: [] };
    this.queue = new OpQueue({
      resolveId: (id) => this.resolveId(id),
      stored: (opId) => this.records?.markOp(opId),
      dropConflict: (id) => this.holds.drop(id),
      draftFailed: (op) => this.drafts.failed(op),
      hasDraft: (cardId) => this.drafts.has(cardId),
    });
    if (options.records) {
      this.records = new BoardRecords(options.records, board.id, {
        queue: () => this.queue.ops,
        what: (opId) => this.queue.what(opId),
        confirmed: () => this.confirmed,
        ids: () => this.idMap,
        comments: (cardId) => this.comments.stored(cardId),
        changed: () => this.publish(),
        recovered: () => host.recovered(),
        log: (message) => this.log(message),
      }, options.timers);
    }
    this.holds = new DeckHolds({
      center: options.conflicts,
      boardId: board.id,
      boardTitle: () => this.snapshot.board.title,
      op: (opId) => this.queue.get(opId),
      resolve: (conflict, resolution) => host.resolve(conflict, resolution),
      log: (message) => this.log(message),
    });
  }

  get boardId(): number {
    return this.confirmed.board.id;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** `state` with the queued changes on top. */
  shown(state: BoardState): BoardState {
    const ops = this.queue.ops;
    const removal = ops.some((op) => op.kind === 'archiveBoard' || op.kind === 'deleteBoard');
    const waiting = removal ? this.queue.waiting(state) : new Set<string>();
    let view = state;
    for (const op of ops) if (shownOp(op, waiting)) view = applyOp(view, resolveOp(op, (id) => this.resolveId(id)));
    return view;
  }

  /** Publishes the snapshot with `patch`: the confirmed state with the queue on top, and its counts. */
  publish(patch: Partial<DeckBoardSnapshot> = {}) {
    const view = this.shown(this.confirmed);
    const ops = this.queue.ops;
    if ('notice' in patch) patch.noticeId = patch.notice === undefined ? undefined : ++this.noticeSeq;
    const refused = ops.filter((op) => op.refused !== undefined).map((op) => ({ opId: op.opId, message: op.refused! }));
    const held = ops.filter((op) => op.hold && cardOf(op) !== undefined).map((op) => this.resolveId(cardOf(op)!));
    this.snapshot = {
      ...this.snapshot, ...patch, board: view.board, removed: view.removed, stacks: view.stacks,
      refused: sameRefused(this.snapshot.refused, refused) ? this.snapshot.refused : refused,
      held: sameIds(this.snapshot.held, held) ? this.snapshot.held : [...new Set(held)],
      // Unreadable records may hold unsent changes: counted, never sent.
      pending: this.queue.length + (this.records?.unreadable ?? 0), storage: this.records?.storage ?? (this.unstoredConflict ? PERSIST_FAILED : undefined),
    };
    for (const l of this.listeners) l();
  }

  /** The board as shown (confirmed state with the queue on top). */
  view(): BoardState {
    return { board: this.snapshot.board, stacks: this.snapshot.stacks };
  }

  log(message: string) {
    this.options.log?.(message);
  }

  /** The server id for a temporary id once it is known (otherwise the id itself). */
  resolveId(id: number): number {
    return id < 0 ? (this.idMap.get(id) ?? id) : id;
  }

  /** A card of the current snapshot (temporary ids accepted). */
  card(id: number): DeckCard | undefined {
    return findCard(this.snapshot, this.resolveId(id));
  }
}
