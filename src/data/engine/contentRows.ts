import { sameColor, type Card, type Column, type Comment, type Label } from '../../model';
import type { BoardsBackend, Outcome } from '../backends/types';
import { errorCategory } from '../errorText';
import type { Row, SyncMeta, Tables, Tx } from '../store/types';
import { FALLBACK_MESSAGE } from './containers';
import {
  countAttempt, endsPass, passError, refuse, without,
  type BoardSync, type CardSync, type ColumnSync, type CommentSync, type EngineContext, type LabelSync,
} from './types';

/**
 * What the boards step and the cards step share about board content rows (columns, tags, cards,
 * comments) and their writes: a board's contents, which of them have something to send, the
 * tables, decision 8's adoption, which rows a push may send, and how a failed write counts
 * (decision 10).
 */

/**
 * A board's columns, tags, cards and the cards' comments (tombstones included), with the comments
 * of a card that left before it was created (marked with the board, #50).
 */
export interface Contents {
  columns: [string, Row<Column>][];
  labels: [string, Row<Label>][];
  cards: [string, Row<Card>][];
  comments: [string, Row<Comment>][];
}

export function contentsOf(tables: Tables, boardId: string): Contents {
  const cards = [...tables.cards].filter(([, row]) => row.data.boardId === boardId);
  const cardIds = new Set(cards.map(([id]) => id));
  return {
    columns: [...tables.columns].filter(([, row]) => row.data.boardId === boardId),
    labels: [...tables.labels].filter(([, row]) => row.data.boardId === boardId),
    cards,
    comments: [...tables.comments].filter(([, row]) => cardIds.has(row.data.cardId) || (row.sync as CommentSync | undefined)?.board === boardId),
  };
}

/**
 * The comments of a card leaving the device go with it (the conflicts they were held on join
 * `held`), except, for a card that never got a server copy (its create was discarded), unsent ones
 * with text: those stay for #50 (`comments.ts`), marked with the board so its sweeps reach them.
 * Call it before the card goes.
 */
export function leaveComments(tx: Tx, cardId: string, held: Set<string>): void {
  const card = tx.raw('cards', cardId);
  const backend = card && !(card.sync as CardSync | undefined)?.remote && !card.sync?.deleted
    ? (card.sync?.backend ?? tx.raw('boards', card.data.boardId)?.sync?.backend) : undefined;
  for (const [id, comment] of tx.state().tables.comments) {
    if (comment.data.cardId !== cardId) continue;
    const sync = comment.sync as CommentSync | undefined;
    if (backend && !sync?.deleted && !sync?.remote && comment.data.message.trim()) {
      tx.setSync('comments', id, { ...(sync ?? { backend }), board: card!.data.boardId } as CommentSync);
      continue;
    }
    if (sync?.held) held.add(sync.held);
    tx.purge('comments', id);
  }
}

/** The card's drafts: only its comment composer keeps one. */
export const draftKeys = (cardId: string) => [`comment:${cardId}`];

/** A row without a confirmed server copy, a tombstone, or one whose synced fields differ from its base. */
function unsent(sync: (SyncMeta & { remote?: unknown; base?: unknown }) | undefined, changed: () => boolean): boolean {
  return !sync?.remote || !sync.base || !!sync.deleted || changed();
}

export const columnDirty = (row: Row<Column>) => unsent(row.sync as ColumnSync | undefined, () => {
  const base = (row.sync as ColumnSync).base!;
  return row.data.title !== base.title || row.data.order !== base.order;
});
export const labelDirty = (row: Row<Label>) => unsent(row.sync as LabelSync | undefined, () => {
  const base = (row.sync as LabelSync).base!;
  return row.data.title !== base.title || !sameColor(row.data.color, base.color);
});
export const sameSet = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x) => b.includes(x)) && b.every((x) => a.includes(x));
/** Title, description, due, done or tags differ from the base (of a card that has one). */
export function editedFields(row: Row<Card>): boolean {
  const base = (row.sync as CardSync).base!;
  const card = row.data;
  return card.title !== base.title || card.description !== base.description || card.due !== base.due || card.done !== base.done
    || !sameSet(card.labelIds, base.labelIds);
}
/** A synced field other than the card's place differs from its base: title, description, due, done, tags or archived (no base: all of it). */
export function fieldsDirty(row: Row<Card>): boolean {
  const base = (row.sync as CardSync | undefined)?.base;
  if (!base) return true;
  return editedFields(row) || row.data.archived !== base.archived;
}
export const cardDirty = (row: Row<Card>) => unsent(row.sync as CardSync | undefined, () => {
  const base = (row.sync as CardSync).base!;
  return fieldsDirty(row) || row.data.columnId !== base.columnId || row.data.order !== base.order;
});
/**
 * A card deleted here waits for the delete of its column or of its server copy's column (deleted
 * here too): that delete goes first, since it may ask (#44) and Keep Column brings the card back.
 * Once that column is gone the card's own delete goes, where the cloud has it.
 */
