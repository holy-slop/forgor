import { runInSession } from '../session';
import { createBoard, removeBoard, updateBoard } from './executorBoards';
import { createCard, editCard, moveCard, removeCard } from './executorCards';
import {
  createLabel, createStack, deleteLabel, deleteStack, moveStack, renameStack, updateLabel,
} from './executorColumns';
import { comment, type CommentOp } from './executorComments';
import { Run, type ExecContext } from './executorRun';
import type { DeckOp, SentStamp } from './ops';
import type { BoardState, Commit } from './transforms';
import type { DeckApi } from './types';

/**
 * Sends one `DeckOp` and resolves with how its answer folds into the confirmed state. The caller
 * (the board controller's single FIFO worker) runs ops one at a time.
 *
 * Every op reads what it changes first and merges with it (docs/architecture.md, "Architecture and
 * data flow"): the op's `base` is what the user saw, the fresh read is the cloud. Where both
 * changed and no rule decides, the op throws `OpConflict`, as a rule before writing anything (a tag
 * deleted in the cloud shows only in its assign's answer); the controller holds it. So an op that
 * stopped part-way (offline, signed out, held) runs again from the start without asking: what it
 * wrote already is the cloud's value now and equals its own. That is also how a sign-in resumes it:
 * the whole op runs in the write session and runs again from its reads, so a write is always built
 * on a fresh read. A missing item (Deck answers 403 or 404) is told apart from a forbidden one by
 * reading its container again; a gone item goes through the existence cases.
 *
 * A create that was sent before (`sent`, decision 8 in docs/conflicts.md) lists its container first
 * and adopts a new item with its title (and colour, for a board) instead of posting a second one.
 */

export type { ExecContext } from './executorRun';
export { SkipOp } from './executorRun';
export { INTERRUPTED_POST, UncertainPost } from './executorComments';
export type { Commit };

/** A create's (or comment's) first attempt: now, and the ids its container has in `state` (decision 8, docs/conflicts.md). */
export function sentStamp(op: DeckOp, state: BoardState, now: Date, resolve: (id: number) => number, boards: number[] = []): SentStamp | undefined {
  const at = now.toISOString();
  switch (op.kind) {
    case 'createCard': {
      const stack = state.stacks.find((s) => s.id === resolve(op.stackId));
      return { at, known: stack?.cards.map((c) => c.id) ?? [] };
    }
    case 'createStack':
      return { at, known: state.stacks.map((s) => s.id) };
    case 'createBoard':
      return { at, known: boards };
    case 'addComment':
      return { at, known: [] };
    default:
      return undefined;
  }
}

export async function runOp(api: DeckApi, op: DeckOp, ctx: ExecContext): Promise<Commit> {
  if ('tempId' in op && ctx.resolveId(op.tempId) > 0) {
    // It was created before (its id was stored, then the app stopped before the op was done):
    // adopt that item instead of creating a second one, and read the board to show it.
    ctx.refreshLater?.();
    return (s) => s;
  }
  if (op.kind === 'addComment' || op.kind === 'editComment' || op.kind === 'deleteComment') return comment(api, op, ctx);
  // After a sign-in the whole op runs again, from its reads (see above).
  return runInSession(api.session, () => send(new Run(api, ctx), op));
}

function send(run: Run, op: Exclude<DeckOp, CommentOp>): Promise<Commit> {
  switch (op.kind) {
    case 'createCard':
      return createCard(run, op);
    case 'editCard':
      return editCard(run, op);
    case 'moveCard':
      return moveCard(run, op);
    case 'archiveCard':
    case 'deleteCard':
      return removeCard(run, op);
    case 'createStack':
      return createStack(run, op);
    case 'renameStack':
      return renameStack(run, op);
    case 'moveStack':
      return moveStack(run, op);
    case 'deleteStack':
      return deleteStack(run, op);
    case 'createLabel':
      return createLabel(run, op);
    case 'updateLabel':
      return updateLabel(run, op);
    case 'deleteLabel':
      return deleteLabel(run, op);
    case 'updateBoard':
      return updateBoard(run, op);
    case 'archiveBoard':
    case 'deleteBoard':
      return removeBoard(run, op);
    case 'createBoard':
      return createBoard(run, op);
  }
}
