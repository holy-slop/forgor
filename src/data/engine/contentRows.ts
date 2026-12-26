import type { BoardsBackend, Outcome } from '../backends/types';
import type { Row, SyncMeta, Tx } from '../store/types';
import type { Contents } from './boards';
import { countAttempt, endsPass, passError, refuse, without, type BoardSync, type EngineContext } from './types';

/**
 * What the boards step and the cards step share about board content rows (columns, tags, cards,
 * comments) and their writes: the tables, decision 8's adoption, which rows a push may send, and
 * how a failed write counts (decision 10).
 */

/** The board is read again next pass (its `contentToken` goes), whatever its token says. */
export function readBoardAgain(tx: Tx, boardId: string): void {
  const sync = tx.raw('boards', boardId)?.sync as BoardSync | undefined;
  if (sync?.remote?.contentToken !== undefined) tx.setSync('boards', boardId, { ...sync, remote: without(sync.remote, 'contentToken') } as BoardSync);
}

/** The tables of a board's contents. */
export type ContentTable = 'columns' | 'labels' | 'cards' | 'comments';

/** A board's content rows per table, in this order: columns, tags, cards, comments. */
export function contentTables(contents: Contents): [ContentTable, [string, Row<unknown>][]][] {
  return [['columns', contents.columns], ['labels', contents.labels], ['cards', contents.cards], ['comments', contents.comments]];
}

/** The comment calls of a boards backend. */
export type CommentApi = Required<Pick<BoardsBackend, 'listComments' | 'createComment' | 'updateComment' | 'removeComment'>>;

/** The backend stores comments: it says so and has every comment call (else comments stay on the device). */
export function hasComments(backend: BoardsBackend): backend is BoardsBackend & CommentApi {
  return backend.supports.comments && !!backend.listComments && !!backend.createComment && !!backend.updateComment && !!backend.removeComment;
}

/** What a refusal says when the server gave no safe message. */
export const FALLBACK_MESSAGE = 'Something went wrong.';

/** Decision 8: a lost create is adopted from items made no earlier than its stamp less this (device vs server clock). */
export const ADOPT_WINDOW_S = 900;

/**
 * Decision 8: the first item not known when the create was stamped (`sent.known`), not another
 * row's (`taken`, by server id), that `matches` the row, and made no earlier than the stamp less
 * 15 minutes (`lastModified` in server seconds; none: any time). `view` gives an item's server id
 * and lastModified.
 */
export function adoptable<T>(
  items: readonly T[], sent: NonNullable<SyncMeta['sent']>, taken: ReadonlyMap<number, string>,
  view: (item: T) => { id: number; lastModified?: number }, matches: (item: T) => boolean,
): T | undefined {
  const known = new Set(sent.known);
  const since = Date.parse(sent.at) / 1000 - ADOPT_WINDOW_S;
  return items.find((item) => {
    const { id, lastModified } = view(item);
    return !known.has(String(id)) && !taken.has(id) && matches(item) && (lastModified === undefined || lastModified >= since);
  });
}

/** A content row a push may send now: not refused, held, or waiting this pass (`waiting`: its hold couldn't be stored). */
export function sendable(waiting: ReadonlySet<string>, id: string, row: Row<unknown>): boolean {
  return !row.sync?.refused && !row.sync?.held && !waiting.has(id);
}

const NOUNS: Record<ContentTable, string> = { columns: 'column', labels: 'tag', cards: 'card', comments: 'comment' };

/**
 * A failed content write (decision 10). Offline and sign-in end the pass; `gone` is left to the
 * next read (the item or its board was deleted meanwhile; a create stops the board's push). A
 * refusal, or the fifth transient failure, marks the row `refused` (the board's `readOnly`
 * conflict follows); otherwise the attempt counts and the board's push stops (false) until the
 * backoff's next pass.
 */
export function failed(
  ctx: EngineContext, table: ContentTable, id: string, result: { outcome: Outcome; message?: string }, op: string,
): boolean {
  const { outcome } = result;
  ctx.log(`sync: ${NOUNS[table]} ${op} failed: ${outcome}`);
  if (endsPass(outcome)) throw passError(outcome);
  if (outcome === 'gone') return op !== 'create';
  const message = result.message ?? FALLBACK_MESSAGE;
  let refused = false;
  ctx.write((tx) => {
    const row = tx.raw(table, id);
    if (!row) return;
    const sync: SyncMeta = row.sync ?? { backend: ctx.backendId };
    const next = outcome === 'refused' ? refuse(sync, message) : countAttempt(sync, message);
    refused = next.refused !== undefined;
    tx.setSync(table, id, next);
  });
  if (refused) return true;
  ctx.stall();
  return false;
}
