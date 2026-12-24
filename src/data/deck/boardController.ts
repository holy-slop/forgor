import { runInSession } from '../session';
import { errorCategory, isTransient } from '../errorText';
import type { Conflict, ConflictCenter, Resolution } from '../sync/conflicts';
import type { SyncStore } from '../sync/store';
import type { Timers } from '../sync/writeBehind';
import { BoardRecords, movedConflict, movedOp, PERSIST_FAILED, type RecordBatch } from './boardRecords';
import { BoardComments, type CommentView } from './comments';
import { conflictReason, planResolution, RIGHTS_LOST, type ConflictDraft, type OpProgress } from './conflicts';
import { normalizeColor } from './dates';
import { INTERRUPTED_POST, runOp, UncertainPost, type ExecContext } from './executor';
import { cardOf, DeckHolds, lacksRights } from './holds';
import { nextOrder } from './order';
import { classifyFailure, describe, OpQueue, shownOp, userMessage, type OpMeta } from './opQueue';
import { isComment, resolveOp, type DeckOp, type NewDeckOp } from './ops';
import { applyOp, findCard, sortStacks, type BoardState } from './transforms';
import type { DeckApi, DeckBoard, DeckCard, DeckComment, DeckStack } from './types';

export { MAX_ATTEMPTS } from './opQueue';

/**
 * One Deck board: stacks, cards and labels. UI-agnostic: the screen subscribes with
 * useSyncExternalStore (same protocol as TaskListController); scripts drive it directly.
 *
 * State = the last confirmed server state + the queue of pending writes, each a plain `DeckOp`
 * (ops.ts). Each op's optimistic effect (`applyOp`, transforms.ts) is replayed on top of the
 * confirmed state, so the snapshot shows every queued edit at once. Writes run in FIFO order
 * (executor.ts sends each, merging with the cloud first). An edit of a card whose last queued op is
 * an edit not yet running merges into it (`coalesceEdits`). A write that succeeds folds the server's
 * answer into the confirmed state. A refresh replaces the confirmed state; pending writes stay
 * visible on top of it.
 *
 * Failures (spec decision 10): a write that can't reach the server stays queued (no notice): the
 * worker stops and reads the board before its next send (`flush`, a refresh or a new edit starts it
 * again). Other transient failures (5xx, 429, timeouts) count an attempt and wait the same way; the
 * fifth, and every permanent refusal (4xx, Deck's readable 500s such as "This board is archived."),
 * leaves the op `refused`: shown, not sent, until `retryOp` or `discardOp` (which rolls it back).
 *
 * Conflicts (spec "Conflict model", decision 12): an op the executor can't merge is held on a
 * conflict recorded in the `ConflictCenter` (owner `{ kind: 'board', id }`) before the hold is
 * stored. Held ops stay editable and hold what depends on them (holds.ts); the rest runs. The
 * center's resolution changes the queue as an ordinary local change (conflicts.ts). Without a
 * center a conflict refuses the op instead.
 *
 * Comments (comments.ts) go through the same queue: adds, edits and deletes show at once on top of
 * the card's last listing (`commentView`) and are sent in turn. A POST whose delivery is uncertain
 * is refused with a warning, never sent again by itself (executor.ts `UncertainPost`); an add is
 * stamped (`sent`) before its POST, so one a restart cut short is refused too.
 *
 * Persistence (with `records`, boardRecords.ts): the queue (holds and refusals included), the
 * temporary id map, the confirmed state and each card's comment listing and draft are stored, and
 * `hydrate()` restores them, so the board shows offline and its queue survives a restart. An op is
 * stored before it may be sent, and deleted with its commit. `releaseOrphanHolds` ends holds whose
 * conflict is missing.
 *
 * New cards, stacks and labels get a negative temporary id until the server answers; every
 * method accepts the temporary id, also afterwards (`resolveId`). So does a board created here
 * (boardList.ts): until it exists on the server nothing is read or sent, and once its create ran
 * the controller moves to the server id (`boardCreated`). A create that may have reached the
 * server is adopted rather than sent twice (executor.ts, decision 8). Moves refetch the stacks
 * afterwards, because Deck renumbers the whole target stack and bumps the version of every card in it.
 */

export interface DescriptionDraft {
  original: string;
  markdown: string;
  plain: boolean;
}

export interface RefusedOp {
  opId: string;
  /** E.g. `Couldn't save "Title". This board is archived.` */
  message: string;
}

export interface DeckBoardSnapshot {
  board: DeckBoard;
  removed?: boolean;
  /** Stacks in board order, each with its cards in order, including pending edits. */
  stacks: DeckStack[];
  loading: boolean;
  loadedOnce: boolean;
  /** Queued + in-flight writes (held and refused ones included). */
  pending: number;
  /** Writes the server refused: shown with Retry (`retryOp`) and Discard (`discardOp`). */
  refused: RefusedOp[];
  /** Cards with an op held on a conflict. */
  held: number[];
  /** Last user-facing message (a failed comment, a recovered title); cleared by `clearNotice`. */
  notice?: string;
  /** Identifies this publication even when consecutive messages have the same text. */
  noticeId?: number;
  /** Offered in the next Add field if the edited card disappeared. */
  recoveredTitle?: string;
  /** Loading failed, or the board is gone. */
  error?: string;
  /** The device store's trouble while it lasts (records unreadable, or saving them fails): nothing is sent meanwhile. */
  storage?: string;
}

export interface DeckBoardControllerOptions {
  /** When supplied, the signed-in presenter owns failure notices across navigation. */
  onWriteFailure?: (message: string) => void;
  onBoardCommit?: (board?: DeckBoard) => void;
  now?: () => Date;
  /** Called with a message for logs; never receives card contents or credentials. */
  log?: (message: string) => void;
  /** Persists the queue, the id map and the confirmed board (see `hydrate`). Absent: memory only. */
  records?: SyncStore;
  /** Where the board's conflicts go. Absent: a conflict refuses its op. */
  conflicts?: ConflictCenter;
  /** The records' retry timers (tests). */
  timers?: Timers;
  /** A local change was queued (the sync scheduler's `noteEdit`). */
  onEdit?: () => void;
}

