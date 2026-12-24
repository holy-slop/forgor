import { runInSession } from '../session';
import { HttpError, toAppError } from '../errors';
import { errorCategory } from '../errorText';
import type { ConflictCenter } from '../sync/conflicts';
import type { SyncStore } from '../sync/store';
import type { Timers } from '../sync/writeBehind';
import { BoardRecords } from './boardRecords';
import { CommentDrafts } from './commentDrafts';
import { normalizeColor } from './dates';
import { cardRef, runOp, SkipOp, type ExecContext } from './executor';
import { nextOrder } from './order';
import {
  coalesceEdits, isVersioned, labelDelta, resolveOp, tempIds, withOpId, type DeckOp, type NewDeckOp,
} from './ops';
import { applyLabelDelta, applyOp, findCard, sortStacks, type BoardState } from './transforms';
import type { DeckApi, DeckBoard, DeckCard, DeckStack } from './types';

/**
 * One Deck board: stacks, cards and labels. UI-agnostic: the screen subscribes with
 * useSyncExternalStore (same protocol as TaskListController); scripts drive it directly.
 *
 * State = the last confirmed server state + the queue of pending writes, each a plain `DeckOp`
 * (ops.ts). Each op's optimistic effect (`applyOp`, transforms.ts) is replayed on top of the
 * confirmed state, so the snapshot shows every queued edit at once. Writes run in FIFO order
 * (executor.ts sends each). An edit of a card whose last queued op is an edit not yet running merges
 * into it (`coalesceEdits`). A write that succeeds folds the server's answer into the confirmed
 * state. A write that can't reach the server stays queued (no notice): the worker stops and reads
 * the board before its next send (`flush`, a refresh or a new edit starts it again). A write that
 * fails otherwise is dropped (which rolls back exactly its effect), sets a notice, and the board is
 * refetched once the queue is empty. A refresh replaces the confirmed state; pending writes stay
 * visible on top of it. Comments never wait: one that can't be sent now is dropped with a notice.
 *
 * Persistence (with `records`, boardRecords.ts): the queue, the temporary id map and the confirmed
 * state are stored, and `hydrate()` restores them, so the board shows offline and its queue survives
 * a restart. An op is stored before it may be sent, and deleted with its commit.
 *
 * New cards, stacks and labels get a negative temporary id until the server answers; every
 * method accepts the temporary id, also afterwards (`resolveId`). Writes that refer to an item
 * whose creation failed are dropped silently (the failed creation already showed a notice).
 *
 * Card edits go through `DeckApi.updateCard` (re-GET + full PUT) with the confirmed version as
 * `basedOn`; a card that changed on the server meanwhile is still written (on top of the latest
 * version) and a notice says so. Moves refetch the stacks afterwards, because Deck renumbers the
 * whole target stack and bumps the version of every card in it.
 */

export interface DescriptionDraft {
  original: string;
  markdown: string;
  plain: boolean;
}

export interface DeckBoardSnapshot {
  board: DeckBoard;
  removed?: boolean;
  /** Stacks in board order, each with its cards in order, including pending edits. */
  stacks: DeckStack[];
  loading: boolean;
  loadedOnce: boolean;
  /** Queued + in-flight writes. */
  pending: number;
  /** Last user-facing message (failed write, change made elsewhere); cleared by `clearNotice`. */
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
  /** Where the board's conflicts go (D3). */
  conflicts?: ConflictCenter;
  /** The records' retry timers (tests). */
  timers?: Timers;
}

export type CardEdit = Partial<Pick<DeckCard, 'title' | 'description' | 'duedate'>>;

export type CommentChange =
  | { kind: 'add'; message: string }
  /** `base`: the message the edit started from. */
  | { kind: 'edit'; id: number; message: string; base: string }
  | { kind: 'delete'; id: number };

interface OpMeta {
  /** For the failure notice, e.g. `save "Title"` (stored with the op). */
  what: string;
  /** The op ran without an error (a comment's sender waits for it; in memory only). */
  onSuccess?: () => void;
}

type EditOp = Extract<DeckOp, { kind: 'editCard' }>;

const isComment = (op: DeckOp) => op.kind === 'addComment' || op.kind === 'editComment' || op.kind === 'deleteComment';

/** A random op id part: op ids stay unique across restarts. */
const randomId = () => Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);

