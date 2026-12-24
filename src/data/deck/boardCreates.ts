import { errorCategory } from '../errorText';
import { conflictId, type Conflict, type Resolution } from '../sync/conflicts';
import { opPrefix, type StoredOp } from './boardRecords';
import type { BoardListCache } from './boardListCache';
import { BoardsUnreadable, CREATES, newBoard, OWNER, type BoardListCore, type CreateOp, type Move } from './boardListCore';
import type { BoardMoves } from './boardMoves';
import { RIGHTS_LOST } from './conflicts';
import { normalizeColor } from './dates';
import { runOp, sentStamp } from './executor';
import { classifyFailure } from './opQueue';

/** The queued board creates, their worker, and their conflicts' resolutions (boardList.ts). */
export class BoardCreates {
  constructor(
    private readonly core: BoardListCore,
    private readonly listing: BoardListCache,
    private readonly mover: BoardMoves,
  ) {}

  /** The create whose POST is out (it can't be cancelled meanwhile). */
  sending: number | undefined;
  working: Promise<void> | null = null;
  /** The worker stopped with work left (offline, store trouble): only a new start resumes it. */
  stopped = false;
  /** The worker's last run stopped on a failure another try may get past (`stalled`). */
  retryWanted = false;

  /**
   * Ends the holds whose conflict the center doesn't have (lost in a crash between the two writes).
   * Call once both have hydrated.
   */
  releaseOrphanHolds(): void {
    const center = this.core.options.conflicts;
    let released = false;
    this.core.creates = this.core.creates.map((op) => {
      if (!op.hold || center?.has(op.hold.conflict)) return op;
      released = true;
      const { hold: _, ...free } = op;
      return free;
    });
    if (!released) return;
    this.core.mark(CREATES);
    this.core.publish();
    this.kick();
  }

  /**
   * Queues a new board; it shows at once. Returns its temporary id (its routes follow it: `current`).
   * Throws `BoardsUnreadable` while the boards created here can't be read.
   */
  create(input: { title: string; color: string }): number {
    if (this.core.blocked) throw new BoardsUnreadable();
    const tempId = this.core.nextTemp--;
    const op: CreateOp = {
      kind: 'createBoard', tempId, title: input.title, color: normalizeColor(input.color),
      opId: `${this.core.prefix}-${++this.core.seq}`, attempts: 0,
    };
    this.core.creates = [...this.core.creates, op];
    this.core.mark(CREATES);
    this.core.publish();
    this.kick();
    this.core.options.onEdit?.();
    return tempId;
  }

  /** Sends the queued creates (also those that waited, e.g. offline) and resolves when the worker stops. */
  async flush(): Promise<void> {
    if (this.core.creates.length || this.core.moves.length) this.kick();
    while (this.working) await this.working;
  }

  /**
   * A create waits after a failure another try may get past (offline, server trouble, a listing
   * that failed): the sync scheduler's backoff retries. Held or refused creates (they wait for the
   * user) and a paused sign-in are not stalled; a create is refused after 5 such tries (opQueue.ts).
   */
  stalled(): boolean {
    return this.retryWanted && !this.working && !this.core.disposed && this.next() !== undefined;
  }

  kick() {
    if (this.working || this.core.disposed) return;
    this.stopped = false;
    this.retryWanted = false;
    this.working = Promise.resolve().then(() => this.work()).finally(() => {
      this.working = null;
      if (!this.stopped && (this.nextMove() || this.nextDrop() !== undefined || this.next())) this.kick();
    });
  }

  /** The first move that may be done: not one whose records can't be read. */
  nextMove(): Move | undefined {
    return this.core.moves.find((m) => !this.core.stuck.has(m.temp));
  }

  /** A create whose drop couldn't be stored before (forgotten once its create is gone). */
  nextDrop(): number | undefined {
    for (const temp of this.core.failedDrops) {
      if (this.core.creates.some((o) => o.tempId === temp)) return temp;
      this.core.failedDrops.delete(temp);
    }
    return undefined;
  }

  stop() {
    this.stopped = true;
  }