export type CardEdit = Partial<Pick<DeckCard, 'title' | 'description' | 'duedate'>>;

export type CommentChange =
  | { kind: 'add'; message: string }
  /** `base`: the message the edit started from. */
  | { kind: 'edit'; id: number; message: string; base: string }
  | { kind: 'delete'; id: number };

function withoutUndefined<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<T>;
}

type Outcome = 'commit' | 'stay' | 'wait' | { notice?: string };

/** Another try may get past it: not a refusal, nor a paused sign-in. */
function retryable(err: unknown): boolean {
  const category = errorCategory(err);
  return isTransient(err) && category !== 'auth' && category !== 'cancelled';
}

/** Tag changes committed on any board so far (each board logs its own: `boardOver`). */
let tagCommits = 0;

/**
 * A mark of the tag changes committed so far, on every board. Take it before listing the boards: a
 * board then shows its tags over that listing with the changes it committed since (`boardOver`).
 */
export function commitMark(): number {
  return tagCommits;
}

/** The tag changes a board keeps for `boardOver` (a listing older than that many is rare). */
const TAG_LOG = 50;

// -- controller --------------------------------------------------------------------------------

export class DeckBoardController {
  /** Each card's comment listing and composer draft (stored with the board's records). */
  private readonly comments = new BoardComments({
    resolve: (id) => this.resolveId(id),
    changed: (cardId) => this.records?.markComments(cardId),
  });

  onCommentDraft(cardId: number, changed: () => void) {
    return this.comments.onChange(cardId, changed);
  }

  onCommentClear(cardId: number, clear: (submitted: string) => void) {
    return this.comments.onClear(cardId, clear);
  }

  commentDraft(id: number) {
    return this.comments.text(id);
  }

  commentRevision(id: number) {
    return this.comments.revision(id);
  }

  setCommentDraft(id: number, text: string) {
    this.comments.set(id, text);
  }

  private confirmed: BoardState;
  private noticeSeq = 0;
  private snapshot: DeckBoardSnapshot;
  private readonly listeners = new Set<() => void>();
  /** Pending writes as plain data, oldest first (opQueue.ts). */
  private readonly queue: OpQueue;
  private working: Promise<void> | null = null;
  /** The worker stopped on a failure another try may get past (`stalled`). */
  private retryWanted = false;
  /** The op being sent (it can't take a merge). */
  private running: string | undefined;
  /** The worker stopped with ops left (offline, or the store failing): only a new start resumes it. */
  private stopped = false;
  /** The store recovered while the worker ran: start it again once it has finished. */
  private resumeAfterWork = false;
  /** The confirmed state may be out of date: read the board before the next send. */
  private stale = false;
  private disposed = false;
  private needsRefresh = false;
  /** Successful writes so far: a refresh that overlapped one is repeated. */
  private commits = 0;
  /** This board's last committed tag changes, with their `commitMark` (for `boardOver`). */
  private readonly tagLog: { mark: number; op: DeckOp }[] = [];
  private generation = 0;
  private readonly idMap = new Map<number, number>();
  /** Below every temporary id handed out before, also before a restart (`hydrate` lowers it further). */
  private nextTemp = -Date.now();
  private readonly now: () => Date;
  private readonly records: BoardRecords | undefined;
  private readonly holds: DeckHolds;
  /** The op whose conflict couldn't be stored: the storage trouble shows until that op is done or gone. */
  private unstoredConflict: string | undefined;
  private hydration: Promise<void> | null = null;

  constructor(
    private readonly api: DeckApi,
    board: DeckBoard,
    private readonly options: DeckBoardControllerOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.confirmed = { board, stacks: [] };
    this.snapshot = { board, stacks: [], loading: false, loadedOnce: false, pending: 0, refused: [], held: [] };
    this.queue = new OpQueue({
      resolveId: (id) => this.resolveId(id),
      stored: (opId) => this.records?.markOp(opId),
      dropConflict: (id) => this.holds.drop(id),
      draftFailed: (op) => this.draftFailed(op),
      hasDraft: (cardId) => this.drafts.has(this.resolveId(cardId)),
    });
    if (options.records) {
      this.records = new BoardRecords(options.records, board.id, {
        queue: () => this.queue.ops,
        what: (opId) => this.queue.what(opId),
        confirmed: () => this.confirmed,
        ids: () => this.idMap,
        comments: (cardId) => this.comments.stored(cardId),
        changed: () => this.publish(),
        recovered: () => {
          if (this.working) this.resumeAfterWork = true;
          else if (this.queue.length) this.kick();
        },
        log: (message) => this.log(message),
      }, options.timers);
    }
    this.holds = new DeckHolds({
      center: options.conflicts,
      boardId: board.id,
      boardTitle: () => this.snapshot.board.title,
      op: (opId) => this.queue.get(opId),
      resolve: (conflict, resolution) => this.resolveConflict(conflict, resolution),
      log: (message) => this.log(message),
    });
  }

  get boardId(): number {
    return this.confirmed.board.id;
  }

  // -- store protocol (useSyncExternalStore) ---------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): DeckBoardSnapshot => this.snapshot;

  /** `state` with the queued changes on top. */
  private shown(state: BoardState): BoardState {
    const ops = this.queue.ops;
    const removal = ops.some((op) => op.kind === 'archiveBoard' || op.kind === 'deleteBoard');
    const waiting = removal ? this.queue.waiting(state) : new Set<string>();
    let view = state;
    for (const op of ops) if (shownOp(op, waiting)) view = applyOp(view, resolveOp(op, (id) => this.resolveId(id)));
    return view;
  }

