import type { BoardContents, BoardsBackend, RemoteBoard } from '../backends/types';
import { outcomeOf } from '../backends/outcome';
import { errorCategory } from '../errorText';
import type { Row } from '../store/types';
import { holdContent, reviewContent, type BoardRun, type ContentHold } from './boardHolds';
import { cardDirty, columnDirty, contentsOf, dropHeld, labelDirty, reviewReadOnly } from './boards';
import { pushCards, reconcileCards, reviewCards } from './cards';
import { pushColumnDeletes, pushColumns, reconcileColumns } from './columns';
import { pushLabelDeletes, pushLabels, reconcileLabels } from './labels';
import { endsPass, StorageFailure, type BoardSync, type EngineContext, type Pass } from './types';

/**
 * The cards step of a pass, after the boards step: every listed board of this backend (confirmed,
 * not being archived or deleted, not gone) whose listing token differs from the one its contents
 * were read at, or that has rows to send, is read; its columns, tags and cards are reconciled with
 * the read (`columns.ts`, `labels.ts`, `cards.ts`), the conflicts found recorded (`boardHolds.ts`),
 * then its changes pushed: column and tag creates, renames and order, then the cards, then column
 * and tag deletes. A failed read changes nothing (read again next pass); offline and sign-in
 * failures end the pass.
 */
export async function syncCards(ctx: EngineContext, backend: BoardsBackend, pass: Pass): Promise<void> {
  if (!pass.boards) return; // no listing this pass: nothing is known about the boards
  try {
    for (const [boardId, listed] of pass.boards) {
      if (!contentSynced(ctx, boardId, pass) || !dueRead(ctx, boardId, listed)) continue;
      const run = await readBoard(ctx, backend, boardId, listed);
      if (!run) continue;
      try {
        await pushContents(ctx, backend, run);
      } catch (error) {
        if (!(error instanceof StorageFailure)) throw error;
        ctx.log('sync: board changes not stored');
        ctx.stall();
      }
    }
  } finally {
    for (const [boardId] of pass.boards) {
      if (!contentSynced(ctx, boardId, pass)) continue;
      await reviewContent(ctx, boardId);
      await reviewCards(ctx, boardId);
    }
    await reviewReadOnly(ctx, pass);
  }
}

/** The board's contents sync with this backend: confirmed, not being archived or deleted, not gone. */
function contentSynced(ctx: EngineContext, boardId: string, pass: Pass): boolean {
  const row = ctx.store.getState().tables.boards.get(boardId);
  const sync = row?.sync as BoardSync | undefined;
  return !!row && sync?.backend === ctx.backendId && !!sync.remote && !sync.deleted && !row.data.archived && !pass.gone.has(boardId);
}

/**
 * A board is read when its listing token differs from the one its contents were last read at (or
 * either is missing: never read, or a server without tokens), or when it has column, tag or card
 * rows to send (not held or refused: those wait for the user).
 */
function dueRead(ctx: EngineContext, boardId: string, listed: RemoteBoard): boolean {
  const tables = ctx.store.getState().tables;
  const read = (tables.boards.get(boardId)?.sync as BoardSync | undefined)?.remote?.contentToken;
  if (listed.token === undefined || read === undefined || read !== listed.token) return true;
  const contents = contentsOf(tables, boardId);
  const waiting = (row: Row<unknown>) => !!row.sync?.held || !!row.sync?.refused || (!!row.sync && row.sync.backend !== ctx.backendId);
  return contents.columns.some(([, row]) => !waiting(row) && columnDirty(row))
    || contents.labels.some(([, row]) => !waiting(row) && labelDirty(row))
    || contents.cards.some(([, row]) => !waiting(row) && cardDirty(row));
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
  const run: BoardRun = { boardId, ref: listed.ref, contents, waiting: new Set() };
  const holds: ContentHold[] = [];
  const held = new Set<string>();
  ctx.write((tx) => {
    holds.push(...reconcileColumns(ctx, tx, run, held), ...reconcileLabels(ctx, tx, run, held));
    const { deferred } = reconcileCards(ctx, tx, run, held);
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
 * and order (manage rights), the cards (edit rights), then the column and tag deletes. A failure
 * stops the board's push until the next pass.
 */
async function pushContents(ctx: EngineContext, backend: BoardsBackend, run: BoardRun): Promise<void> {
  const board = ctx.store.getState().tables.boards.get(run.boardId);
  if (!board?.data.canEdit) return;
  const manage = board.data.canManage;
  if (manage && (!(await pushColumns(ctx, backend, run)) || !(await pushLabels(ctx, backend, run)))) return;
  if (!(await pushCards(ctx, backend, run)) || !manage) return;
  if (!(await pushColumnDeletes(ctx, backend, run))) return;
  await pushLabelDeletes(ctx, backend, run);
}
