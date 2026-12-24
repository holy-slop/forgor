import { errorCategory, isTransient } from '../errorText';
import { runInSession } from '../session';
import type { BoardCore } from './boardCore';
import type { BoardRecords } from './boardRecords';
import type { DeckBoardControllerOptions } from './boardTypes';
import { conflictReason, type ConflictDraft, type OpProgress } from './conflicts';
import { INTERRUPTED_POST, runOp, UncertainPost, type ExecContext } from './executor';
import { classifyFailure, userMessage } from './opQueue';
import type { DeckOp } from './ops';
import { sortStacks, type BoardState } from './transforms';
import type { DeckApi, DeckBoard, DeckStack } from './types';

type Outcome = 'commit' | 'stay' | 'wait' | { notice?: string };

/** Another try may get past it: not a refusal, nor a paused sign-in. */
function retryable(err: unknown): boolean {
  const category = errorCategory(err);
  return isTransient(err) && category !== 'auth' && category !== 'cancelled';
}

/**
 * Keeps one board in sync with the Deck server (boardController.ts describes the model): restores
 * the stored queue and confirmed board (`hydrate`), reads the board (`refresh`), and runs the
 * single FIFO worker that sends the queued ops (executor.ts merges each with the cloud first) and
 * folds each answer into the confirmed state. Before each send the gate (`readyToSend`) waits:
 * nothing is sent while records are unreadable or the board isn't created yet, a stale board is
 * read first, and the queue is stored first. A failed op waits, is refused, or is held on its
 * conflict (stored before the hold).
 */
export class BoardSync {
  private working: Promise<void> | null = null;
  /** The worker stopped on a failure another try may get past (`stalled`). */
  private retryWanted = false;
  /** The worker stopped with ops left (offline, or the store failing): only a new start resumes it. */
  private stopped = false;
  /** The store recovered while the worker ran: start it again once it has finished. */
  private resumeAfterWork = false;
  /** Successful writes so far: a refresh that overlapped one is repeated. */
  private commits = 0;
  private generation = 0;
  private hydration: Promise<void> | null = null;

  constructor(
    private readonly core: BoardCore,
    private readonly api: DeckApi,
    private readonly options: DeckBoardControllerOptions,
  ) {}

  // -- persistence -----------------------------------------------------------------------------

  /** See `DeckBoardController.hydrate`. */
  hydrate(): Promise<void> {
    if (!this.core.records) return Promise.resolve();
    this.hydration ??= this.restore(this.core.records);
    return this.hydration;
  }

  private async restore(records: BoardRecords): Promise<void> {
    const core = this.core;
    const { board, ops, ids, tempFloor, comments } = await records.restore();
    for (const [temp, id] of ids) if (!core.idMap.has(temp)) core.idMap.set(temp, id);
    core.comments.restore(comments);
    core.nextTemp = Math.min(core.nextTemp, tempFloor);
    core.queue.restore(ops);
    if (ops.length) core.stale = true;
    const cached = board && !core.snapshot.loadedOnce;
    if (cached) core.confirmed = { board: board.board, stacks: sortStacks(board.stacks) };
    records.resume();
    core.log(`hydrate: ${ops.length} ops${cached ? ', cached board' : ''}`);
    try {
      core.publish(cached ? { loadedOnce: true } : {});
    } catch (err) {
      // An op passed the checks but can't be shown: it counts as unreadable (kept, never sent).
      core.log(`hydrate: stored ops unusable: ${errorCategory(err)}`);
      core.queue.unrestore(ops.length);
      records.unusable(ops.length);
      core.publish(cached ? { loadedOnce: true } : {});
      return;
    }
    // A comment stamped before the restart: its POST was cut short and may have landed.
    for (const { op } of ops) {
      if (op.kind === 'addComment' && op.sent && op.refused === undefined && !op.hold) {
        this.refuse(op, `Couldn't ${core.queue.what(op.opId)}. ${INTERRUPTED_POST}`);
      }
    }
  }

  // -- loading ---------------------------------------------------------------------------------

  /** See `DeckBoardController.refresh`. */
  async refresh(): Promise<void> {
    if (this.core.records) await this.hydrate();
    await this.readBoard();
    if (this.core.queue.length) this.kick();
  }