/** The card whose confirmed version this op's answer replaces. */
function writtenCard(op: DeckOp): number | undefined {
  if (op.kind === 'createCard') return op.tempId;
  return isVersioned(op) ? op.cardId : undefined;
}

function differsFromReadback(base: DeckCard, saved: DeckCard): boolean {
  return base.title !== saved.title || base.description !== saved.description ||
    base.duedate !== saved.duedate || base.done !== saved.done ||
    base.stackId !== saved.stackId || base.order !== saved.order ||
    base.archived !== saved.archived || base.ownerUid !== saved.ownerUid ||
    base.commentsCount !== saved.commentsCount || base.labels.length !== saved.labels.length ||
    base.labels.some(label => !saved.labels.some(other => other.id === label.id));
}

function withoutUndefined<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** The failure's message for a notice (a lost connection says so); logs take `errorCategory` instead. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? toAppError(err).message : String(err);
}

// -- controller --------------------------------------------------------------------------------

export class DeckBoardController {
  private readonly comments = new CommentDrafts((id) => this.resolveId(id));

  onCommentDraft(cardId: number, changed: () => void) {
    return this.comments.onChange(cardId, changed);
  }

  onCommentClear(cardId: number, clear: (submitted: string) => void) {
    return this.comments.onClear(cardId, clear);
  }

  commentDraft(id: number) {
    return this.comments.text(id);
  }

