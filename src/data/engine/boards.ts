import { sameColor, type Board, type Card, type Column, type Comment, type FieldConflict, type Label } from '../../model';
import { failure, outcomeOf } from '../backends/outcome';
import type { BoardContents, BoardsBackend, Outcome, RemoteBoard } from '../backends/types';
import { mergeNamed } from '../deck/merge';
import { nextOrder } from '../deck/order';
import { setDraft } from '../store/boards';
import { placeOn } from '../store/location';
import { keptBoard, relinkBoard, relinked, unlinkBoard } from '../account/formerRemote';
import { adoptable, contentTables, FALLBACK_MESSAGE, hasComments, readBoardAgain, type ContentTable } from './contentRows';
import { errorCategory } from '../errorText';
import type { DataOf, Row, SyncMeta, Tables, Tx } from '../store/types';
import { conflictId, type Conflict, type ConflictOption, type ConflictReason, type Resolution } from '../sync/conflicts';
import {
  countAttempt, endsPass, passError, refuse, without,
  type BoardSync, type CardSync, type ColumnSync, type CommentSync, type EngineContext, type LabelSync, type Pass,
} from './types';

/** The owner of every board-level conflict (docs/conflicts.md #47, #48). */
export const BOARDS = { kind: 'boards' } as const;

const WHERE = 'Boards';
const DEVICE: ConflictOption = { id: 'device', label: 'Keep on This iPhone' };
const DISCARD: ConflictOption = { id: 'discard', label: 'Discard' };
const DISCARD_MINE: ConflictOption = { id: 'discard', label: 'Discard My Change' };
const RETRY: ConflictOption = { id: 'retry', label: 'Try Again' };
const KEEP: ConflictOption = { id: 'keep', label: 'Keep Board' };
const anyway = (archive: boolean): ConflictOption => ({ id: 'delete', label: archive ? 'Archive Anyway' : 'Delete Anyway' });

type BoardKind = 'fields' | 'containerGone' | 'containerDeleteChanged' | 'readOnly';
type Wanted = Omit<Conflict, 'detectedAt'>;
type Fields = NonNullable<BoardSync['base']>;
type Field = keyof Fields;

const KINDS: readonly BoardKind[] = ['fields', 'containerGone', 'containerDeleteChanged', 'readOnly'];
const idOf = (boardId: string, kind: BoardKind) => conflictId(BOARDS, boardId, kind);
const syncOf = (row: Row<Board>) => row.sync as BoardSync;
const objectOf = (boardId: string, title: string): Conflict['object'] => ({ type: 'board', key: boardId, title, where: WHERE });
const remoteOf = (cloud: RemoteBoard): NonNullable<BoardSync['remote']> =>
  (cloud.token === undefined ? { id: cloud.ref.id } : { id: cloud.ref.id, token: cloud.token });
/** The board is to be archived or deleted on the server. */
const removing = (row: Row<Board>) => !!row.sync?.deleted || row.data.archived;

// -- rows ----------------------------------------------------------------------------------------

/** This backend's board rows (tombstones included), in table order. */
function ownBoards(ctx: EngineContext): [string, Row<Board>][] {
  return [...ctx.store.getState().tables.boards].filter(([, row]) => row.sync?.backend === ctx.backendId);
}

const boardRow = (ctx: EngineContext, id: string) => ctx.store.getState().tables.boards.get(id);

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

/** The board's title or colour differs from its base. */
function boardFieldsChanged(row: Row<Board>): boolean {
  const base = syncOf(row)?.base;
  return !!base && (row.data.title !== base.title || !sameColor(row.data.color, base.color));
}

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

/**
 * Unsent work of a board: its own fields, its rows with something to send, and comment or
 * description drafts with text not saved yet. `deletes`: unsent deletes count (not for a board
 * gone in the cloud: they are done there). `texts`: what a conflict offers to Copy.
 */
function pendingWork(tables: Tables, boardId: string, options: { deletes: boolean }): { count: number; texts: string[] } {
  const row = tables.boards.get(boardId);
  if (!row) return { count: 0, texts: [] };
  let count = boardFieldsChanged(row) ? 1 : 0;
  const texts = row.data.title.trim() ? [row.data.title] : [];
  const note = (dirty: boolean, sync: SyncMeta | undefined, text: string) => {
    if (!dirty || (sync?.deleted && !options.deletes)) return;
    count++;
    if (text.trim()) texts.push(text);
  };
  const contents = contentsOf(tables, boardId);
  for (const [, column] of contents.columns) note(columnDirty(column), column.sync, column.data.title);
  for (const [, label] of contents.labels) note(labelDirty(label), label.sync, label.data.title);
  for (const [, card] of contents.cards) note(cardDirty(card), card.sync, card.data.title);
  for (const [, comment] of contents.comments) note(commentDirty(comment), comment.sync, comment.data.message);
  for (const [cardId] of contents.cards) {
    for (const key of draftKeys(cardId)) {
      const draft = tables.drafts.get(key)?.data;
      if (draft?.text.trim() && draft.text !== draft.original) note(true, undefined, draft.text);
    }
  }
  return { count, texts };
}

/** The fields held on the board's `fields` conflict (its conflict decides them). */
function heldFields(ctx: EngineContext, boardId: string, sync: BoardSync): Set<string> {
  if (sync.held !== idOf(boardId, 'fields')) return new Set();
  const conflict = ctx.center.getSnapshot().conflicts.find((c) => c.id === sync.held);
  return new Set(conflict?.fields?.map((f) => f.field) ?? []);
}

// -- rolling back ----------------------------------------------------------------------------------

/**
 * A row back to its base (each base holds the row's synced fields): an unsent create goes, a
 * tombstone comes back, a refusal ends. The conflict it was held on joins `held` (it no longer applies).
 */