  /** The first create that may be sent: not held, not refused, not being dropped. */
  next(): CreateOp | undefined {
    return this.core.creates.find((op) => !op.hold && op.refused === undefined && !this.core.dropping.has(op.tempId));
  }

  replace(op: CreateOp) {
    this.core.creates = this.core.creates.map((o) => (o.opId === op.opId ? op : o));
    this.core.mark(CREATES);
  }

  async work(): Promise<void> {
    await this.core.hydrate();
    while (!this.core.disposed) {
      if (this.core.blocked) return this.stop();
      const move = this.nextMove();
      if (move) {
        if (!(await this.core.stored()) || !(await this.mover.move(move))) return this.stop();
        continue;
      }
      const failed = this.nextDrop();
      if (failed !== undefined) {
        if (!(await this.drop(failed))) return this.stop();
        continue;
      }
      if (!this.next()) return;
      if (!(await this.core.stored())) return this.stop();
      const op = this.next(); // again: it may have been dropped meanwhile
      if (!op) continue;
      if (await this.removedHere(op.tempId)) {
        // A drop that couldn't be stored waits for the store's recovery or the next flush.
        if (!(await this.drop(op.tempId))) return this.stop();
        continue;
      }
      if (!op.sent) {
        // Only a live listing tells which boards exist already: they are never adopted.
        if (!this.core.live) {
          try {
            await this.listing.list();
          } catch (err) {
            const category = errorCategory(err);
            this.core.log(`create waits for a listing: ${category}`);
            this.retryWanted = category !== 'auth' && category !== 'cancelled';
            return this.stop();
          }
          continue;
        }
        // Stamped and stored before its POST (decision 8, docs/conflicts.md): a lost answer is
        // adopted later.
        const known = this.core.listed.map((b) => b.id);
        this.replace({ ...op, sent: sentStamp(op, { board: newBoard(op.tempId, op.title, op.color), stacks: [] }, this.core.now(), (id) => id, known) });
        continue;
      }
      if (!(await this.send(op))) return this.stop();
    }
  }

  /** Runs the create (executor.ts). False: the worker stops (offline, or not stored). */
  async send(op: CreateOp): Promise<boolean> {
    let id: number | undefined;
    this.sending = op.tempId;
    try {
      await runOp(this.core.options.api, op, {
        resolveId: (x) => x,
        confirmed: () => ({ board: newBoard(op.tempId, op.title, op.color), stacks: [] }),
        now: () => this.core.now(),
        created: (_temp, made) => { id = made; },
        taken: (made) => this.core.moves.some((m) => m.id === made) || [...this.core.moved.values()].includes(made),
      });
    } catch (err) {
      return this.failed(op, err);
    } finally {
      this.sending = undefined;
    }
    if (this.core.disposed || id === undefined) return false;
    this.core.creates = this.core.creates.filter((o) => o.opId !== op.opId);
    this.core.moves = [...this.core.moves, { temp: op.tempId, id, title: op.title, color: op.color }];
    this.core.mark(CREATES);
    this.core.publish();
    this.core.log('created a board');
    return true;
  }

  /** What a failed create does next (opQueue.ts `classifyFailure`). False: the worker stops. */
  async failed(op: CreateOp, err: unknown): Promise<boolean> {
    const failure = classifyFailure(op, err);
    if (failure.kind === 'wait') {
      this.core.log(`create waits: ${failure.category}`);
      if (failure.attempts !== op.attempts) this.replace({ ...op, attempts: failure.attempts });
      this.retryWanted = failure.category !== 'auth' && failure.category !== 'cancelled';
      return false;
    }
    const reason = failure.kind === 'refuse' ? failure.reason : 'It was refused.';
    this.core.log(`create refused: ${failure.kind === 'refuse' ? failure.category : failure.kind}`);
    return this.refuse(op, `Couldn't add the board "${op.title}". ${reason}`);
  }