  /**
   * `listed` (this board as listed after `commitMark()` gave `since`) with the tag changes committed
   * here since then and the queued ones on top: what a plan over the whole board starts from (a tag
   * edited everywhere, tagEdits.ts). The tag changes are idempotent, so one the listing has already
   * changes nothing.
   */
  boardOver(listed: DeckBoard, since: number): DeckBoard {
    let state: BoardState = { board: listed, stacks: this.confirmed.stacks };
    for (const { mark, op } of this.tagLog) {
      if (mark > since) state = applyOp(state, resolveOp(op, (id) => this.resolveId(id)));
    }
    return this.shown(state).board;
  }

  /**
   * Every change queued so far is stored on the device. False: the records are blocked or failing
   * (or the controller is disposed). Without records nothing outlives the controller: true.
   */
  async stored(): Promise<boolean> {
    if (!this.records) return !this.disposed;
    return !this.disposed && !this.records.blocked && await this.records.stored();
  }

  private publish(patch: Partial<DeckBoardSnapshot> = {}) {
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
  private view(): BoardState {
    return { board: this.snapshot.board, stacks: this.snapshot.stacks };
  }

  private log(message: string) {
    this.options.log?.(message);
  }

  clearError() {
    this.publish({ error: undefined });
  }

  recoverTitle(title: string) {
    this.publish({
      recoveredTitle: title,
      notice: 'This card is no longer available. Tap Add to resume your title in a new card.',
    });
  }

  clearRecoveredTitle() {
    this.publish({ recoveredTitle: undefined });
  }

  clearNotice(id = this.snapshot.noticeId) {
    if (id === undefined || id !== this.snapshot.noticeId) return;
    this.publish({ notice: undefined });
  }

  /** The server id for a temporary id once it is known (otherwise the id itself). */
  resolveId(id: number): number {
    return id < 0 ? (this.idMap.get(id) ?? id) : id;
  }

  /** A card of the current snapshot (temporary ids accepted). */
  card(id: number): DeckCard | undefined {
    return findCard(this.snapshot, this.resolveId(id));
  }

  /** An op waits on this conflict (it counts in `pending`). */
  holdsConflict(conflictId: string): boolean {
    return this.queue.heldOn(conflictId) !== undefined;
  }

  /** The ops waiting to be sent, oldest first, held and refused ones too (a copy). */
  queuedOps(): readonly DeckOp[] {
    return [...this.queue.ops];
  }

  cardsOf(stackId: number): DeckCard[] {
    return this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId))?.cards ?? [];
  }

  // -- loading ---------------------------------------------------------------------------------

  /**
   * Fetches the board's stacks, cards and labels (pull to refresh). Pending writes stay on top, and
   * a queue that waited (e.g. offline) is sent again.
   */
  async refresh(): Promise<void> {
    if (this.records) await this.hydrate();
    await this.readBoard();
    if (this.queue.length) this.kick();
  }

  /**
   * Only a completed, current listing can confirm a missing card. An offline failure of a board
   * already shown (loaded or restored) sets no error: the status line says offline (spec goal 3:
   * quiet while offline); a board never shown says it couldn't load.
   */
  private async readBoard(): Promise<boolean> {
    if (this.confirmed.removed) return false;
    // Created here, not on the server yet: nothing to read, it is all queued.
    if (this.boardId < 0) {
      this.publish({ loading: false, loadedOnce: true });
      return false;
    }
    const generation = ++this.generation;
    this.publish({ loading: true });
    for (let attempt = 0; ; attempt++) {
      const commits = this.commits;
      let boards: DeckBoard[];
      let stacks: DeckStack[];
      try {
        [boards, stacks] = await runInSession(this.api.session, () =>
          Promise.all([this.api.listBoards(), this.api.listStacks(this.boardId)]));
      } catch (err) {
        if (generation !== this.generation) return false;
        const quiet = errorCategory(err) === 'offline' && this.snapshot.loadedOnce;
        this.publish({ loading: false, ...(quiet ? {} : { error: userMessage(err) }) });
        throw err;
      }
      // A write finished meanwhile: this answer may predate it, so ask again.
      if (generation !== this.generation) return false;
      if (this.commits !== commits) {
        if (attempt < 3) continue;
        this.needsRefresh = true;
        this.kick();
        return false;
      }
      const board = boards.find((b) => b.id === this.boardId);
      this.confirmed = { board: board ?? this.confirmed.board, stacks: sortStacks(stacks) };
      this.stale = false;
      this.records?.markBoard();
      this.publish({
        loading: false,
        loadedOnce: true,
        error: board ? undefined : 'This board was archived or deleted.',
      });
      this.log(`refresh: ${stacks.length} stacks`);
      return true;
    }
  }

  /**
   * Queued ops wait after a failure another try may get past (offline, a 5xx or 429, a timeout, a
   * conflict that couldn't be stored): the sync scheduler's backoff flushes the board again.
   * Refused or held ops (they wait for the user) and a paused sign-in are not stalled.
   */
  stalled(): boolean {
    return this.retryWanted && !this.working && !this.disposed && this.queue.length > 0;
  }

  /** Sends the queue (also one that waited, e.g. offline) and resolves when the worker stops. */
  async flush(): Promise<void> {
    if (this.queue.length) this.kick();
    while (this.working) await this.working;
  }

  // -- persistence -----------------------------------------------------------------------------

  /**
   * Restores the stored queue, id map and confirmed board once (later calls share the first run;
   * reads and the worker wait for it). A board read before shows as loaded. Never rejects:
   * unreadable records block sending and set `storage`.
   */
  hydrate(): Promise<void> {
    if (!this.records) return Promise.resolve();
    this.hydration ??= this.restore(this.records);
    return this.hydration;
  }

  private async restore(records: BoardRecords): Promise<void> {
    const { board, ops, ids, tempFloor, comments } = await records.restore();
    for (const [temp, id] of ids) if (!this.idMap.has(temp)) this.idMap.set(temp, id);
    this.comments.restore(comments);
    this.nextTemp = Math.min(this.nextTemp, tempFloor);
    this.queue.restore(ops);
    if (ops.length) this.stale = true;
    const cached = board && !this.snapshot.loadedOnce;
    if (cached) this.confirmed = { board: board.board, stacks: sortStacks(board.stacks) };
    records.resume();
    this.log(`hydrate: ${ops.length} ops${cached ? ', cached board' : ''}`);
    try {
      this.publish(cached ? { loadedOnce: true } : {});
    } catch (err) {
      // An op passed the checks but can't be shown: it counts as unreadable (kept, never sent).
      this.log(`hydrate: stored ops unusable: ${errorCategory(err)}`);
      this.queue.unrestore(ops.length);
      records.unusable(ops.length);
      this.publish(cached ? { loadedOnce: true } : {});
      return;
    }
    // A comment stamped before the restart: its POST was cut short and may have landed.
    for (const { op } of ops) {
      if (op.kind === 'addComment' && op.sent && op.refused === undefined && !op.hold) {
        this.refuse(op, `Couldn't ${this.queue.what(op.opId)}. ${INTERRUPTED_POST}`);
      }
    }
  }

  /** Resolves when every change recorded so far is stored (waits through failed, retried writes). */
  persisted(): Promise<void> {
    return this.records?.persisted() ?? Promise.resolve();
  }

  /**
   * Ends the holds whose conflict the `ConflictCenter` doesn't have (lost in a crash between the
   * two writes, or no center at all), so their ops go out. Call once after both the center and this
   * board have hydrated. Returns how many were released.
   */
  releaseOrphanHolds(): number {
    const released = this.queue.releaseOrphans((id) => this.holds.has(id));
    if (!released) return 0;
    this.log(`conflict: released ${released} holds without a conflict`);
    this.publish();
    this.kick();
    return released;
  }

  /**
   * The account is gone (signed out or closed): nothing more is sent or stored (a failed write's
   * retry stops). The records are left as they are.
   */
  dispose(): void {
    this.disposed = true;
    this.records?.dispose();
    this.holds.dispose();
  }

  // -- the queue -------------------------------------------------------------------------------

  /** Queues the op (or merges it into a queued edit). Returns the queued op's id; undefined: nothing queued. */
  private enqueue(body: NewDeckOp, meta: OpMeta): string | undefined {
    if (this.snapshot.removed || this.disposed) return undefined;
    if (body.kind === 'editCard') {
      const merged = this.queue.coalesce(body, this.running, this.card(body.cardId)?.title ?? body.base.title);
      if (merged) {
        if (merged.op.hold) this.holds.noteEdit(merged.op.opId);
        // A refused one goes out again with the edit: the board is read first.
        if (merged.retried) this.stale = true;
        this.publish();
        this.kick();
        this.options.onEdit?.();
        return merged.op.opId;
      }
    }
    const { opId } = this.queue.push(body, meta);
    this.publish();
    this.kick();
    this.options.onEdit?.();
    return opId;
  }

  /**
   * Queues planned ops as they are (e.g. labels.ts `planLabelEdit` for a tag renamed or deleted
   * everywhere). Returns the ids of the ops queued.
   */
  queueOps(ops: readonly NewDeckOp[]): string[] {
    return ops.flatMap((op) => this.enqueue(op, { what: describe(op) }) ?? []);
  }

  // -- worker ----------------------------------------------------------------------------------

  /** The first op that may be sent now. */
  private next(): DeckOp | undefined {
    return this.queue.next(this.view());
  }

  private kick() {
    if (this.working || this.disposed) return;
    this.stopped = false;
    this.retryWanted = false;
    // A follow-up refresh can synchronously publish and enqueue before its first await.
    // Install the worker promise before any of that code can run.
    this.working = Promise.resolve().then(() => this.work()).finally(() => {
      this.working = null;
      const resume = this.resumeAfterWork;
      this.resumeAfterWork = false;
      if (resume || (!this.stopped && (this.next() || this.needsRefresh))) this.kick();
    });
  }

  /** The worker stops with ops left (they wait for the next start). Returns false. */
  private stop(): false {
    this.stopped = true;
    return false;
  }

  /** A failure notice: the signed-in presenter's when there is one, else the board's. */
  private report(notice: string) {
    if (!this.options.onWriteFailure) return this.publish({ notice });
    this.options.onWriteFailure(notice);
    this.publish();
  }

  private readonly ctx: ExecContext = {
    resolveId: (id) => this.resolveId(id),
    confirmed: () => this.confirmed,
    now: () => this.now(),
    created: (tempId, id) => this.created(tempId, id),
    taken: (id) => [...this.idMap.values()].includes(id),
    refreshLater: () => { this.needsRefresh = true; },
    commented: (cardId, change) => this.comments.apply(cardId, change),
  };

  /** The op's draft stays, no longer pending, so it can be saved again. */
  private draftFailed(op: DeckOp) {
    if (op.kind !== 'editCard' || op.openedDescription === undefined) return;
    const id = this.resolveId(op.cardId);
    const draft = this.drafts.get(id);
    if (draft) this.drafts.set(id, { ...draft, pending: false });
  }

  private async work(): Promise<void> {
    if (this.records) await this.hydrate();
    while (!this.disposed) {
      if (!this.next()) {
        if (!this.needsRefresh) return;
        this.needsRefresh = false;
        await this.refresh().catch(() => undefined);
        continue;
      }
      // With records, a stale board or a board not created yet, the gate decides; otherwise send in this turn.
      if ((this.records || this.stale || this.boardId < 0) && !(await this.readyToSend())) return;
      let op = this.next(); // read again: it may have taken a merge meanwhile
      if (!op) continue;
      if (this.queue.unstamped(op)) {
        this.queue.stamp(op, this.confirmed, this.now());
        if (this.records && !(await this.readyToSend())) return;
        op = this.next();
        if (!op || this.queue.unstamped(op)) continue;
      }
      const before = this.confirmed;
      const outcome = await this.send(op);
      if (outcome === 'wait') return;
      if (outcome === 'stay') continue;
      this.finish(op, before, outcome === 'commit' ? undefined : outcome.notice);
    }
  }

  /**
   * The gate before each send: nothing is sent while records are unreadable, a stale board is read
   * first, and the queue is stored first (spec "Write ordering"; the store's recovery resumes it).
   * False: the worker stopped.
   */
  private async readyToSend(): Promise<boolean> {
    for (;;) {
      if (this.disposed) return false;
      // The board's own create hasn't run yet (boardList.ts): its queue waits for it.
      if (this.records?.blocked || this.boardId < 0) return this.stop();
      if (this.stale && !this.confirmed.removed) {
        try {
          await this.readBoard();
        } catch (err) {
          this.retryWanted = retryable(err);
          return this.stop();
        }
        this.stale = false;
        continue;
      }
      if (this.records && !(await this.records.stored())) return this.stop();
      return !this.disposed;
    }
  }

  private async send(op: DeckOp): Promise<Outcome> {
    this.running = op.opId;
    try {
      const commit = await runOp(this.api, op, this.ctx);
      this.confirmed = commit(this.confirmed);
      this.commits++;
      if (op.kind === 'createLabel' || op.kind === 'updateLabel' || op.kind === 'deleteLabel') {
        this.tagLog.push({ mark: ++tagCommits, op });
        if (this.tagLog.length > TAG_LOG) this.tagLog.shift();
      }
      // A description draft's edit landed: the draft is done.
      if (op.kind === 'editCard' && op.openedDescription !== undefined) this.drafts.delete(this.resolveId(op.cardId));
      return 'commit';
    } catch (err) {
      return await this.failed(op, err);
    } finally {
      this.running = undefined;
    }
  }

  /** What a failed op does next (opQueue.ts `classifyFailure`). */
  private async failed(op: DeckOp, err: unknown): Promise<Outcome> {
    // A comment that failed before its POST (or at sign-in) was not posted: it may be sent again.
    if (op.kind === 'addComment' && op.sent && !(err instanceof UncertainPost)) op = this.queue.unstamp(op);
    const failure = classifyFailure(op, err);
    const what = this.queue.what(op.opId);
    switch (failure.kind) {
      case 'conflict':
        return this.holdOn(failure.progress ? this.advance(failure.progress) : op, failure.draft);
      case 'skip':
        // Its creation failed. Part of the op may have been written: read again.
        this.needsRefresh = true;
        return {};
      case 'wait':
        // Not sent, or worth another try: it waits, and the board is read before the next one.
        this.log(`write waits: ${failure.category}`);
        if (failure.attempts !== op.attempts) this.queue.replace({ ...op, attempts: failure.attempts });
        this.stale = true;
        this.retryWanted = failure.category !== 'auth' && failure.category !== 'cancelled';
        this.stop();
        return 'wait';
      case 'refuse':
        this.log(`write refused: ${failure.category}`);
        this.refuse(op, `Couldn't ${what}. ${failure.reason}`, failure.attempts);
        return 'stay';
    }
  }

  /**
   * The op waits for Retry or Discard (listed in `refused`) and, as in the task list, the refusal
   * is told once as a notice; the board is read again (the cloud may differ).
   */
  private refuse(op: DeckOp, message: string, attempts = op.attempts) {
    this.queue.refuse(op, message, attempts);
    this.needsRefresh = true;
    this.report(message);
  }

  /**
   * Holds the op on its conflict, stored first (a hold never points at a missing conflict). When
   * the conflict can't be stored nothing is held: the storage trouble shows and the worker stops.
   */
  private async holdOn(op: DeckOp, draft: ConflictDraft): Promise<Outcome> {
    this.needsRefresh = true;
    if (!this.holds.recordable) {
      this.refuse(op, `Couldn't ${this.queue.what(op.opId)}. ${conflictReason(draft)}`);
      return 'stay';
    }
    const id = await this.holds.record(draft.hold?.board ? { ...draft, detail: { texts: this.lostWithBoard() } } : draft);
    if (this.disposed) return 'wait';
    if (id === undefined) {
      this.unstoredConflict = op.opId;
      this.retryWanted = true; // only another try stores it
      this.stop();
      this.publish();
      return 'wait';
    }
    if (this.unstoredConflict === op.opId) this.unstoredConflict = undefined;
    this.queue.hold(op.opId, id, draft.hold);
    this.draftFailed(op);
    this.publish();
    return 'stay';
  }

  /** The texts a board gone in the cloud would take along: queued changes and unsent comment drafts (to Copy). */
  private lostWithBoard(): string[] {
    return [...new Set([...this.queue.queuedTexts(), ...this.comments.draftTexts()])];
  }

  /** What the op wrote before its conflict: confirmed, and the op moves past it (conflicts.ts `OpProgress`). */
  private advance(progress: OpProgress): DeckOp {
    this.confirmed = progress.commit(this.confirmed);
    this.records?.markBoard();
    this.queue.replace(progress.op);
    return progress.op;
  }

  /** The op is done (committed or dropped): it leaves the queue and its record goes with the commit. */
  private finish(op: DeckOp, before: BoardState, notice: string | undefined) {
    this.queue.finish(op.opId);
    if (this.unstoredConflict === op.opId) this.unstoredConflict = undefined;
    if (this.confirmed !== before) this.records?.markBoard();
    // A card (or board) gone for good takes its comment records along.
    if (op.kind === 'deleteCard') this.comments.forget(op.cardId);
    if (this.confirmed.removed) {
      this.comments.forgetAll();
      this.generation++;
      this.needsRefresh = false;
      this.options.onBoardCommit?.(undefined);
    } else if (before.board !== this.confirmed.board) {
      this.options.onBoardCommit?.(this.confirmed.board);
    }
    if (notice && this.options.onWriteFailure) {
      this.options.onWriteFailure(notice);
      notice = undefined;
    }
    this.publish(this.confirmed.removed ? { loading: false } : notice ? { notice } : {});
  }

  /** A creation answered: later calls and drafts use the server id. */
  private created(tempId: number, id: number) {
    this.idMap.set(tempId, id);
    this.records?.markIds();
    this.comments.move(tempId, id);
    const draft = this.drafts.get(tempId);
    if (draft) {
      this.drafts.delete(tempId);
      this.drafts.set(id, draft);
    }
  }

  /**
   * The board, made here under its temporary id, was created on the server as `id`: its records
   * and conflicts move there, and its queue is sent from then on (the board is read first). `done`
   * (the board list forgetting the move) is stored in the same batch. Rejects (nothing moved) when
   * the device store fails; the board list tries again.
   */
  async boardCreated(id: number, done: RecordBatch = { puts: [], deletes: [] }): Promise<void> {
    const from = this.boardId;
    if (from >= 0 || this.disposed) return;
    await this.hydrate();
    const center = this.options.conflicts;
    const owner = { kind: 'board', id: from } as const;
    const move = (conflict: Conflict) => movedConflict(conflict, from, id);
    // Resolvable under the server id the moment the conflicts are there.
    const handover = this.holds.handOver(id);
    // Once stored: the queue names the server id (its records' marks wait for the move to end).
    const stored = () => {
      for (const op of this.queue.ops) {
        const moved = movedOp(op, from, id);
        if (moved !== op) this.queue.replace(moved);
      }
      handover.done();
    };
    const write = async (batch: RecordBatch) => {
      const all = { puts: [...batch.puts, ...done.puts], deletes: [...batch.deletes, ...done.deletes] };
      if (center) return center.moveOwner(owner, move, all, stored);
      await this.options.records?.batch(all.puts, all.deletes);
      stored();
    };
    try {
      if (this.records) await this.records.moveTo(id, write);
      else await write({ puts: [], deletes: [] });
    } catch (err) {
      handover.undo();
      throw err;
    }
    this.confirmed = { ...this.confirmed, board: { ...this.confirmed.board, id } };
    this.stale = true;
    this.publish();
    this.kick();
  }

  /**
   * #48: the board as listed no longer gives a right some queued change needs (edit rights for
   * cards; manage rights for columns, tags and the board): the queue waits on a readOnly conflict
   * (Try Again, Discard; the texts to Copy) rather than each change being refused.
   */
  async holdForRights(board: Pick<DeckBoard, 'canEdit' | 'canManage'>): Promise<void> {
    await this.hydrate();
    const ops = this.queue.ops;
    if (this.disposed || !lacksRights(ops, board) || ops.some((op) => op.hold?.board)) return;
    const op = ops.find((o) => !o.hold && o.refused === undefined && o.opId !== this.running);
    if (!op) return;
    const object = { type: 'board' as const, id: this.boardId, title: this.snapshot.board.title, where: 'Boards' };
    await this.holdOn(op, { kind: 'readOnly', object, options: RIGHTS_LOST, hold: { board: true } });
  }

  // -- refused ops and conflicts -----------------------------------------------------------------

  /** Sends a refused op again (Retry); its attempts start over and the board is read first. */
  retryOp(opId: string) {
    if (!this.queue.retry(opId)) return;
    this.stale = true;
    this.publish();
    this.kick();
  }

  /**
   * Gives up a queued op (Discard): its effect rolls back, and what needs its item goes with it. A
   * comment's text goes back to its card's composer when that is empty.
   */
  discardOp(opId: string) {
    const op = this.queue.get(opId);
    if (opId === this.running || !this.queue.discard(opId)) return;
    if (op?.kind === 'addComment' && !this.comments.text(op.cardId).trim()) this.comments.set(op.cardId, op.message);
    // The conflict that couldn't be stored is moot once its op is gone.
    if (this.unstoredConflict !== undefined && !this.queue.get(this.unstoredConflict)) this.unstoredConflict = undefined;
    this.publish();
    this.kick();
  }

  /** The `ConflictCenter`'s resolution of one of this board's conflicts: a local change (conflicts.ts). */
  private async resolveConflict(conflict: Conflict, resolution: Resolution): Promise<void> {
    const op = this.queue.heldOn(conflict.id);
    // No op waits on it (it was discarded, or a crash came before the hold was stored): nothing to apply.
    if (!op) return;
    const plan = planResolution(conflict, resolution, op, { temp: () => this.nextTemp--, view: this.view() });
    this.queue.applyPlan(op, plan);
    // The board is gone: its comment drafts went into the conflict's texts (`lostWithBoard`).
    if (plan.dropAll) this.comments.forgetAll();
    if (plan.refresh) this.needsRefresh = true;
    this.publish();
    this.kick();
  }

  // -- cards -----------------------------------------------------------------------------------

  /** Adds a card at the bottom of the stack. Returns its temporary id. */
  createCard(stackId: number, title: string, fields: Pick<CardEdit, 'description' | 'duedate'> = {}): number {
    const tempId = this.nextTemp--;
    const stack = this.snapshot.stacks.find((x) => x.id === this.resolveId(stackId));
    this.enqueue({
      kind: 'createCard', tempId, stackId: this.resolveId(stackId), title,
      order: stack ? nextOrder(stack.cards) : 0, fields: withoutUndefined(fields), ...(stack ? { column: stack.title } : {}),
    }, { what: `add "${title}"` });
    return tempId;
  }

  // The signed-in account owns this controller, even after the card route closes.
  private drafts = new Map<number, DescriptionDraft & { pending: boolean }>();

  descriptionDraft(cardId: number) {
    return this.drafts.get(this.resolveId(cardId));
  }

  discardDescription(cardId: number) {
    if (this.descriptionDraft(cardId)?.pending) return;
    this.drafts.delete(this.resolveId(cardId));
    this.publish();
  }

  saveDescription(cardId: number, draft: DescriptionDraft) {
    if (this.descriptionDraft(cardId)?.pending) return;
    const pending = !!this.card(cardId) && !this.snapshot.removed;
    this.drafts.set(this.resolveId(cardId), { ...draft, pending });
    if (!pending) {
      this.publish({ notice: 'Couldn’t save description. Card unavailable.' });
      return;
    }
    this.queueEdit(cardId, { description: draft.markdown }, draft);
  }

  /** Title, description (Markdown) and due ("YYYY-MM-DD", a UTC instant, or null). */
  updateCard(cardId: number, patch: CardEdit): void {
    this.queueEdit(cardId, patch);
  }

  /** Every edit's base is the card as shown (queued changes included): the merge compares the cloud with it. */
  private queueEdit(cardId: number, patch: CardEdit, draft?: DescriptionDraft) {
    const card = this.card(cardId);
    const fields = withoutUndefined(patch);
    if (!card || Object.keys(fields).length === 0) return;
    this.enqueue({
      kind: 'editCard', cardId: this.resolveId(cardId), base: card, fields,
      // A comment readback or queued write can advance the version while
      // the open editor still displays an earlier description.
      ...(draft ? { openedDescription: draft.original } : {}),
    }, { what: `save "${fields.title ?? card.title}"` });
  }

  setDone(cardId: number, done: boolean): void {
    const card = this.card(cardId);
    if (!card) return;
    this.enqueue({
      kind: 'editCard', cardId: this.resolveId(cardId), base: card,
      fields: { done: done ? this.now().toISOString() : null },
    }, { what: `${done ? 'complete' : 'reopen'} "${card.title}"` });
  }

  archiveCard(cardId: number): void {
    this.removeCard(cardId, 'archiveCard', 'archive');
  }

  deleteCard(cardId: number): void {
    this.removeCard(cardId, 'deleteCard', 'delete');
  }

  private removeCard(cardId: number, kind: 'archiveCard' | 'deleteCard', verb: string) {
    const card = this.card(cardId);
    if (!card) return;
    this.enqueue({ kind, cardId: this.resolveId(cardId), base: card }, { what: `${verb} "${card.title}"` });
  }

  /** Moves a card to final index `index` of a stack (its own stack to reorder). */
  moveCard(cardId: number, stackId: number, index: number): void {
    this.enqueueMove(cardId, stackId, Math.max(0, index));
  }

  moveCardToStackEnd(cardId: number, stackId: number): void {
    this.enqueueMove(cardId, stackId, 'end');
  }

  private enqueueMove(cardId: number, stackId: number, index: number | 'end') {
    const card = this.card(cardId);
    if (!card) return;
    const target = this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    this.enqueue({
      kind: 'moveCard', cardId: this.resolveId(cardId), base: card, stackId: this.resolveId(stackId), index,
      at: this.now().toISOString(), ...(target ? { column: target.title } : {}),
    }, { what: `move "${card.title}"` });
  }

  // -- stacks ----------------------------------------------------------------------------------

  /** Adds a stack at the end. Returns its temporary id. */
  createStack(title: string): number {
    const tempId = this.nextTemp--;
    this.enqueue(
      { kind: 'createStack', tempId, title, order: nextOrder(this.snapshot.stacks) },
      { what: `add the column "${title}"` },
    );
    return tempId;
  }

  /** Renames a stack to `title` trimmed; a name that only differs in surrounding spaces writes nothing. */
  renameStack(stackId: number, name: string): void {
    const stack = this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    const title = name.trim();
    if (!stack || stack.title.trim() === title) return;
    this.enqueue(
      { kind: 'renameStack', stackId: stack.id, base: stack.title, title },
      { what: `rename the column "${stack.title}"` },
    );
  }

  deleteStack(stackId: number): void {
    const stack = this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    if (!stack) return;
    this.enqueue({ kind: 'deleteStack', stackId: stack.id, base: stack }, { what: `delete the column "${stack.title}"` });
  }

  /** Moves a stack to final index `toIndex`; only the stacks whose order changes are written. */
  moveStack(stackId: number, toIndex: number): void {
    const stack = this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    if (!stack) return;
    this.enqueue({ kind: 'moveStack', stackId: stack.id, index: toIndex }, { what: `move the column "${stack.title}"` });
  }

  /** Renames and/or recolours the board. Only the fields given are sent and shown changed. */
  updateBoard(edit: { title?: string; color?: string }) {
    const patch = {
      ...(edit.title !== undefined ? { title: edit.title } : {}),
      ...(edit.color !== undefined ? { color: normalizeColor(edit.color) } : {}),
    };
    if (!Object.keys(patch).length) return;
    this.enqueue({ kind: 'updateBoard', base: this.snapshot.board, patch }, { what: 'update the board' });
  }

  archiveBoard() {
    this.enqueue({ kind: 'archiveBoard', base: this.snapshot.board, ...this.shownCards() }, { what: 'archive the board' });
  }

  deleteBoard() {
    this.enqueue({ kind: 'deleteBoard', base: this.snapshot.board, ...this.shownCards() }, { what: 'delete the board' });
  }

  /**
   * The cards shown: cards the cloud adds beyond them ask before the board goes (#47). A board
   * never loaded here (removed from Home) showed none, so nothing is compared.
   */
  private shownCards(): { cards?: number[] } {
    if (!this.snapshot.loadedOnce) return {};
    return { cards: this.snapshot.stacks.flatMap((s) => s.cards.map((c) => c.id)) };
  }

  // -- comments --------------------------------------------------------------------------------

  /**
   * Lists the card's comments (after sending what is queued) and keeps the listing, also on this
   * device's records. When they can't be read (offline), the last listing is the answer, if any.
   */
  async listComments(cardId: number): Promise<DeckComment[]> {
    await this.flush();
    const id = this.resolveId(cardId);
    // A card not created yet has no comments.
    if (id < 0) return [];
    const generation = this.comments.asking(id);
    try {
      const card = findCard(this.confirmed, id);
      const listed = await runInSession(this.api.session, () =>
        this.api.listComments({ boardId: this.boardId, stackId: card?.stackId ?? 0, cardId: id }));
      const { listing, outdated } = this.comments.answered(id, generation, listed);
      this.publish();
      // Kept for want of a newer one: read again, it may miss a change sent meanwhile.
      if (outdated) void this.listComments(id).catch(() => undefined);
      return listing;
    } catch (err) {
      const cached = this.comments.listing(id);
      if (cached) return cached;
      throw err;
    }
  }

  /**
   * The card's comments as shown: the last listing with the queued adds, edits and deletes on top
   * (comments.ts `commentView`). The same object until either changes.
   */
  commentView(cardId: number): CommentView {
    const id = this.resolveId(cardId);
    const ops = this.queue.ops.filter((op) => isComment(op) && this.resolveId(cardOf(op)!) === id);
    return this.comments.view(id, ops);
  }

  /**
   * Queues a comment change; it is sent in turn (now, or once the board can be reached). An added
   * comment's draft is cleared (the text is in the queue) unless it changed since. Resolves true when
   * the change was queued.
   */
  async writeComment(cardId: number, change: CommentChange): Promise<boolean> {
    const id = this.resolveId(cardId);
    let body: NewDeckOp;
    switch (change.kind) {
      case 'add':
        if (!change.message.trim()) return false;
        body = { kind: 'addComment', cardId: id, message: change.message, draftRev: this.comments.revision(id) };
        break;
      case 'edit':
        body = { kind: 'editComment', cardId: id, commentId: change.id, base: change.base, message: change.message };
        break;
      case 'delete':
        body = { kind: 'deleteComment', cardId: id, commentId: change.id };
        break;
    }
    const revision = this.comments.revision(id);
    if (this.enqueue(body, { what: describe(body) }) === undefined) return false;
    if (change.kind === 'add') this.comments.sent(id, revision);
    return true;
  }

  // -- labels (the UI calls them tags; notices say "tag") --------------------------------------

  /** Adds a board label. Returns its temporary id, or undefined (with a notice) when refused. */
  createLabel(title: string, color: string): number | undefined {
    if (this.snapshot.board.labels.some((l) => l.title === title)) {
      this.publish({ notice: `A tag named "${title}" already exists.` });
      return undefined;
    }
    let hex: string;
    try {
      hex = normalizeColor(color);
    } catch (err) {
      this.publish({ notice: userMessage(err) });
      return undefined;
    }
    const tempId = this.nextTemp--;
    this.enqueue({ kind: 'createLabel', tempId, title, color: hex }, { what: `add the tag "${title}"` });
    return tempId;
  }

  /** Renames and/or recolours a label. Only the fields given are sent and shown changed. */
  updateLabel(id: number, edit: { title?: string; color?: string }) {
    const { title, color } = edit;
    const labelId = this.resolveId(id);
    if (title !== undefined && this.snapshot.board.labels.some(l => l.id !== labelId && l.title === title)) {
      this.publish({ notice: `A tag named "${title}" already exists.` });
      return;
    }
    const patch = {
      ...(title !== undefined ? { title } : {}),
      ...(color !== undefined ? { color: normalizeColor(color) } : {}),
    };
    if (!Object.keys(patch).length) return;
    const base = this.snapshot.board.labels.find((l) => l.id === labelId) ?? null;
    this.enqueue({ kind: 'updateLabel', labelId, base, patch }, { what: 'update the tag' });
  }

  deleteLabel(id: number) {
    this.enqueue({ kind: 'deleteLabel', labelId: this.resolveId(id) }, { what: 'delete the tag' });
  }

  /** Assigns a board label to a card, unless the card already has it. */
  assignLabel(cardId: number, labelId: number): void {
    const card = this.card(cardId);
    const id = this.resolveId(labelId);
    if (!card || card.labels.some((l) => l.id === id)) return;
    this.enqueueLabels(card, [...card.labels.map((l) => l.id), id]);
  }

  unassignLabel(cardId: number, labelId: number): void {
    const card = this.card(cardId);
    const id = this.resolveId(labelId);
    if (!card || !card.labels.some((l) => l.id === id)) return;
    this.enqueueLabels(card, card.labels.map((l) => l.id).filter((x) => x !== id));
  }

  /** The card's whole label set, relative to the labels shown (the base). */
  private enqueueLabels(card: DeckCard, labels: number[]) {
    this.enqueue(
      { kind: 'editCard', cardId: card.id, base: card, fields: { labels }, shownLabels: card.labels.map((l) => l.id) },
      { what: `change the tags of "${card.title}"` },
    );
  }
}

function sameRefused(a: readonly RefusedOp[], b: readonly RefusedOp[]): boolean {
  return a.length === b.length && a.every((r, i) => r.opId === b[i].opId && r.message === b[i].message);
}

function sameIds(a: readonly number[], b: readonly number[]): boolean {
  const set = new Set(b);
  return a.length === set.size && a.every((id) => set.has(id));
}