export function columnDeleteFirst(tables: Tables, card: Row<Card>): boolean {
  const base = (card.sync as CardSync | undefined)?.base;
  return !!tables.columns.get(card.data.columnId)?.sync?.deleted || (!!base && !!tables.columns.get(base.columnId)?.sync?.deleted);
}

/**
 * The board has a card row with something to send to this backend: its archive goes after them,
 * so nothing is left behind it. Every dirty card row counts except those that can't
 * go before the user acts: held or refused (those hold the archive anyway), a delete of a
 * card the cloud never had or that waits for a column delete (`columnDeleteFirst`), and a create or move
 * without a title or into a column that won't get a server copy (deleted here, held, refused, or
 * new without a title).
 */
export function cardWorkPending(tables: Tables, boardId: string, backendId: string): boolean {
  const columnGoes = (columnId: string) => {
    const column = tables.columns.get(columnId);
    const sync = column?.sync as ColumnSync | undefined;
    if (!column || sync?.deleted || sync?.held || sync?.refused) return false;
    return !!sync?.remote || !!column.data.title.trim();
  };
  return contentsOf(tables, boardId).cards.some(([, card]) => {
    const sync = card.sync as CardSync | undefined;
    if ((sync && sync.backend !== backendId) || sync?.held || sync?.refused || !cardDirty(card)) return false;
    if (sync?.deleted) return !!sync.remote && !columnDeleteFirst(tables, card);
    if (sync?.remote && sync.base && fieldsDirty(card)) return true;
    return !!card.data.title.trim() && columnGoes(card.data.columnId);
  });
}

export const commentDirty = (row: Row<Comment>) => unsent(row.sync as CommentSync | undefined, () => row.data.message !== (row.sync as CommentSync).base!.message);

/**
 * A comment row with something to send to this backend now: a delete of one the server has, an
 * edit, or a new comment with text. A refusal, a hold or a stamp (a POST that may have landed)
 * waits for the user. Someone else's comment never goes out: a stray edit or delete of one (stored
 * before the store refused them) takes the server's text back when its card is listed.
 */
export function commentToSend(row: Row<Comment>, backendId: string): boolean {
  const sync = row.sync as CommentSync | undefined;
  if (row.data.mine === false) return false;
  if ((sync && sync.backend !== backendId) || sync?.refused || sync?.held || sync?.sent || !commentDirty(row)) return false;
  return !!sync?.remote || (!sync?.deleted && !!row.data.message.trim());
}

/**
 * The board has a comment to send whose card the server has (a read checks it is still there; the
 * comments of a card not created yet wait for it, as its create holds the archive itself). Its
 * archive goes after them, as after card work.
 */
export function commentWorkPending(tables: Tables, boardId: string, backendId: string): boolean {
  return contentsOf(tables, boardId).comments.some(([, row]) => {
    const card = tables.cards.get(row.data.cardId);
    return !!card && !card.sync?.deleted && !!(card.sync as CardSync | undefined)?.remote && commentToSend(row, backendId);
  });
}

/** Tombstones of the cards back, and of their comments (a column or board removal took them along). */
export function restoreCards(tx: Tx, cards: readonly [string, Row<Card>][], comments: readonly [string, Row<Comment>][]): void {
  const ids = new Set(cards.map(([id]) => id));
  for (const [id, card] of cards) if (card.sync?.deleted) tx.setSync('cards', id, without(card.sync, 'deleted'));
  for (const [id, comment] of comments) {
    if (ids.has(comment.data.cardId) && comment.sync?.deleted) tx.setSync('comments', id, without(comment.sync, 'deleted'));
  }
}

/** Conflicts of rows that were rolled back or removed: dropped. Never throws. */
export async function dropHeld(ctx: EngineContext, held: Set<string>): Promise<void> {
  for (const id of held) {
    try {
      await ctx.center.drop(id);
    } catch (error) {
      ctx.log(`sync: board conflict not dropped: ${errorCategory(error)}`);
    }
  }
}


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

/**
 * Keep on This iPhone (the engine's and sign-out's, `account/leave.ts`): the content row goes
 * instead of staying as a device row. A tombstone goes (its delete is done), and so does a comment
 * whose card went (cards are settled before comments: it has nowhere to show).
 */
export const leavesOnKeep = (tx: Tx, table: ContentTable, row: Row<unknown>): boolean =>
  !!row.sync?.deleted || (table === 'comments' && !tx.raw('cards', (row.data as Comment).cardId));

/** The comment calls of a boards backend. */
export type CommentApi = Required<Pick<BoardsBackend, 'listComments' | 'createComment' | 'updateComment' | 'removeComment'>>;

/** The backend stores comments: it says so and has every comment call (else comments stay on the device). */
export function hasComments(backend: BoardsBackend): backend is BoardsBackend & CommentApi {
  return backend.supports.comments && !!backend.listComments && !!backend.createComment && !!backend.updateComment && !!backend.removeComment;
}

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