function rollBack(tx: Tx, table: ContentTable, id: string, held: Set<string>): void {
  const row = tx.raw(table, id);
  if (!row) return;
  const sync = row.sync as (SyncMeta & { remote?: unknown; base?: object }) | undefined;
  if (sync?.held) held.add(sync.held);
  if (!sync?.remote || !sync.base) {
    if (table === 'cards') leaveComments(tx, id, held);
    tx.purge(table, id);
    return;
  }
  const data = { ...row.data, ...sync.base } as DataOf<ContentTable>;
  const kept = without(sync as SyncMeta & { force?: true; folded?: unknown }, 'deleted', 'refused', 'attempts', 'held', 'force', 'folded');
  tx.putRow(table, id, { data, sync: kept, origin: row.origin });
}

/** Tombstones of the cards back, and of their comments (a column or board removal took them along). */
export function restoreCards(tx: Tx, cards: readonly [string, Row<Card>][], comments: readonly [string, Row<Comment>][]): void {
  const ids = new Set(cards.map(([id]) => id));
  for (const [id, card] of cards) if (card.sync?.deleted) tx.setSync('cards', id, without(card.sync, 'deleted'));
  for (const [id, comment] of comments) {
    if (ids.has(comment.data.cardId) && comment.sync?.deleted) tx.setSync('comments', id, without(comment.sync, 'deleted'));
  }
}

/** Every tombstone of the board's rows back (its delete here took them along). */
function restoreContents(tx: Tx, boardId: string): void {
  const contents = contentsOf(tx.state().tables, boardId);
  for (const [table, rows] of [['columns', contents.columns], ['labels', contents.labels]] as const) {
    for (const [id, item] of rows) if (item.sync?.deleted) tx.setSync(table, id, without(item.sync, 'deleted'));
  }
  restoreCards(tx, contents.cards, contents.comments);
}

/** The board's own change (fields, archive, delete, refusal) back to its base; a delete brings its rows back. */
function rollBackBoard(tx: Tx, boardId: string, held: Set<string>): void {
  const row = tx.raw('boards', boardId);
  const sync = row?.sync as BoardSync | undefined;
  if (!row || !sync?.base) return;
  if (!boardFieldsChanged(row) && !removing(row) && !sync.refused && !sync.force) return;
  if (sync.held) held.add(sync.held);
  const data = { ...row.data, title: sync.base.title, color: sync.base.color, archived: false };
  tx.putRow('boards', boardId, { data, sync: without(sync, 'deleted', 'refused', 'attempts', 'held', 'force'), origin: row.origin });
  if (sync.deleted) restoreContents(tx, boardId);
}

/**
 * #48: the board as listed no longer allows some of its unsent changes; they are discarded like
 * Discard, with no conflict. Cards need edit rights, columns, tags and the board itself manage
 * rights too; a board no longer editable takes its unsent comments along (adds, edits, deletes),
 * one that only lost manage rights keeps them and its card edits (a new card of a discarded new
 * column moves to the first column the cloud has, `discardContent`). Drafts stay. Returns the
 * titles of new cards that had no column left (`discardContent`).
 */
function discardLostRights(tx: Tx, boardId: string, cloud: RemoteBoard, held: Set<string>): string[] {
  if (cloud.canEdit && cloud.canManage) return [];
  if (!cloud.canEdit) {
    discardContent(tx, boardId, { comments: commentDirty, cards: cardDirty }, held);
  }
  rollBackBoard(tx, boardId, held);
  return discardContent(tx, boardId, { columns: columnDirty, labels: labelDirty }, held);
}

/**
 * #54: whether the kept board can re-link to its server copy as listed. Its local changes (a row
 * that differs from its remembered base, or has none: made while signed out) must be ones the
 * listed rights allow, since #48 would discard the rest silently: without edit rights none at all,
 * without manage rights none to the board, its columns or tags.
 */
function boardRelinks(tables: Tables, id: string, backend: string, account: string, cloud: RemoteBoard): boolean {
  if (cloud.canEdit && cloud.canManage) return true;
  const board = tables.boards.get(id);
  if (!board) return false;
  const view = <T>(row: Row<T>) => relinked(row, backend, account);
  const contents = contentsOf(tables, id);
  const viewBoard = view(board);
  const manage = !syncOf(viewBoard)?.base || boardFieldsChanged(viewBoard)
    || contents.columns.some(([, row]) => columnDirty(view(row))) || contents.labels.some(([, row]) => labelDirty(view(row)));
  if (manage) return false;
  if (cloud.canEdit) return true;
  return !contents.cards.some(([, row]) => cardDirty(view(row)))
    && !contents.comments.some(([, row]) => row.data.mine !== false && commentDirty(view(row)));
}

/** What the board says of a new card that went with its discarded new column (no other column was left for it). */
export function noColumnNotice(title: string): string {
  return `"${title.trim() || 'A card'}" was removed with its new column: the board has no other column for it.`;
}

/** Which content rows `discardContent` rolls back, per table. */
interface ContentPick {
  columns?: (row: Row<Column>) => boolean;
  labels?: (row: Row<Label>) => boolean;
  cards?: (row: Row<Card>) => boolean;
  comments?: (row: Row<Comment>) => boolean;
}

/**
 * The board's content rows `pick` chooses back to their base (`rollBack`): comments, cards, then
 * columns and tags. Undoing a column delete brings its cards back (the cascade); a card kept
 * pointing at a column or tag that went (never created) goes back to its column and loses the
 * tag. A card new in such a column stays a create: it moves to the end of the first column the
 * cloud has, or goes when the board has none (its title is returned, for a notice).
 */