  /**
   * Only a completed, current listing can confirm a missing card. An offline failure of a board
   * already shown (loaded or restored) sets no error: the status line says offline (quiet
   * while offline: docs/behaviour-rules.md, "Offline is quiet"); a board never shown says it
   * couldn't load.
   */
  private async readBoard(): Promise<boolean> {
    const core = this.core;
    if (core.confirmed.removed) return false;
    // Created here, not on the server yet: nothing to read, it is all queued.
    if (core.boardId < 0) {
      core.publish({ loading: false, loadedOnce: true });
      return false;
    }
    const generation = ++this.generation;
    core.publish({ loading: true });
    for (let attempt = 0; ; attempt++) {
      const commits = this.commits;
      let boards: DeckBoard[];
      let stacks: DeckStack[];
      try {
        [boards, stacks] = await runInSession(this.api.session, () =>
          Promise.all([this.api.listBoards(), this.api.listStacks(core.boardId)]));
      } catch (err) {
        if (generation !== this.generation) return false;
        const quiet = errorCategory(err) === 'offline' && core.snapshot.loadedOnce;
        core.publish({ loading: false, ...(quiet ? {} : { error: userMessage(err) }) });
        throw err;
      }
      // A write finished meanwhile: this answer may predate it, so ask again.
      if (generation !== this.generation) return false;
      if (this.commits !== commits) {
        if (attempt < 3) continue;
        core.needsRefresh = true;
        this.kick();
        return false;
      }
      const board = boards.find((b) => b.id === core.boardId);
      core.confirmed = { board: board ?? core.confirmed.board, stacks: sortStacks(stacks) };
      core.stale = false;
      core.records?.markBoard();
      core.publish({
        loading: false,
        loadedOnce: true,
        error: board ? undefined : 'This board was archived or deleted.',
      });
      core.log(`refresh: ${stacks.length} stacks`);
      return true;
    }
  }

  // -- worker ----------------------------------------------------------------------------------

  /** See `DeckBoardController.stalled`. */
  stalled(): boolean {
    return this.retryWanted && !this.working && !this.core.disposed && this.core.queue.length > 0;
  }

  /** Sends the queue (also one that waited, e.g. offline) and resolves when the worker stops. */
  async flush(): Promise<void> {
    if (this.core.queue.length) this.kick();
    while (this.working) await this.working;
  }

  /** The device store recovered: send the queue (once a running worker has finished). */
  recovered() {
    if (this.working) this.resumeAfterWork = true;
    else if (this.core.queue.length) this.kick();
  }

  /** The first op that may be sent now. */
  private next(): DeckOp | undefined {
    return this.core.queue.next(this.core.view());
  }

  /** Starts the worker unless it runs. */
  kick() {
    if (this.working || this.core.disposed) return;
    this.stopped = false;
    this.retryWanted = false;
    // A follow-up refresh can synchronously publish and enqueue before its first await.
    // Install the worker promise before any of that code can run.
    this.working = Promise.resolve().then(() => this.work()).finally(() => {
      this.working = null;
      const resume = this.resumeAfterWork;
      this.resumeAfterWork = false;
      if (resume || (!this.stopped && (this.next() || this.core.needsRefresh))) this.kick();
    });
  }

  /** The worker stops with ops left (they wait for the next start). Returns false. */
  private stop(): false {
    this.stopped = true;
    return false;
  }

  /** A failure notice: the signed-in presenter's when there is one, else the board's. */
  private report(notice: string) {
    if (!this.options.onWriteFailure) return this.core.publish({ notice });
    this.options.onWriteFailure(notice);
    this.core.publish();
  }

  private readonly ctx: ExecContext = {
    resolveId: (id) => this.core.resolveId(id),
    confirmed: () => this.core.confirmed,
    now: () => this.core.now(),
    created: (tempId, id) => this.created(tempId, id),
    taken: (id) => [...this.core.idMap.values()].includes(id),
    refreshLater: () => { this.core.needsRefresh = true; },
    commented: (cardId, change) => this.core.comments.apply(cardId, change),
  };

  private async work(): Promise<void> {
    const core = this.core;
    if (core.records) await this.hydrate();
    while (!core.disposed) {
      if (!this.next()) {
        if (!core.needsRefresh) return;
        core.needsRefresh = false;
        await this.refresh().catch(() => undefined);
        continue;
      }
      // With records, a stale board or a board not created yet, the gate decides; otherwise send in this turn.
      if ((core.records || core.stale || core.boardId < 0) && !(await this.readyToSend())) return;
      let op = this.next(); // read again: it may have taken a merge meanwhile
      if (!op) continue;
      if (core.queue.unstamped(op)) {
        core.queue.stamp(op, core.confirmed, core.now());
        if (core.records && !(await this.readyToSend())) return;
        op = this.next();
        if (!op || core.queue.unstamped(op)) continue;
      }
      const before = core.confirmed;
      const outcome = await this.send(op);
      if (outcome === 'wait') return;
      if (outcome === 'stay') continue;
      this.finish(op, before, outcome === 'commit' ? undefined : outcome.notice);
    }
  }

  /**
   * The gate before each send: nothing is sent while records are unreadable, a stale board is read
   * first, and the queue is stored first (docs/behaviour-rules.md, "Store before send"; the store's
   * recovery resumes it). False: the worker stopped.
   */
  private async readyToSend(): Promise<boolean> {
    const core = this.core;
    for (;;) {
      if (core.disposed) return false;
      // The board's own create hasn't run yet (boardList.ts): its queue waits for it.
      if (core.records?.blocked || core.boardId < 0) return this.stop();
      if (core.stale && !core.confirmed.removed) {
        try {
          await this.readBoard();
        } catch (err) {
          this.retryWanted = retryable(err);
          return this.stop();
        }
        core.stale = false;
        continue;
      }
      if (core.records && !(await core.records.stored())) return this.stop();
      return !core.disposed;
    }
  }