  sendingComment(id: number) {
    return this.comments.sending(id);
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
  /** Pending writes as plain data, oldest first; the head is in flight. */
  private readonly queue: DeckOp[] = [];
  /** In-memory extras per op id: the notice wording and a comment sender's callback. */
  private readonly meta = new Map<string, OpMeta>();
  /** Queued edits whose base was advanced over a change made elsewhere. */
  private readonly changedOps = new Set<string>();
  private opSeq = 0;
  private readonly opPrefix = randomId();
  private working: Promise<void> | null = null;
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
  private generation = 0;
  private readonly idMap = new Map<number, number>();
  /** Below every temporary id handed out before, also before a restart (`hydrate` lowers it further). */
  private nextTemp = -Date.now();
  private readonly now: () => Date;
  private readonly records: BoardRecords | undefined;
  private hydration: Promise<void> | null = null;

  constructor(
    private readonly api: DeckApi,
    board: DeckBoard,
    private readonly options: DeckBoardControllerOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.confirmed = { board, stacks: [] };
    this.snapshot = { board, stacks: [], loading: false, loadedOnce: false, pending: 0 };
    if (options.records) {
      this.records = new BoardRecords(options.records, board.id, {
        queue: () => this.queue,
        what: (opId) => this.meta.get(opId)?.what ?? '',
        confirmed: () => this.confirmed,
        ids: () => this.idMap,
        changed: () => this.publish(),
        recovered: () => {
          if (this.working) this.resumeAfterWork = true;
          else if (this.queue.length) this.kick();
        },
        log: (message) => this.log(message),
      }, options.timers);
    }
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

  private publish(patch: Partial<DeckBoardSnapshot> = {}) {
    let view = this.confirmed;
    for (const op of this.queue) view = applyOp(view, resolveOp(op, (id) => this.resolveId(id)));
    if ('notice' in patch) patch.noticeId = patch.notice === undefined ? undefined : ++this.noticeSeq;
    this.snapshot = {
      ...this.snapshot, ...patch, board: view.board, removed: view.removed, stacks: view.stacks,
      // Unreadable records may hold unsent changes: counted, never sent.
      pending: this.queue.length + (this.records?.unreadable ?? 0), storage: this.records?.storage,
    };
    for (const l of this.listeners) l();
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

  /** Only a completed, current listing can confirm a missing card. */
  private async readBoard(): Promise<boolean> {
    if (this.confirmed.removed) return false;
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
        this.publish({ loading: false, error: errorMessage(err) });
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
    const { board, ops, ids, tempFloor } = await records.restore();
    for (const [temp, id] of ids) if (!this.idMap.has(temp)) this.idMap.set(temp, id);
    this.nextTemp = Math.min(this.nextTemp, tempFloor);
    for (const { op, what } of ops) this.meta.set(op.opId, { what });
    this.queue.unshift(...ops.map((stored) => stored.op));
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
      this.queue.splice(0, ops.length);
      for (const { op } of ops) this.meta.delete(op.opId);
      records.unusable(ops.length);
      this.publish(cached ? { loadedOnce: true } : {});
    }
  }

  /** Resolves when every change recorded so far is stored (waits through failed, retried writes). */
  persisted(): Promise<void> {
    return this.records?.persisted() ?? Promise.resolve();
  }

  /**
   * The account is gone (signed out or closed): nothing more is sent or stored (a failed write's
   * retry stops). The records are left as they are.
   */
  dispose(): void {
    this.disposed = true;
    this.records?.dispose();
  }

  // -- worker ----------------------------------------------------------------------------------

  private enqueue(body: NewDeckOp, meta: OpMeta) {
    if (this.snapshot.removed || this.disposed) return;
    if (body.kind === 'editCard' && this.coalesce(body)) return;
    const op = withOpId(body, `${this.opPrefix}-${++this.opSeq}`);
    this.queue.push(op);
    this.meta.set(op.opId, meta);
    this.records?.markOp(op.opId);
    this.publish();
    this.kick();
  }

  /**
   * Merges an edit into the card's last queued op when that is an edit not yet running, and no op
   * after it creates an item the edit names (a tag or column made since must exist first).
   */
  private coalesce(body: Omit<EditOp, 'opId' | 'attempts'>): boolean {
    const id = this.resolveId(body.cardId);
    const named = new Set(tempIds({ ...body, opId: '', attempts: 0 }));
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const op = this.queue[i];
      if ('tempId' in op && named.has(op.tempId)) return false;
      const card = 'cardId' in op ? op.cardId : op.kind === 'createCard' ? op.tempId : undefined;
      if (card === undefined || this.resolveId(card) !== id) continue;
      if (op.kind !== 'editCard' || op.opId === this.running) return false;
      const merged = coalesceEdits(op, { ...body, opId: op.opId, attempts: op.attempts });
      this.queue[i] = merged;
      // Several actions: the notice names the card.
      this.meta.set(op.opId, { what: `save "${merged.fields.title ?? this.card(id)?.title ?? body.base.title}"` });
      this.records?.markOp(op.opId);
      this.publish();
      return true;
    }
    return false;
  }

  private kick() {
    if (this.working || this.disposed) return;
    this.stopped = false;
    // A follow-up refresh can synchronously publish and enqueue before its first await.
    // Install the worker promise before any of that code can run.
    this.working = Promise.resolve().then(() => this.work()).finally(() => {
      this.working = null;
      const resume = this.resumeAfterWork;
      this.resumeAfterWork = false;
      if (resume || (!this.stopped && (this.queue.length > 0 || this.needsRefresh))) this.kick();
    });
  }

  /** The worker stops with ops left; comments behind them are dropped (their sender is told). Returns false. */
  private stop(reason: string): false {
    this.stopped = true;
    const comments = this.queue.filter(isComment);
    if (!comments.length) return false;
    for (const op of comments) {
      this.queue.splice(this.queue.indexOf(op), 1);
      this.meta.delete(op.opId);
      this.records?.markOp(op.opId);
    }
    this.report(`Couldn't ${this.whatOf(comments.at(-1)!)}. ${reason}`);
    return false;
  }

  private whatOf(op: DeckOp) {
    return this.meta.get(op.opId)?.what ?? 'save a change';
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
    cardSaved: (op, card) => {
      // A description draft's edit landed: the draft is done.
      if (op.kind === 'editCard' && op.openedDescription !== undefined) this.drafts.delete(this.resolveId(op.cardId));
      if (this.changedOps.has(op.opId) || card.changedOnServer) this.changedElsewhere(card.title);
    },
    refreshLater: () => { this.needsRefresh = true; },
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
      if (!this.queue.length) {
        if (!this.needsRefresh) return;
        this.needsRefresh = false;
        await this.refresh().catch(() => undefined);
        continue;
      }
      // Without records or a stale board there is nothing to wait for: send in this turn.
      if ((this.records || this.stale) && !(await this.readyToSend())) return;
      const op = this.queue[0]; // read again: it may have taken a merge meanwhile
      if (!op) continue;
      const before = this.confirmed;
      const outcome = await this.send(op);
      if (outcome === 'wait') return;
      if (outcome !== 'retry') this.finish(op, before, outcome.notice);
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
      if (this.records?.blocked) return this.stop(this.records.storage ?? '');
      if (this.stale && !this.confirmed.removed) {
        try {
          await this.readBoard();
        } catch (err) {
          return this.stop(errorMessage(err));
        }
        this.stale = false;
        continue;
      }
      if (this.records && !(await this.records.stored())) return this.stop(this.records.storage ?? '');
      return !this.disposed;
    }
  }