function discardContent(tx: Tx, boardId: string, pick: ContentPick, held: Set<string>): string[] {
  let contents = contentsOf(tx.state().tables, boardId);
  if (pick.comments) for (const [id, comment] of contents.comments) if (pick.comments(comment)) rollBack(tx, 'comments', id, held);
  if (pick.cards) for (const [id, card] of contents.cards) if (pick.cards(card)) rollBack(tx, 'cards', id, held);
  contents = contentsOf(tx.state().tables, boardId);
  const gone = { columns: new Set<string>(), labels: new Set<string>() };
  for (const [id, column] of contents.columns) {
    if (!pick.columns?.(column)) continue;
    if (!(column.sync as ColumnSync | undefined)?.remote) gone.columns.add(id);
    else if (column.sync?.deleted) restoreCards(tx, contents.cards.filter(([, card]) => card.data.columnId === id), contents.comments);
    rollBack(tx, 'columns', id, held);
  }
  for (const [id, label] of contents.labels) {
    if (!pick.labels?.(label)) continue;
    if (!(label.sync as LabelSync | undefined)?.remote) gone.labels.add(id);
    rollBack(tx, 'labels', id, held);
  }
  if (!gone.columns.size && !gone.labels.size) return [];
  // Kept card edits can't point at a column or tag that went: a card back to its column; a new one
  // to the end of the first column the cloud has (in its order there), or gone when there is none.
  const target = contentsOf(tx.state().tables, boardId).columns
    .filter(([, column]) => !!(column.sync as ColumnSync | undefined)?.remote && !column.sync?.deleted)
    .sort(([, a], [, b]) => a.data.order - b.data.order)[0]?.[0];
  const removed: string[] = [];
  const byOrder = [...contents.cards].sort(([, a], [, b]) => a.data.order - b.data.order);
  for (const [id] of byOrder) {
    const card = tx.raw('cards', id);
    if (!card) continue;
    const base = (card.sync as CardSync | undefined)?.base;
    let data = card.data;
    if (gone.columns.has(data.columnId)) {
      if (base) data = { ...data, columnId: base.columnId, order: base.order };
      else if (target) data = { ...data, columnId: target, order: nextOrder(tx.state().index.cardsByColumn.get(target) ?? []) };
      else {
        if (!card.sync?.deleted) removed.push(card.data.title);
        leaveComments(tx, id, held);
        tx.purge('cards', id);
        continue;
      }
    }
    if (data.labelIds.some((l) => gone.labels.has(l))) data = { ...data, labelIds: data.labelIds.filter((l) => !gone.labels.has(l)) };
    if (data !== card.data) tx.putRow('cards', id, { data, sync: card.sync, origin: card.origin });
  }
  return removed;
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

// -- the step ------------------------------------------------------------------------------------

/**
 * The boards step of a pass (docs/conflicts.md #47, #48): the listing, then the boards' own
 * creates, field changes, archives and deletes, then the board conflicts brought up to date. A
 * listing that fails ends the step (it throws), except a 404: a server without Deck has no boards,
 * and the step ends quietly.
 */
export async function syncBoards(ctx: EngineContext, backend: BoardsBackend, pass: Pass): Promise<void> {
  let listing: RemoteBoard[];
  try {
    listing = await backend.listContainers();
  } catch (error) {
    if (outcomeOf(error) !== 'gone') throw error;
    ctx.log('sync: no boards on this server');
    return;
  }
  await applyListing(ctx, listing, pass);
  try {
    await pushBoards(ctx, backend, pass);
  } finally {
    await reviewConflicts(ctx, pass);
  }
}

/**
 * Matches the listed boards to rows by remote id: stamped creates whose POST may have landed are
 * adopted first (decision 8), a board kept on this iPhone at sign-out from this account re-links
 * (#54: its remembered sync is back, so it merges like any board), new boards become rows, listed rights are taken as server data and
 * discard what they no longer allow (#48), and the others merge their fields three ways (#47).
 * Boards of this backend missing from the listing are gone: removed without pending work, kept
 * for it (`pass.gone`).
 */
async function applyListing(ctx: EngineContext, listing: RemoteBoard[], pass: Pass): Promise<void> {
  const listed = new Map<string, RemoteBoard>();
  const holds: { id: string; cloud: RemoteBoard }[] = [];
  const missing: string[] = [];
  const held = new Set<string>();
  const notices: [string, string][] = [];
  ctx.write((tx) => {
    const own = [...tx.state().tables.boards].filter(([, row]) => row.sync?.backend === ctx.backendId);
    const byRemote = new Map<number, string>();
    for (const [id, row] of own) {
      const remote = syncOf(row).remote;
      if (remote) byRemote.set(remote.id, id);
    }
    for (const [id, row] of own) {
      const sync = syncOf(row);
      const found = !sync.remote && sync.sent ? adoptableBoard(listing, sync.sent, row.data, byRemote) : undefined;
      if (!found) continue;
      byRemote.set(found.ref.id, id);
      tx.putRow('boards', id, {
        data: { ...row.data, canEdit: found.canEdit, canManage: found.canManage },
        sync: { ...without(sync, 'sent', 'attempts', 'refused'), remote: remoteOf(found), base: { ...found.fields } },
        origin: found.origin,
      });
    }
    for (const cloud of listing) {
      let id = byRemote.get(cloud.ref.id);
      let kept = id ? undefined : keptBoard(tx.state().tables, ctx.backendId, ctx.account, cloud.ref.id);
      // A kept board whose changes the listed rights would discard (#48) stays on the device beside its server copy (#54).
      if (kept && !boardRelinks(tx.state().tables, kept, ctx.backendId, ctx.account!, cloud)) {
        unlinkBoard(tx, kept);
        kept = undefined;
      }
      if (kept) {
        relinkBoard(tx, kept, ctx.backendId, ctx.account!); // #54: kept at sign-out from this account
        byRemote.set(cloud.ref.id, kept);
        id = kept;
      }
      if (!id) {
        const newId = tx.newId();
        const data: Board = { id: newId, title: cloud.fields.title, color: cloud.fields.color, archived: false, canEdit: cloud.canEdit, canManage: cloud.canManage };
        const sync: BoardSync = { backend: ctx.backendId, remote: remoteOf(cloud), base: { ...cloud.fields } };
        tx.putRow('boards', newId, { data, sync, origin: cloud.origin });
        listed.set(newId, cloud);
        continue;
      }
      listed.set(id, cloud);
      const moved = syncOf(tx.raw('boards', id)!);
      // Moved back to this backend after its move's delete was sent, and still here: the move just ends.
      if (moved.relocating?.back) tx.setSync('boards', id, without(moved, 'relocating'));
      const before = tx.raw('boards', id)!;
      if (before.data.canEdit !== cloud.canEdit || before.data.canManage !== cloud.canManage) {
        tx.putRow('boards', id, { data: { ...before.data, canEdit: cloud.canEdit, canManage: cloud.canManage }, sync: before.sync, origin: before.origin });
      }
      refreshToken(tx, id, cloud);
      for (const title of discardLostRights(tx, id, cloud, held)) notices.push([id, noColumnNotice(title)]);
      const row = tx.raw('boards', id)!;
      if (syncOf(row).deleted) continue; // a queued delete keeps the base it was made against
      const plan = mergePlan(ctx, id, row, cloud);
      if (plan.fresh.length) holds.push({ id, cloud });
      else applyMerge(tx, id, row, plan);
    }
    for (const [id, row] of own) if (syncOf(row).remote && !listed.has(id)) missing.push(id);
  });
  pass.boards = listed;
  await dropHeld(ctx, held);
  for (const [id, message] of notices) ctx.notice(id, message);
  for (const id of missing) {
    const row = boardRow(ctx, id);
    if (!row) continue;
    // Moving to the device and gone from the server (its delete may have landed): it stays here,
    // or is created again when it was moved back meanwhile (`relocate.ts`).
    const relocating = removing(row) ? undefined : syncOf(row).relocating;
    if (relocating?.back) await createAgain(ctx, id);
    else if (relocating) await keepOnDevice(ctx, id);
    else if (!removing(row) && pendingWork(ctx.store.getState().tables, id, { deletes: false }).count > 0) pass.gone.add(id);
    else await forgetBoard(ctx, id); // removed on both sides, or nothing to lose
  }
  for (const { id, cloud } of holds) await holdFields(ctx, id, cloud, pass);
}

/** The listed token (lastModified) is server data: the row takes it as listed (its `contentToken` stays). */
function refreshToken(tx: Tx, id: string, cloud: RemoteBoard): void {
  const sync = tx.raw('boards', id)?.sync as BoardSync | undefined;
  if (!sync?.remote || sync.remote.token === cloud.token) return;
  const remote = without(sync.remote, 'token');
  tx.setSync('boards', id, { ...sync, remote: cloud.token === undefined ? remote : { ...remote, token: cloud.token } } as BoardSync);
}

/**
 * Decision 8: the first listed board not known when the create was stamped, not another row's,
 * with the same title and colour, and made no earlier than the stamp less 15 minutes.
 */
function adoptableBoard(listing: RemoteBoard[], sent: NonNullable<SyncMeta['sent']>, board: Board, taken: Map<number, string>): RemoteBoard | undefined {
  return adoptable(listing, sent, taken, (cloud) => ({ id: cloud.ref.id, lastModified: cloud.token === undefined ? undefined : Number(cloud.token) }),
    (cloud) => cloud.fields.title === board.title && sameColor(cloud.fields.color, board.color));
}

interface MergePlan {
  value: Fields;
  cloud: Fields;
  /** Conflicts in fields not held yet: a conflict to record (or extend). */
  fresh: FieldConflict[];
}

/** The listed fields merged into the row's (`held`: fields kept as mine, decided by their conflict). */
function mergePlan(ctx: EngineContext, id: string, row: Row<Board>, cloud: RemoteBoard, held = heldFields(ctx, id, syncOf(row))): MergePlan {
  const mine: Fields = { title: row.data.title, color: row.data.color };
  const { value, conflicts } = mergeNamed(syncOf(row).base!, mine, cloud.fields);
  for (const field of held) value[field as Field] = mine[field as Field];
  return { value, cloud: { ...cloud.fields }, fresh: conflicts.filter((c) => !held.has(c.field)) };
}

/** The merged fields become the row's, the listing its base (written only when something changed). */
function applyMerge(tx: Tx, id: string, row: Row<Board>, plan: MergePlan, held?: string): void {
  const sync = syncOf(row);
  // The same colour in another spelling stays as the row has it.
  const color = sameColor(plan.value.color, row.data.color) ? row.data.color : plan.value.color;
  const data = { ...row.data, title: plan.value.title, color };
  const unchanged = data.title === row.data.title && color === row.data.color && sync.base?.title === plan.cloud.title && sync.base.color === plan.cloud.color;
  if (unchanged && (held === undefined || sync.held === held)) return;
  tx.putRow('boards', id, { data, sync: { ...sync, base: plan.cloud, ...(held ? { held } : {}) }, origin: row.origin });
}

/**
 * #47: a field changed on both sides to different values. The conflict is recorded first, then
 * the row is held on it (merged fields applied, conflicted ones mine, the listing as base). If it
 * can't be recorded, the board's field update waits this pass (`pass.unheld`) and the next pass
 * meets it again.
 */
async function holdFields(ctx: EngineContext, id: string, cloud: RemoteBoard, pass: Pass): Promise<void> {
  const row = boardRow(ctx, id);
  if (!row?.sync || syncOf(row).deleted || !syncOf(row).remote) return;
  const plan = mergePlan(ctx, id, row, cloud);
  if (!plan.fresh.length) {
    ctx.write((tx) => applyMerge(tx, id, row, plan));
    return;
  }
  const cid = idOf(id, 'fields');
  const existing = ctx.center.getSnapshot().conflicts.find((c) => c.id === cid && syncOf(row).held === cid);
  const conflict: Wanted = { id: cid, owner: BOARDS, object: objectOf(id, row.data.title), kind: 'fields', fields: [...(existing?.fields ?? []), ...plan.fresh] };
  const held = await ctx.hold('boards', id, conflict, (tx) => {
    const now = tx.raw('boards', id);
    if (!now?.sync || now.sync.deleted || !syncOf(now).remote) return false;
    const kept = new Set([...heldFields(ctx, id, syncOf(now)), ...conflict.fields!.map((f) => f.field)]);
    const next = mergePlan(ctx, id, now, cloud, kept);
    applyMerge(tx, id, now, next, cid);
    // Conflicts an edit made while recording brought up join the conflict.
    return next.fresh.length ? { ...conflict, fields: [...conflict.fields!, ...next.fresh] } : true;
  });
  if (!held) pass.unheld.add(id);
}

// -- pushing ---------------------------------------------------------------------------------------

/**
 * The boards' own changes, after a listing: creates, then field changes, then archives and
 * deletes (a board with a held card waits; an archive also waits for a refused card or comment).
 * A board moving to the device sends none (`relocate.ts`). A transient failure stops the rest until
 * the next pass; refusals wait for the user.
 */
async function pushBoards(ctx: EngineContext, backend: BoardsBackend, pass: Pass): Promise<void> {
  for (const [id] of ownBoards(ctx)) {
    const row = boardRow(ctx, id);
    if (!row || syncOf(row).remote) continue;
    if (removing(row)) {
      await forgetBoard(ctx, id); // never made: a stamped create the listing had would be adopted
      continue;
    }
    if (syncOf(row).refused || syncOf(row).relocating) continue; // moving to the device: never created (`relocate.ts`)
    if (!(await sendCreate(ctx, backend, id, pass))) return;
  }
  for (const [id] of ownBoards(ctx)) {
    const row = boardRow(ctx, id);
    const sync = row?.sync as BoardSync | undefined;
    const current = pass.boards?.get(id);
    if (!row || !sync?.remote || sync.deleted || sync.refused || sync.relocating || !current || pass.gone.has(id) || pass.unheld.has(id)) continue;
    const patch = patchOf(ctx, id, row);
    if (patch && !(await sendUpdate(ctx, backend, id, patch, current, pass))) return;
  }
  for (const [id] of ownBoards(ctx)) {
    const row = boardRow(ctx, id);
    const sync = row?.sync as BoardSync | undefined;
    if (!row || !sync?.remote || !removing(row) || sync.refused || sync.held === idOf(id, 'containerDeleteChanged') || !pass.boards?.has(id)) continue;
    // Decision 12: a held card holds its board's archive or delete; an archive waits for the cards to send,
    // and for a refused card or comment change (its readOnly conflict decides it: archiving would drop it).
    const tables = ctx.store.getState().tables;
    const contents = contentsOf(tables, id);
    if (contents.cards.some(([, card]) => !!card.sync?.held)) continue;
    if (!sync.deleted && ([...contents.cards, ...contents.comments].some(([, item]) => refused(item))
      || cardWorkPending(tables, id, ctx.backendId) || (hasComments(backend) && commentWorkPending(tables, id, ctx.backendId)))) continue;
    if (!(await sendRemoval(ctx, backend, id, pass))) return;
  }
}

/**
 * Decision 8: the create is stamped with the time and the boards known (stored before the POST),
 * so after a lost answer or a crash the next listing adopts it instead of creating it again.
 */
async function sendCreate(ctx: EngineContext, backend: BoardsBackend, id: string, pass: Pass): Promise<boolean> {
  ctx.write((tx) => {
    const row = tx.raw('boards', id);
    if (!row?.sync) return;
    const known = [...tx.state().tables.boards.values()].flatMap((other) => {
      const remote = other.sync?.backend === ctx.backendId ? (other.sync as BoardSync).remote : undefined;
      return remote ? [String(remote.id)] : [];
    });
    tx.setSync('boards', id, { ...row.sync, sent: { at: ctx.now().toISOString(), known } });
  });
  await ctx.stored();
  const row = boardRow(ctx, id);
  if (!row?.sync || removing(row) || syncOf(row).remote) return true; // removed meanwhile: the next listing settles it
  const result = await backend.createBoard({ title: row.data.title, color: row.data.color });
  if (!result.ok) return failed(ctx, id, result, 'create');
  const created = result.value;
  ctx.write((tx) => {
    const now = tx.raw('boards', id);
    if (!now?.sync) return;
    const data = { ...now.data, canEdit: created.canEdit, canManage: created.canManage };
    const sync: BoardSync = { ...without(syncOf(now), 'sent', 'attempts', 'refused'), remote: remoteOf(created), base: { ...created.fields } };
    tx.putRow('boards', id, { data, sync, origin: created.origin });
  });
  pass.boards?.set(id, created);
  return true;
}

/** The fields that differ from the base (the listing just merged), held ones aside. */
function patchOf(ctx: EngineContext, id: string, row: Row<Board>): Partial<Fields> | undefined {
  const sync = syncOf(row);
  const base = sync.base!;
  const held = heldFields(ctx, id, sync);
  const patch: Partial<Fields> = {};
  if (!held.has('title') && row.data.title !== base.title) patch.title = row.data.title;
  if (!held.has('color') && !sameColor(row.data.color, base.color)) patch.color = row.data.color;
  return Object.keys(patch).length ? patch : undefined;
}

/** One PUT of the changed fields over the board as listed in this pass (the others go as listed). */
async function sendUpdate(ctx: EngineContext, backend: BoardsBackend, id: string, patch: Partial<Fields>, current: RemoteBoard, pass: Pass): Promise<boolean> {
  await ctx.stored();
  const result = await backend.updateBoard(current.ref, patch, current);
  if (!result.ok) return failed(ctx, id, result, 'update');
  const value = result.value;
  ctx.write((tx) => {
    const now = tx.raw('boards', id);
    const sync = now?.sync as BoardSync | undefined;
    if (!now || !sync?.base) return;
    // Only the sent fields: another client's change of the others is merged at the next listing.
    const base = { ...sync.base };
    if ('title' in patch) base.title = value.fields.title;
    if ('color' in patch) base.color = value.fields.color;
    tx.putRow('boards', id, { data: now.data, sync: { ...without(sync, 'attempts'), base }, origin: value.origin });
  });
  pass.boards?.set(id, value); // an archive later in the pass goes over the board as it is now
  return true;
}

/**
 * #47: before archiving or deleting, a board whose contents were never read, or whose token
 * changed since they were (`contentToken`), is read; cards in the cloud that no row has hold the
 * removal on `containerDeleteChanged`. Archive or Delete Anyway (`force`) skips the check. A failed
 * check counts an attempt like a failed removal (`failed`: the fifth refuses it).
 */
async function sendRemoval(ctx: EngineContext, backend: BoardsBackend, id: string, pass: Pass): Promise<boolean> {
  const sync = syncOf(boardRow(ctx, id)!);
  const current = pass.boards!.get(id)!;
  const read = sync.remote!.contentToken;
  if (!sync.force && (read === undefined || read !== current.token)) {
    let contents: BoardContents | 'gone';
    try {
      contents = await backend.readContents(current.ref);
    } catch (error) {
      ctx.log(`sync: board check failed: ${errorCategory(error)}`);
      const outcome = outcomeOf(error);
      if (endsPass(outcome)) throw error;
      // Counts like the removal it is for (decision 10); gone: the next listing settles it.
      return failed(ctx, id, failure(error, outcome), sync.deleted ? 'delete' : 'archive');
    }
    if (contents === 'gone') {
      await forgetBoard(ctx, id); // removed in the cloud meanwhile
      return true;
    }
    const row = boardRow(ctx, id);
    if (!row || !removing(row)) return true; // kept meanwhile
    const added = cloudAdded(ctx.store.getState().tables, id, contents);
    if (added.length) {
      const conflict: Wanted = {
        id: idOf(id, 'containerDeleteChanged'), owner: BOARDS, object: objectOf(id, row.data.title), kind: 'containerDeleteChanged',
        options: [anyway(!row.sync?.deleted), KEEP],
        detail: { affected: added.map((card) => card.card.title), keys: added.map((card) => String(card.ref.cardId)) },
      };
      await ctx.hold('boards', id, conflict, (tx) => {
        const now = tx.raw('boards', id);
        return !!now && removing(now);
      });
      return true;
    }
  }
  await ctx.stored();
  const row = boardRow(ctx, id);
  if (!row || !removing(row)) return true;
  const archive = !row.sync?.deleted;
  const result = archive ? await backend.archiveBoard(current.ref, current) : await backend.removeBoard(current.ref);
  if (!result.ok) return failed(ctx, id, result, archive ? 'archive' : 'delete');
  await forgetBoard(ctx, id);
  return true;
}

/** The cloud's cards that no card row of the board has (tombstones included): the device never had them. */
function cloudAdded(tables: Tables, boardId: string, contents: BoardContents): BoardContents['cards'] {
  const known = new Set(contentsOf(tables, boardId).cards.map(([, card]) => (card.sync as CardSync | undefined)?.remote?.id));
  return contents.cards.filter((card) => !known.has(card.ref.cardId));
}

/**
 * A failed board write. Offline and sign-in end the pass; a refusal (or the fifth transient
 * failure) marks the board `refused` (its conflict follows in `reviewConflicts`): a refused field
 * change stays as typed (Try Again sends it, Discard My Change rolls it back), a refused archive
 * or delete brings the board back. Otherwise the attempt counts and the push stops (false) until
 * the backoff's next pass.
 */
function failed(ctx: EngineContext, id: string, result: { outcome: Outcome; message?: string }, op: 'create' | 'update' | 'archive' | 'delete'): boolean {
  const { outcome } = result;
  ctx.log(`sync: board ${op} failed: ${outcome}`);
  if (endsPass(outcome)) throw passError(outcome);
  if (outcome === 'gone' && op !== 'create') return true; // the next listing finds it gone (#47)
  const message = result.message ?? FALLBACK_MESSAGE;
  let refused = false;
  ctx.write((tx) => {
    const row = tx.raw('boards', id);
    if (!row?.sync) return;
    const sync = syncOf(row);
    const next = outcome === 'refused' ? refuse(sync, message) : countAttempt(sync, message);
    refused = next.refused !== undefined;
    if (refused && (op === 'archive' || op === 'delete')) {
      // The archive or delete stays, on the board's readOnly conflict: Try Again sends it again
      // (checked again: no Delete Anyway, nothing holds it), Discard My Change brings the board back.
      delete next.force;
      delete next.held;
    }
    tx.putRow('boards', id, { data: row.data, sync: next, origin: row.origin });
  });
  if (refused) return true;
  ctx.stall();
  return false;
}

// -- conflicts -------------------------------------------------------------------------------------

/**
 * The board conflicts that follow from the rows and this pass's listing: `containerGone` (#47),
 * `readOnly` (a refused create or change), recorded, updated in place, or dropped. A held `fields`
 * conflict follows its board's current title and values, and goes once the board is gone. Never throws.
 */
async function reviewConflicts(ctx: EngineContext, pass: Pass): Promise<void> {
  for (const [id, row] of ownBoards(ctx)) {
    const sync = syncOf(row);
    const gone = pass.gone.has(id) && !removing(row);
    const tables = ctx.store.getState().tables;
    const goneConflict: Wanted | undefined = gone
      ? { id: idOf(id, 'containerGone'), owner: BOARDS, object: objectOf(id, row.data.title), kind: 'containerGone', options: [DEVICE, DISCARD], detail: { texts: pendingWork(tables, id, { deletes: false }).texts } }
      : undefined;
    await reconcile(ctx, idOf(id, 'containerGone'), goneConflict);
    await reconcile(ctx, idOf(id, 'readOnly'), gone ? undefined : readOnlyConflict(tables, id, row));
    if (sync.held === idOf(id, 'fields')) await reviewFields(ctx, id, row, gone);
    if (!removing(row) && !sync.relocating) await reviewKept(ctx, id, sync); // a move to the device owns its #55
  }
}

function readOnlyConflict(tables: Tables, id: string, row: Row<Board>): Wanted | undefined {
  const sync = syncOf(row);
  const make = (reason: ConflictReason, options: ConflictOption[]): Wanted => ({
    id: idOf(id, 'readOnly'), owner: BOARDS, object: objectOf(id, row.data.title), kind: 'readOnly', options,
    detail: { texts: pendingWork(tables, id, { deletes: false }).texts, reason },
  });
  if (sync.relocating?.refused) return make('refused', [DEVICE, RETRY, DISCARD_MINE]); // a refused move to the device (`relocate.ts`)
  if (!sync.remote) return sync.refused ? make('createRefused', [DEVICE, RETRY, DISCARD]) : undefined;
  return sync.refused || refusedContent(tables, id) ? make('refused', [RETRY, DISCARD_MINE]) : undefined;
}

const refused = (row: Row<unknown>) => !!row.sync?.refused;
const REFUSED: ContentPick = { columns: refused, labels: refused, cards: refused, comments: refused };

/** A content row of the board whose change the server refused (decision 10): it waits for the board's `readOnly` conflict. */
function refusedContent(tables: Tables, boardId: string): boolean {
  const contents = contentsOf(tables, boardId);
  return [contents.columns, contents.labels, contents.cards, contents.comments].some((rows) => rows.some(([, row]) => refused(row)));
}

/**
 * The `readOnly` conflict of each board of this backend, brought in line after the cards step
 * (content rows it refused). Never throws.
 */
export async function reviewReadOnly(ctx: EngineContext, pass: Pass): Promise<void> {
  for (const [id, row] of ownBoards(ctx)) {
    const gone = pass.gone.has(id) && !removing(row);
    await reconcile(ctx, idOf(id, 'readOnly'), gone ? undefined : readOnlyConflict(ctx.store.getState().tables, id, row));
  }
}

/** A board no longer archived or deleted here (Keep Board, a refusal, an undo): its #47 conflict, hold and Anyway go. */
async function reviewKept(ctx: EngineContext, id: string, sync: BoardSync): Promise<void> {
  const cid = idOf(id, 'containerDeleteChanged');
  await reconcile(ctx, cid, undefined);
  if (sync.held !== cid && !sync.force) return;
  ctx.write((tx) => {
    const now = tx.raw('boards', id);
    if (!now?.sync || removing(now)) return;
    tx.setSync('boards', id, now.sync.held === cid ? without(syncOf(now), 'held', 'force') : without(syncOf(now), 'force'));
  });
}

/** The held fields conflict with mine and cloud as they are now; dropped (and the hold released) once the board is gone. */
async function reviewFields(ctx: EngineContext, id: string, row: Row<Board>, gone: boolean): Promise<void> {
  const cid = idOf(id, 'fields');
  const current = ctx.center.getSnapshot().conflicts.find((c) => c.id === cid);
  if (!current) return; // released at the next pass start
  try {
    if (gone) {
      await ctx.center.drop(cid);
      ctx.write((tx) => {
        const now = tx.raw('boards', id);
        if (now?.sync?.held === cid) tx.setSync('boards', id, without(now.sync, 'held'));
      });
      return;
    }
    const base = syncOf(row).base;
    const mine: Fields = { title: row.data.title, color: row.data.color };
    const fields = (current.fields ?? []).map((f) => ({ ...f, mine: mine[f.field as Field], cloud: base ? base[f.field as Field] : f.cloud }));
    const object = objectOf(id, row.data.title);
    if (JSON.stringify([current.object, current.fields]) !== JSON.stringify([object, fields])) await ctx.center.update(cid, { object, fields });
  } catch (error) {
    ctx.log(`sync: board conflict not stored: ${errorCategory(error)}`);
  }
}

/** Brings one conflict in line: recorded (a new cause: recorded again), updated in place, or dropped. */
async function reconcile(ctx: EngineContext, cid: string, want: Wanted | undefined): Promise<void> {
  const current = ctx.center.getSnapshot().conflicts.find((c) => c.id === cid);
  try {
    if (!want) {
      if (current) await ctx.center.drop(cid);
      return;
    }
    if (current && JSON.stringify([current.object, current.options, current.detail]) === JSON.stringify([want.object, want.options, want.detail])) return;
    if (current && current.detail?.reason !== want.detail?.reason) await ctx.center.record(want);
    else await ctx.record(want);
  } catch (error) {
    ctx.log(`sync: board conflict not stored: ${errorCategory(error)}`);
  }
}

/** The board and its rows (and its cards' drafts) leave the device: purged, their conflicts dropped, the workspace told. */
export async function forgetBoard(ctx: EngineContext, id: string): Promise<void> {
  ctx.write((tx) => {
    const contents = contentsOf(tx.state().tables, id);
    for (const [commentId] of contents.comments) tx.purge('comments', commentId);
    for (const [cardId] of contents.cards) {
      for (const key of draftKeys(cardId)) tx.purge('drafts', key);
      tx.purge('cards', cardId);
    }
    for (const [columnId] of contents.columns) tx.purge('columns', columnId);
    for (const [labelId] of contents.labels) tx.purge('labels', labelId);
    tx.purge('boards', id);
  });
  await dropConflicts(ctx, id);
  ctx.boardRemoved(id);
}

/** Every conflict of the board: its own (owner `boards`) and its contents' (owner `board:<id>`). */
async function dropConflicts(ctx: EngineContext, id: string): Promise<void> {
  try {
    for (const kind of KINDS) await ctx.center.drop(idOf(id, kind));
    await ctx.center.dropOwner({ kind: 'board', id });
  } catch (error) {
    ctx.log(`sync: board conflicts not dropped: ${errorCategory(error)}`);
  }
}

// -- resolutions -----------------------------------------------------------------------------------

/** The `boards` resolver: applies a choice on a board conflict to the rows (sent by a later pass). */
export async function resolveBoard(ctx: EngineContext, conflict: Conflict, resolution: Resolution): Promise<void> {
  const id = conflict.object.key;
  const row = boardRow(ctx, id);
  if (!row?.sync || row.sync.backend !== ctx.backendId) return; // the board is gone: nothing left to decide
  const unsupported = () => new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
  const chosen = resolution.kind === 'option' ? resolution.option : undefined;
  if (chosen !== undefined && !conflict.options?.some((o) => o.id === chosen)) throw unsupported();
  switch (conflict.kind) {
    case 'fields':
      if (resolution.kind !== 'fields') throw unsupported();
      chooseFields(ctx, id, conflict, resolution.choices);
      return;
    case 'containerDeleteChanged':
      if (chosen === 'delete') {
        ctx.write((tx) => {
          const now = tx.raw('boards', id);
          if (now?.sync) tx.setSync('boards', id, { ...without(syncOf(now), 'held'), force: true } as BoardSync);
        });
        return;
      }
      if (chosen === 'keep') return keepBoard(ctx, id);
      throw unsupported();
    case 'containerGone':
      if (chosen === 'device') return keepOnDevice(ctx, id);
      if (chosen === 'discard') return forgetBoard(ctx, id);
      throw unsupported();
    case 'readOnly':
      if (chosen === 'device') return keepOnDevice(ctx, id);
      if (chosen === 'retry') {
        ctx.write((tx) => {
          const now = tx.raw('boards', id);
          if (now?.sync) tx.setSync('boards', id, without(now.sync, 'refused', 'attempts'));
          const contents = contentsOf(tx.state().tables, id);
          for (const [table, rows] of contentTables(contents)) {
            for (const [rowId, item] of rows) {
              if (!item.sync?.refused) continue;
              // A comment's stamp goes too: the user chose to send it again (it may already be posted).
              tx.setSync(table, rowId, table === 'comments' ? without(item.sync, 'refused', 'attempts', 'sent') : without(item.sync, 'refused', 'attempts'));
            }
          }
        });
        return;
      }
      if (chosen === 'discard') {
        if (conflict.detail?.reason === 'createRefused') return forgetBoard(ctx, id);
        const held = new Set<string>();
        const removed: string[] = [];
        ctx.write((tx) => {
          const comments = contentsOf(tx.state().tables, id).comments.filter(([, row]) => refused(row));
          // The board's own change goes back only when it was the one refused (an archive waiting on a refused card goes next).
          if (tx.raw('boards', id)?.sync?.refused) rollBackBoard(tx, id, held);
          removed.push(...discardContent(tx, id, REFUSED, held));
          if (!comments.length) return;
          backToComposers(tx, comments);
          readBoardAgain(tx, id); // a card the cloud deleted, kept only by a discarded comment, leaves
        });
        await dropHeld(ctx, held);
        for (const title of removed) ctx.notice(id, noColumnNotice(title));
        return;
      }
      throw unsupported();
    default:
      throw unsupported();
  }
}

/**
 * The text of discarded new comments goes back into their card's composer, oldest first, when it
 * is empty (it was never posted, and would otherwise be lost).
 */
function backToComposers(tx: Tx, comments: readonly [string, Row<Comment>][]): void {
  const texts = new Map<string, string[]>();
  const fresh = comments.filter(([, row]) => !(row.sync as CommentSync | undefined)?.remote && !row.sync?.deleted && row.data.message.trim());
  for (const [, row] of [...fresh].sort(([, a], [, b]) => a.data.createdAt.localeCompare(b.data.createdAt))) {
    texts.set(row.data.cardId, [...(texts.get(row.data.cardId) ?? []), row.data.message]);
  }
  for (const [cardId, messages] of texts) {
    const card = tx.raw('cards', cardId);
    if (!card || card.sync?.deleted || tx.get('drafts', `comment:${cardId}`)?.data.text.trim()) continue;
    setDraft(tx, `comment:${cardId}`, { text: messages.join('\n\n') });
  }
}

/** Mine stays; cloud takes the base (the cloud as last listed). The hold ends. */
function chooseFields(ctx: EngineContext, id: string, conflict: Conflict, choices: Record<string, 'mine' | 'cloud'>): void {
  ctx.write((tx) => {
    const row = tx.raw('boards', id);
    if (!row?.sync) return;
    const sync = syncOf(row);
    const data = { ...row.data };
    for (const f of conflict.fields ?? []) {
      const field = f.field as Field;
      if (choices[f.field] === 'cloud') data[field] = String(sync.base ? sync.base[field] : f.cloud);
    }
    tx.putRow('boards', id, { data, sync: sync.held === conflict.id ? without(sync, 'held') : sync, origin: row.origin });
  });
}

/** Keep Board (#47): the board and its rows are back, nothing is archived or deleted; its other edits stay. */
function keepBoard(ctx: EngineContext, id: string): void {
  ctx.write((tx) => {
    const row = tx.raw('boards', id);
    if (!row?.sync) return;
    const sync = syncOf(row);
    tx.putRow('boards', id, { data: { ...row.data, archived: false }, sync: without(sync, 'deleted', 'held', 'force'), origin: row.origin });
    if (sync.deleted) restoreContents(tx, id);
  });
}

/**
 * A board moved back to this backend after its server copy went (its move's delete landed): kept on
 * the device as the move would end, then created on this backend again with its contents (`relocate.ts`).
 */
export async function createAgain(ctx: EngineContext, id: string): Promise<void> {
  await keepOnDevice(ctx, id);
  ctx.write((tx) => {
    if (tx.raw('boards', id) && !tx.raw('boards', id)!.sync) placeOn(tx, 'boards', id, ctx.backendId);
  });
}

/**
 * Keep on This iPhone: the board and its rows become device rows. Every local edit stays, each row
 * keeps its origin (moving it back later loses nothing), unsent deletes are done. A comment whose
 * card is gone has nowhere to show and goes; other people's comments stay read-only (`mine` false).
 * Also the end of a move to the device (`relocate.ts`).
 */
export async function keepOnDevice(ctx: EngineContext, id: string): Promise<void> {
  ctx.write((tx) => {
    const row = tx.raw('boards', id);
    if (!row) return;
    tx.putRow('boards', id, { data: { ...row.data, archived: false, canEdit: true, canManage: true }, origin: row.origin });
    const contents = contentsOf(tx.state().tables, id);
    for (const [table, rows] of contentTables(contents)) {
      for (const [rowId, item] of rows) {
        if (item.sync?.deleted || (table === 'comments' && !tx.raw('cards', (item.data as Comment).cardId))) tx.purge(table, rowId);
        else if (item.sync) tx.setSync(table, rowId, undefined);
      }
    }
  });
  await dropConflicts(ctx, id);
}
