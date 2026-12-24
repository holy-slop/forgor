import { resolveOp, type DeckOp } from './ops';
import { applyOp, type BoardState } from './transforms';

/** Tag changes committed on any board so far (each board logs its own: `TagLog`). */
let tagCommits = 0;

/**
 * A mark of the tag changes committed so far, on every board. Take it before listing the boards: a
 * board then shows its tags over that listing with the changes it committed since
 * (`DeckBoardController.boardOver`).
 */
export function commitMark(): number {
  return tagCommits;
}

/** The tag changes a board keeps for `boardOver` (a listing older than that many is rare). */
const TAG_LOG = 50;

/** One board's last committed tag changes, each with its `commitMark`. */
export class TagLog {
  private readonly entries: { mark: number; op: DeckOp }[] = [];

  /** The op was committed: kept when it changed a tag. */
  committed(op: DeckOp) {
    if (op.kind === 'createLabel' || op.kind === 'updateLabel' || op.kind === 'deleteLabel') {
      this.entries.push({ mark: ++tagCommits, op });
      if (this.entries.length > TAG_LOG) this.entries.shift();
    }
  }

  /**
   * `state` with the tag changes committed since `since` on top. They are idempotent, so one the
   * state already has changes nothing.
   */
  since(state: BoardState, since: number, resolveId: (id: number) => number): BoardState {
    for (const { mark, op } of this.entries) {
      if (mark > since) state = applyOp(state, resolveOp(op, resolveId));
    }
    return state;
  }
}