  private async send(op: DeckOp): Promise<Outcome> {
    const core = this.core;
    core.running = op.opId;
    try {
      const commit = await runOp(this.api, op, this.ctx);
      core.confirmed = commit(core.confirmed);
      this.commits++;
      core.tagLog.committed(op);
      // A description draft's edit landed: the draft is done.
      core.drafts.landed(op);
      return 'commit';
    } catch (err) {
      return await this.failed(op, err);
    } finally {
      core.running = undefined;
    }
  }

  /** What a failed op does next (opQueue.ts `classifyFailure`). */
  private async failed(op: DeckOp, err: unknown): Promise<Outcome> {
    const core = this.core;
    // A comment that failed before its POST (or at sign-in) was not posted: it may be sent again.
    if (op.kind === 'addComment' && op.sent && !(err instanceof UncertainPost)) op = core.queue.unstamp(op);
    const failure = classifyFailure(op, err);
    const what = core.queue.what(op.opId);
    switch (failure.kind) {
      case 'conflict':
        return this.holdOn(failure.progress ? this.advance(failure.progress) : op, failure.draft);
      case 'skip':
        // Its creation failed. Part of the op may have been written: read again.
        core.needsRefresh = true;
        return {};
      case 'wait':
        // Not sent, or worth another try: it waits, and the board is read before the next one.
        core.log(`write waits: ${failure.category}`);
        if (failure.attempts !== op.attempts) core.queue.replace({ ...op, attempts: failure.attempts });
        core.stale = true;
        this.retryWanted = failure.category !== 'auth' && failure.category !== 'cancelled';
        this.stop();
        return 'wait';
      case 'refuse':
        core.log(`write refused: ${failure.category}`);
        this.refuse(op, `Couldn't ${what}. ${failure.reason}`, failure.attempts);
        return 'stay';
    }
  }

  /**
   * The op waits for Retry or Discard (listed in `refused`) and, as in the task list, the refusal
   * is told once as a notice; the board is read again (the cloud may differ).
   */
  private refuse(op: DeckOp, message: string, attempts = op.attempts) {
    this.core.queue.refuse(op, message, attempts);
    this.core.needsRefresh = true;
    this.report(message);
  }

  /**
   * Holds the op on its conflict, stored first (a hold never points at a missing conflict). When
   * the conflict can't be stored nothing is held: the storage trouble shows and the worker stops.
   */
  async holdOn(op: DeckOp, draft: ConflictDraft): Promise<Outcome> {
    const core = this.core;
    core.needsRefresh = true;
    if (!core.holds.recordable) {
      this.refuse(op, `Couldn't ${core.queue.what(op.opId)}. ${conflictReason(draft)}`);
      return 'stay';
    }
    const id = await core.holds.record(draft.hold?.board ? { ...draft, detail: { texts: this.lostWithBoard() } } : draft);
    if (core.disposed) return 'wait';
    if (id === undefined) {
      core.unstoredConflict = op.opId;
      this.retryWanted = true; // only another try stores it
      this.stop();
      core.publish();
      return 'wait';
    }
    if (core.unstoredConflict === op.opId) core.unstoredConflict = undefined;
    core.queue.hold(op.opId, id, draft.hold);
    core.drafts.failed(op);
    core.publish();
    return 'stay';
  }

  /** The texts a board gone in the cloud would take along: queued changes and unsent comment drafts (to Copy). */
  private lostWithBoard(): string[] {
    return [...new Set([...this.core.queue.queuedTexts(), ...this.core.comments.draftTexts()])];
  }

  /** What the op wrote before its conflict: confirmed, and the op moves past it (conflicts.ts `OpProgress`). */
  private advance(progress: OpProgress): DeckOp {
    const core = this.core;
    core.confirmed = progress.commit(core.confirmed);
    core.records?.markBoard();
    core.queue.replace(progress.op);
    return progress.op;
  }

  /** The op is done (committed or dropped): it leaves the queue and its record goes with the commit. */
  private finish(op: DeckOp, before: BoardState, notice: string | undefined) {
    const core = this.core;
    core.queue.finish(op.opId);
    if (core.unstoredConflict === op.opId) core.unstoredConflict = undefined;
    if (core.confirmed !== before) core.records?.markBoard();
    // A card (or board) gone for good takes its comment records along.
    if (op.kind === 'deleteCard') core.comments.forget(op.cardId);
    if (core.confirmed.removed) {
      core.comments.forgetAll();
      this.generation++;
      core.needsRefresh = false;
      this.options.onBoardCommit?.(undefined);
    } else if (before.board !== core.confirmed.board) {
      this.options.onBoardCommit?.(core.confirmed.board);
    }
    if (notice && this.options.onWriteFailure) {
      this.options.onWriteFailure(notice);
      notice = undefined;
    }
    core.publish(core.confirmed.removed ? { loading: false } : notice ? { notice } : {});
  }

  /** A creation answered: later calls and drafts use the server id. */
  private created(tempId: number, id: number) {
    const core = this.core;
    core.idMap.set(tempId, id);
    core.records?.markIds();
    core.comments.move(tempId, id);
    core.drafts.moved(tempId, id);
  }
}