  /** Sends the head op: 'wait' (it stays queued and the worker stops), 'retry', or its outcome. */
  private async send(op: DeckOp): Promise<'wait' | 'retry' | { notice?: string }> {
    this.running = op.opId;
    try {
      const commit = await runInSession(this.api.session, () => runOp(this.api, op, this.ctx));
      this.meta.get(op.opId)?.onSuccess?.();
      this.confirmed = commit(this.confirmed);
      this.commits++;
      this.advanceQueuedBases(op);
      return {};
    } catch (err) {
      return await this.failed(op, err);
    } finally {
      this.running = undefined;
    }
  }

  private async failed(op: DeckOp, err: unknown): Promise<'wait' | 'retry' | { notice?: string }> {
    if (errorCategory(err) === 'offline' && !isComment(op)) {
      // Not sent: it waits, and the board is read before the next try.
      this.log('write waits: offline');
      this.stale = true;
      this.stop(errorMessage(err));
      return 'wait';
    }
    let notice: string | undefined;
    if (isVersioned(op) && err instanceof HttpError && err.status === 404) {
      const id = this.resolveId(op.cardId);
      const refreshed = await this.readBoard().catch(() => false);
      if (refreshed && !findCard(this.confirmed, id)) {
        notice = 'The card was deleted on the server. Your change was not saved.';
      } else if (op.attempts === 0) {
        this.queue[0] = { ...op, attempts: op.attempts + 1 };
        this.records?.markOp(op.opId);
        this.publish({ notice: 'Couldn’t reach the card. Retrying your changes.' });
        return 'retry';
      } else {
        notice = `Couldn't ${this.whatOf(op)} — the server said not found.`;
      }
    } else if (err instanceof SkipOp) {
      // Its creation failed (that showed a notice). Part of the op may have been written: read again.
      this.needsRefresh = true;
    } else {
      notice = `Couldn't ${this.whatOf(op)}. ${errorMessage(err)}`;
      this.needsRefresh = true;
      this.log(`write failed: ${errorCategory(err)}`);
    }
    this.draftFailed(op);
    return { notice };
  }

