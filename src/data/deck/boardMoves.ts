import { errorCategory } from '../errorText';
import { conflictId } from '../sync/conflicts';
import type { DeckBoardController } from './boardController';
import { BoardRecordsUnreadable, type RecordBatch } from './boardRecords';
import { BOARDS, CREATES, newBoard, OWNER, type BoardListCore, type Move } from './boardListCore';

/** Boards created here moving to their server ids, and moves whose records can't be read (boardList.ts). */
export class BoardMoves {
  constructor(private readonly core: BoardListCore) {}

  /**
   * The create ran: the board's records and controller move to its id, then its routes lead there.
   * The move is forgotten in the same batch (the host stores `done` with the board's records).
   */
  move(move: Move): Promise<boolean> {
    return this.core.exclusive(() => this.moveNow(move));
  }

  async moveNow(move: Move): Promise<boolean> {
    const board = this.core.listed.find((b) => b.id === move.id) ?? newBoard(move.id, move.title, move.color);
    this.core.holding++;
    try {
      if (!(await this.core.stored())) return false;
      await this.core.host?.created(move.temp, move.id, board, this.core.createsRow(this.core.creates, this.core.moves.filter((m) => m !== move)));
    } catch (err) {
      this.core.handing.delete(move.temp);
      this.core.log(`moving a created board failed: ${errorCategory(err)}`);
      if (!(err instanceof BoardRecordsUnreadable)) return false;
      // It stays as it is; the others go on.
      await this.stick(move);
      return true;
    } finally {
      this.core.release();
    }
    if (this.core.disposed) return false;
    // It had waited on unreadable records before (a restart read them): that conflict goes.
    this.core.stuck.delete(move.temp);
    const waited = conflictId(OWNER, `board:${move.temp}`, 'readOnly');
    if (this.core.options.conflicts?.has(waited)) {
      await this.core.options.conflicts.drop(waited).catch((err) => this.core.log(`dropping a conflict failed: ${errorCategory(err)}`));
    }
    this.core.moves = this.core.moves.filter((m) => m !== move);
    this.core.moved.set(move.temp, move.id);
    this.core.handing.delete(move.temp);
    if (!this.core.listed.some((b) => b.id === move.id)) this.core.listed = [...this.core.listed, board];
    this.core.mark(BOARDS);
    this.core.mark(CREATES);
    this.core.publish();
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
    this.core.follow(temp, id);
    controllers.delete(temp);
    controllers.set(id, controller);
    try {
      await controller.boardCreated(id, done);
    } catch (err) {
      this.core.handing.delete(temp);
      controllers.delete(id);
      controllers.set(temp, controller);
      throw err;
    }
  }

  /**
   * A move whose board records can't be read: counted, shown on the status line, and waiting on a
   * readOnly conflict (Discard; the board's readable texts to Copy).
   */
  async stick(move: Move): Promise<void> {
    this.core.stuck.add(move.temp);
    this.core.publish();
    const center = this.core.options.conflicts;
    if (!center) return;
    const id = conflictId(OWNER, `board:${move.temp}`, 'readOnly');
    try {
      await center.record({
        id, owner: OWNER, kind: 'readOnly',
        object: { type: 'board', key: String(move.temp), title: move.title, where: 'Boards' },
        options: [{ id: 'discard', label: 'Discard' }],
        detail: { texts: await this.core.texts({ tempId: move.temp, title: move.title }), reason: 'unreadable' },
      });
    } catch (err) {
      this.core.log(`conflict record failed: ${errorCategory(err)}`);
    }
  }

  /**
   * Discard on a move whose records can't be read: the board's records here go (the unreadable ones
   * too) with the move, in one batch; the board itself exists on the server and shows from there.
   */
  discardMove(move: Move): Promise<void> {
    return this.core.exclusive(async () => {
      this.core.holding++;
      try {
        await this.core.stored();
        const done = this.core.createsRow(this.core.creates, this.core.moves.filter((m) => m !== move));
        if (this.core.host) await this.core.host.discarded(move.temp, done);
        else if (done.puts.length) await this.core.options.records?.batch(done.puts, done.deletes);
        this.core.moves = this.core.moves.filter((m) => m !== move);
        this.core.stuck.delete(move.temp);
        this.core.moved.set(move.temp, move.id);
        if (!this.core.listed.some((b) => b.id === move.id)) this.core.listed = [...this.core.listed, newBoard(move.id, move.title, move.color)];
        this.core.mark(BOARDS);
        this.core.mark(CREATES);
      } finally {
        this.core.release();
        this.core.publish();
      }
    });
  }
}
