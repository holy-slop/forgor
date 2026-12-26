import type { BoardContents, BoardsBackend, RemoteBoard } from '../backends/types';
import { outcomeOf } from '../backends/outcome';
import { errorCategory } from '../errorText';
import type { Row } from '../store/types';
import { holdContent, reviewContent, type BoardRun, type ContentHold } from './boardHolds';
import { reviewReadOnly } from './boardConflicts';
import { afterRead, beforeRead, moveWaits, pushMoves, reviewMoves } from './cardMoves';
import { askGoneReadOnly, landedMoving, pushCards, reconcileCards, reviewCards } from './cards';
import { pushColumnDeletes, pushColumns, reconcileColumns } from './columns';
import { reviewComments, syncComments } from './comments';
import { cardDirty, cardWorkPending, columnDirty, commentWorkPending, contentsOf, dropHeld, hasComments, labelDirty } from './contentRows';
import { pushLabelDeletes, pushLabels, reconcileLabels } from './labels';
import { failedRead, readWent } from './relocate';
import { endsPass, StorageFailure, type BoardSync, type EngineContext, type Pass } from './types';

/**
 * The cards step of a pass, after the boards step: every listed board of this backend (confirmed,
 * not deleted, not gone, not archived here unless its card edits go first) whose listing token differs from the one its contents
 * were read at, or that has rows to send, is read; its columns, tags and cards are reconciled with
 * the read (`columns.ts`, `labels.ts`, `cards.ts`, `cardMoves.ts`), the conflicts found recorded
 * (`boardHolds.ts`), then its changes pushed: column and tag creates, renames and order, then the
 * card moves and the cards' other changes, then column and tag deletes. Then its comments are read
 * and sent (`comments.ts`; watched cards' comments are read also when the board isn't). A failed
 * read changes nothing (read again next pass); offline and sign-in failures end the pass.
 */
export async function syncCards(ctx: EngineContext, backend: BoardsBackend, pass: Pass): Promise<void> {
  if (!pass.boards) return; // no listing this pass: nothing is known about the boards
  try {
    for (const [boardId, listed] of pass.boards) {
      if (!contentSynced(ctx, backend, boardId, pass)) continue;
      try {
        let run: BoardRun | undefined;
        let pushed = false;
        // A board moving to the device is read every pass and never pushed: its changes stay here.
        // Until its first pull (and after Delete Anyway) every card's comments are listed too
        // (`relocate.ts`: the move waits for a pass that read it all).
        const moving = relocatingOf(ctx, boardId);
        if (moving || dueRead(ctx, backend, boardId, listed)) {
          run = await readBoard(ctx, backend, boardId, listed);
          if (run && !moving) pushed = await pushContents(ctx, backend, run);
        }
        const all = !!moving && (!moving.pulled || !!moving.force);
        const complete = await syncComments(ctx, backend, boardId, listed.ref, run, pass, pushed, all);
        if (moving && run && complete) {
          pass.pulled?.add(boardId);
          readWent(ctx, 'boards', boardId);
        } else if (moving && run) failedRead(ctx, 'boards', boardId); // its comments: the fifth failure in a row refuses the move
      } catch (error) {
        if (!(error instanceof StorageFailure)) throw error;
        ctx.log('sync: board changes not stored');
        ctx.stall();
      }
    }
  } finally {
    for (const [boardId] of pass.boards) {
      if (!contentSynced(ctx, backend, boardId, pass)) continue;
      await reviewContent(ctx, boardId);
      await reviewCards(ctx, boardId);
      await reviewMoves(ctx, boardId);
      await reviewComments(ctx, boardId);
    }
    await reviewReadOnly(ctx, pass);
  }
}

const relocatingOf = (ctx: EngineContext, boardId: string) => ctx.store.getState().tables.boards.get(boardId)?.sync?.relocating;

/**
 * The board's contents sync with this backend: confirmed, not deleted, not gone, and not archived
 * here (unless cards or comments wait to be sent first: its archive waits for them, `cardWorkPending`,
 * `commentWorkPending`).
 */
function contentSynced(ctx: EngineContext, backend: BoardsBackend, boardId: string, pass: Pass): boolean {
  const tables = ctx.store.getState().tables;
  const row = tables.boards.get(boardId);
  const sync = row?.sync as BoardSync | undefined;
  if (!row || sync?.backend !== ctx.backendId || !sync.remote || sync.deleted || pass.gone.has(boardId)) return false;
  return !row.data.archived || cardWorkPending(tables, boardId, ctx.backendId) || (hasComments(backend) && commentWorkPending(tables, boardId, ctx.backendId));
}