  /** The op is done (committed or dropped): it leaves the queue and its record goes with the commit. */
  private finish(op: DeckOp, before: BoardState, notice: string | undefined) {
    this.queue.shift();
    this.meta.delete(op.opId);
    this.changedOps.delete(op.opId);
    // Deleted in the same batch as its commit.
    this.records?.markOp(op.opId);
    if (this.confirmed !== before) this.records?.markBoard();
    if (this.confirmed.removed) {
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

  private advanceQueuedBases(op: DeckOp) {
    // Only local writes to this card (including destination renumbering)
    // can advance a queued edit. A general refresh cannot.
    const written = writtenCard(op);
    for (const [i, pending] of this.queue.entries()) {
      if (!isVersioned(pending)) continue;
      const id = this.resolveId(pending.base.id);
      const saved = findCard(this.confirmed, id);
      if (!saved) continue;
      if (written !== undefined && this.resolveId(written) === id) {
        this.queue[i] = { ...pending, base: saved };
        this.records?.markOp(pending.opId);
        continue;
      }
      let base = pending.base;
      if (op.kind === 'editCard' && op.fields.labels && this.resolveId(op.cardId) === id) {
        const resolved = resolveOp(op, (x) => this.resolveId(x)) as EditOp;
        base = applyLabelDelta(base, labelDelta(resolved), this.confirmed.board);
      } else if (op.kind === 'moveCard' && this.resolveId(op.stackId) === saved.stackId) {
        base = { ...base, stackId: saved.stackId, order: saved.order };
        // Deck changes completion only for the card crossing columns.
        if (this.resolveId(op.cardId) === id && pending.base.stackId !== saved.stackId) {
          const stacks = this.confirmed.stacks;
          if (stacks.find(s => s.id === saved.stackId)?.isDoneColumn) {
            if (saved.done === null) this.changedOps.add(pending.opId);
            else base.done = saved.done;
          } else if (stacks.find(s => s.id === pending.base.stackId)?.isDoneColumn) {
            base.done = null;
          }
        }
      } else {
        continue;
      }
      // Accept the local version bump, but remember unrelated changes even
      // if another readback arrives before this edit reaches the queue head.
      if (differsFromReadback(base, saved)) this.changedOps.add(pending.opId);
      this.queue[i] = { ...pending, base: { ...base, lastModified: saved.lastModified, etag: saved.etag } };
      this.records?.markOp(pending.opId);
    }
  }

  // Optimistic labels and moves may still be several operations away. Compare
  // readbacks against confirmed fields, falling back to the draft for a new card.
  private editBase(card: DeckCard): DeckCard {
    return findCard(this.confirmed, card.id) ?? card;
  }

  private changedElsewhere(title: string) {
    this.publish({ notice: `"${title}" was changed elsewhere too. Your change was saved on top of the latest version.` });
  }

  // -- cards -----------------------------------------------------------------------------------

  /** Adds a card at the bottom of the stack. Returns its temporary id. */
  createCard(stackId: number, title: string, fields: Pick<CardEdit, 'description' | 'duedate'> = {}): number {
    const tempId = this.nextTemp--;
    const stack = this.snapshot.stacks.find((x) => x.id === this.resolveId(stackId));
    this.enqueue({
      kind: 'createCard', tempId, stackId: this.resolveId(stackId), title,
      order: stack ? nextOrder(stack.cards) : 0, fields: withoutUndefined(fields),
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

  private queueEdit(cardId: number, patch: CardEdit, draft?: DescriptionDraft) {
    const card = this.card(cardId);
    const fields = withoutUndefined(patch);
    if (!card || Object.keys(fields).length === 0) return;
    this.enqueue({
      kind: 'editCard', cardId: this.resolveId(cardId), base: this.editBase(card), fields,
      // A comment readback or queued write can advance the version while
      // the open editor still displays an earlier description.
      ...(draft ? { openedDescription: draft.original } : {}),
    }, { what: `save "${fields.title ?? card.title}"` });
  }

  setDone(cardId: number, done: boolean): void {
    const card = this.card(cardId);
    if (!card) return;
    this.enqueue({
      kind: 'editCard', cardId: this.resolveId(cardId), base: this.editBase(card),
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
    this.enqueue({
      kind: 'moveCard', cardId: this.resolveId(cardId), base: card, stackId: this.resolveId(stackId), index,
      at: this.now().toISOString(),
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
    this.enqueue({ kind: 'archiveBoard', base: this.snapshot.board }, { what: 'archive the board' });
  }

  deleteBoard() {
    this.enqueue({ kind: 'deleteBoard', base: this.snapshot.board }, { what: 'delete the board' });
  }

  // -- comments --------------------------------------------------------------------------------

  async listComments(cardId: number) {
    await this.flush();
    return runInSession(this.api.session, () => this.api.listComments(cardRef(this.ctx, cardId)));
  }

  async writeComment(cardId: number, change: CommentChange): Promise<boolean> {
    if (change.kind !== 'add') return this.queueComment(cardId, change);
    if (this.sendingComment(cardId)) return false;

    const revision = this.comments.begin(cardId);
    let confirmed = false;
    try {
      confirmed = await this.queueComment(cardId, change, revision);
      return confirmed;
    } finally {
      this.comments.finish(cardId, revision, confirmed);
      this.publish();
    }
  }

  private async queueComment(cardId: number, change: CommentChange, draftRev = 0): Promise<boolean> {
    let saved = false;
    const id = this.resolveId(cardId);
    const body: NewDeckOp = change.kind === 'add'
      ? { kind: 'addComment', cardId: id, message: change.message, draftRev }
      : change.kind === 'edit'
        ? { kind: 'editComment', cardId: id, commentId: change.id, base: change.base, message: change.message }
        : { kind: 'deleteComment', cardId: id, commentId: change.id };
    this.enqueue(body, { what: change.kind + ' a comment', onSuccess: () => { saved = true; } });
    await this.flush();
    return saved;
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
      this.publish({ notice: errorMessage(err) });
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

  /** The card's whole label set, relative to the labels shown; the base is the confirmed card, as for every edit. */
  private enqueueLabels(card: DeckCard, labels: number[]) {
    this.enqueue(
      { kind: 'editCard', cardId: card.id, base: this.editBase(card), fields: { labels }, shownLabels: card.labels.map((l) => l.id) },
      { what: `change the tags of "${card.title}"` },
    );
  }
}