  /**
   * A refused create waits on a readOnly conflict (Try Again, Discard; the board's texts to Copy),
   * stored before its hold. Without a center it is dropped and reported.
   */
  async refuse(op: CreateOp, message: string): Promise<boolean> {
    const center = this.core.options.conflicts;
    if (!center) {
      this.core.options.onFailure?.(message);
      return this.drop(op.tempId);
    }
    const id = conflictId(OWNER, `board:${op.tempId}`, 'readOnly');
    try {
      await center.record({
        id, owner: OWNER, kind: 'readOnly',
        object: { type: 'board', key: String(op.tempId), title: op.title, where: 'Boards' },
        options: RIGHTS_LOST, detail: { texts: await this.core.texts(op), reason: 'createRefused' },
      });
    } catch (err) {
      this.core.log(`conflict record failed: ${errorCategory(err)}`);
      return false;
    }
    this.replace({ ...op, attempts: 0, hold: { conflict: id } });
    this.core.publish();
    return true;
  }

  /** The `ConflictCenter`'s resolution of a refused create (Try Again, Discard) or of a move that can't be read (Discard). */
  async resolve(conflict: Conflict, resolution: Resolution): Promise<void> {
    const choice = resolution.kind === 'option' ? resolution.option : undefined;
    const op = this.core.creates.find((o) => o.hold?.conflict === conflict.id);
    if (!op) {
      const move = this.core.moves.find((m) => conflictId(OWNER, `board:${m.temp}`, 'readOnly') === conflict.id);
      if (!move) return;
      if (choice !== 'discard') throw new Error(`The resolution does not fit the conflict (${conflict.kind}).`);
      return this.mover.discardMove(move);
    }
    if (choice === 'retry') {
      const { hold: _, ...free } = op;
      this.replace({ ...free, attempts: 0 });
      this.core.publish();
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
  async discard(temp: number): Promise<void> {
    this.core.dropping.add(temp);
    try {
      await this.core.exclusive(async () => {
        this.core.holding++;
        try {
          await this.core.stored();
          const done = this.core.createsRow(this.core.creates.filter((o) => o.tempId !== temp), this.core.moves);
          if (this.core.host) await this.core.host.discarded(temp, done);
          else if (done.puts.length) await this.core.options.records?.batch(done.puts, done.deletes);
          this.core.creates = this.core.creates.filter((o) => o.tempId !== temp);
          this.core.failedDrops.delete(temp);
          this.core.mark(CREATES);
        } finally {
          this.core.release();
        }
      });
    } finally {
      this.core.dropping.delete(temp);
      this.core.publish();
    }
  }

  /**
   * Discards the create outside a resolution: its conflict (if refused) goes too. False when that
   * couldn't be stored: the create stays, and the status line says why until a drop succeeds.
   */
  async drop(temp: number): Promise<boolean> {
    const op = this.core.creates.find((o) => o.tempId === temp);
    try {
      await this.discard(temp);
    } catch (err) {
      this.core.log(`discarding a board failed: ${errorCategory(err)}`);
      this.core.failedDrops.add(temp);
      this.core.publish();
      return false;
    }
    if (op?.hold) await this.core.options.conflicts?.drop(op.hold.conflict).catch((err) => this.core.log(`dropping a conflict failed: ${errorCategory(err)}`));
    return true;
  }

  /** The board, not created yet, was deleted or archived here: its create and its queue go (not sent). */
  cancel(temp: number): void {
    // One that failed is tried again by the worker (`removedHere`), not on every change of the board.
    if (this.sending === temp || this.core.dropping.has(temp) || this.core.failedDrops.has(temp) ||
      !this.core.creates.some((o) => o.tempId === temp)) return;
    this.core.log('dropped a board deleted before its create ran');
    void this.drop(temp);
  }

  /** The board's queue ends in its removal (deleted or archived before its create ran). */
  async removedHere(temp: number): Promise<boolean> {
    const shown = this.core.host?.controller?.(temp);
    if (shown) return !!shown.getSnapshot().removed;
    const rows = await this.core.options.records?.scan<StoredOp>(opPrefix(temp), { onCorrupt: () => undefined }).catch(() => []) ?? [];
    return rows.some((r) => (r.value?.op.kind === 'deleteBoard' || r.value?.op.kind === 'archiveBoard') && r.value.op.refused === undefined);
  }
}