/**
 * A board is read when its listing token differs from the one its contents were last read at (or
 * either is missing: never read, or a server without tokens), or when it has column, tag or card
 * rows to send (not held or refused: those wait for the user; nor a card whose only change is a
 * move that waits, `moveWaits`), or comments to send on a backend that stores them (`commentWorkPending`).
 */
function dueRead(ctx: EngineContext, backend: BoardsBackend, boardId: string, listed: RemoteBoard): boolean {
  const tables = ctx.store.getState().tables;
  const read = (tables.boards.get(boardId)?.sync as BoardSync | undefined)?.remote?.contentToken;
  if (listed.token === undefined || read === undefined || read !== listed.token) return true;
  const contents = contentsOf(tables, boardId);
  const waiting = (row: Row<unknown>) => !!row.sync?.held || !!row.sync?.refused || (!!row.sync && row.sync.backend !== ctx.backendId);
  const waits = moveWaits(ctx, tables, boardId);
  return contents.columns.some(([, row]) => !waiting(row) && columnDirty(row))
    || contents.labels.some(([, row]) => !waiting(row) && labelDirty(row))
    || contents.cards.some(([id, row]) => !waiting(row) && cardDirty(row) && !waits(id, row))
    || (hasComments(backend) && commentWorkPending(tables, boardId, ctx.backendId));
}

/**
 * Reads the board's contents and reconciles its columns, tags and cards with them in one
 * transaction (the token it was listed at becomes its `contentToken` there, unless a card was left
 * for a column delete's check: then the board is read again next pass), then records the holds
 * that found, each against the row as it is once its conflict is stored. Undefined: nothing to
 * push (the read failed, or the board is gone: the next listing settles it, #47).
 */
async function readBoard(ctx: EngineContext, backend: BoardsBackend, boardId: string, listed: RemoteBoard): Promise<BoardRun | undefined> {
  let contents: BoardContents | 'gone';
  try {
    contents = await backend.readContents(listed.ref);
  } catch (error) {
    const outcome = outcomeOf(error);
    ctx.log(`sync: board read failed: ${errorCategory(error)}`);
    if (endsPass(outcome)) throw error;
    if (outcome !== 'gone') ctx.stall();
    return undefined;
  }
  if (contents === 'gone') return undefined;
  const run: BoardRun = { boardId, ref: listed.ref, contents, waiting: new Set(), landed: new Set() };
  const holds: ContentHold[] = [];
  const held = new Set<string>();
  ctx.write((tx) => {
    const places = beforeRead(ctx, tx, run);
    holds.push(...reconcileColumns(ctx, tx, run, held), ...reconcileLabels(ctx, tx, run, held));
    const { deferred } = reconcileCards(ctx, tx, run, held);
    afterRead(ctx, tx, run, held, places);
    const sync = tx.raw('boards', boardId)?.sync as BoardSync | undefined;
    if (!deferred && sync?.remote && listed.token !== undefined && sync.remote.contentToken !== listed.token) {
      tx.setSync('boards', boardId, { ...sync, remote: { ...sync.remote, contentToken: listed.token } } as BoardSync);
    }
  });
  await dropHeld(ctx, held);
  for (const hold of holds) await holdContent(ctx, run, hold);
  return run;
}

/**
 * The board's changes its rights allow (#48 discarded the others): column and tag creates, renames
 * and order (manage rights), the card moves, then the cards' other changes (edit rights), then the
 * column and tag deletes (and the moves of creates that landed between others, `landedMoving`). Without edit rights nothing is sent, but a card gone from the cloud that
 * an unsaved draft kept asks (`askGoneReadOnly`). A failure stops the board's push until the next
 * pass. True: the cards went through (comments may follow).
 */
async function pushContents(ctx: EngineContext, backend: BoardsBackend, run: BoardRun): Promise<boolean> {
  const board = ctx.store.getState().tables.boards.get(run.boardId);
  if (!board) return false;
  if (!board.data.canEdit) {
    await askGoneReadOnly(ctx, backend, run);
    return false;
  }
  const manage = board.data.canManage;
  if (manage && (!(await pushColumns(ctx, backend, run)) || !(await pushLabels(ctx, backend, run)))) return false;
  if (!(await pushMoves(ctx, backend, run)) || !(await pushCards(ctx, backend, run))) return false;
  // A create placed between others was posted at the end: its move goes in this pass too (#38).
  if (landedMoving(ctx, run) && !(await pushMoves(ctx, backend, run))) return false;
  if (manage && (await pushColumnDeletes(ctx, backend, run))) await pushLabelDeletes(ctx, backend, run);
  return true;
}
