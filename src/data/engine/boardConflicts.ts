import { sameColor, type Board, type Card, type Column, type Comment, type Label } from '../../model';
import type { RemoteBoard } from '../backends/types';
import { nextOrder } from '../deck/order';
import { draftKeys, setDraft } from '../store/boards';
import type { DataOf, Row, SyncMeta, Tables, Tx } from '../store/types';
import type { Conflict, ConflictOption, ConflictReason, Resolution } from '../sync/conflicts';
import {
  BOARDS, chooseFields, containerId, containerObject, createAgain as createAgainOn, DEVICE, deviceBoard, DISCARD, DISCARD_MINE, dropConflicts,
  reconcile, removeAnyway, RETRY, reviewFields, reviewKept as reviewKeptContainer, unchecked, type ContainerKind,
} from './containers';
import {
  cardDirty, columnDirty, commentDirty, contentTables, contentsOf, dropHeld, labelDirty, leaveComments, leavesOnKeep, readBoardAgain,
  restoreCards, type ContentTable,
} from './contentRows';
import {
  without, type BoardSync, type CardSync, type ColumnSync, type CommentSync, type ConflictRecord, type EngineContext, type LabelSync, type Pass,
} from './types';

/**
 * The review, resolve and roll-back half of the boards step (docs/conflicts.md #47, #48): the board
 * conflicts brought in line with the rows, the `boards` resolver, Keep on This iPhone, and the
 * roll-backs a resolution or lost rights make. The listing, merge and push are `boards.ts`', which
 * also reads the board row helpers exported here (`ownBoards`, `boardRow`, `syncOf`, `removing`,
 * `pendingWork`, `boardFieldsChanged`, `discardLostRights`).
 */

type Fields = NonNullable<BoardSync['base']>;
type Field = keyof Fields;

export const idOf = (boardId: string, kind: ContainerKind) => containerId('boards', boardId, kind);
export const syncOf = (row: Row<Board>) => row.sync as BoardSync;
export const objectOf = (boardId: string, title: string): Conflict['object'] => containerObject('boards', boardId, title);
/** The board is to be archived or deleted on the server. */
export const removing = (row: Row<Board>) => !!row.sync?.deleted || row.data.archived;

/** This backend's board rows (tombstones included), in table order. */
export function ownBoards(ctx: EngineContext): [string, Row<Board>][] {
  return [...ctx.store.getState().tables.boards].filter(([, row]) => row.sync?.backend === ctx.backendId);
}

export const boardRow = (ctx: EngineContext, id: string) => ctx.store.getState().tables.boards.get(id);

/** The board's title or colour differs from its base. */
export function boardFieldsChanged(row: Row<Board>): boolean {
  const base = syncOf(row)?.base;
  return !!base && (row.data.title !== base.title || !sameColor(row.data.color, base.color));
}

/**
 * Unsent work of a board: its own fields, its rows with something to send, and comment drafts
 * with text not sent yet. `deletes`: unsent deletes count (not for a board
 * gone in the cloud: they are done there). `texts`: what a conflict offers to Copy.
 */
export function pendingWork(tables: Tables, boardId: string, options: { deletes: boolean }): { count: number; texts: string[] } {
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
export function discardLostRights(tx: Tx, boardId: string, cloud: RemoteBoard, held: Set<string>): string[] {
  if (cloud.canEdit && cloud.canManage) return [];
  if (!cloud.canEdit) {
    discardContent(tx, boardId, { comments: commentDirty, cards: cardDirty }, held);
  }
  rollBackBoard(tx, boardId, held);
  return discardContent(tx, boardId, { columns: columnDirty, labels: labelDirty }, held);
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

// -- conflicts -------------------------------------------------------------------------------------

/**
 * The board conflicts that follow from the rows and this pass's listing: `containerGone` (#47),
 * `readOnly` (a refused create or change), recorded, updated in place, or dropped. A held `fields`
 * conflict follows its board's current title and values, and goes once the board is gone. Never throws.
 */
export async function reviewConflicts(ctx: EngineContext, pass: Pass): Promise<void> {
  for (const [id, row] of ownBoards(ctx)) {
    const sync = syncOf(row);
    const gone = pass.gone.has(id) && !removing(row);
    const tables = ctx.store.getState().tables;
    const goneConflict: ConflictRecord | undefined = gone
      ? { id: idOf(id, 'containerGone'), owner: BOARDS, object: objectOf(id, row.data.title), kind: 'containerGone', options: [DEVICE, DISCARD], detail: { texts: pendingWork(tables, id, { deletes: false }).texts } }
      : undefined;
    await reconcile(ctx, 'boards', idOf(id, 'containerGone'), goneConflict);
    await reconcile(ctx, 'boards', idOf(id, 'readOnly'), gone ? undefined : readOnlyConflict(tables, id, row));
    if (sync.held === idOf(id, 'fields')) {
      await reviewFields(ctx, 'boards', id, gone, { object: objectOf(id, row.data.title), mine: { title: row.data.title, color: row.data.color }, base: sync.base });
    }
    if (!removing(row) && !sync.relocating) await reviewKept(ctx, id, sync); // a move to the device owns its #55
  }
}

function readOnlyConflict(tables: Tables, id: string, row: Row<Board>): ConflictRecord | undefined {
  const sync = syncOf(row);
  const make = (reason: ConflictReason, options: ConflictOption[]): ConflictRecord => ({
    id: idOf(id, 'readOnly'), owner: BOARDS, object: objectOf(id, row.data.title), kind: 'readOnly', options,
    detail: { texts: pendingWork(tables, id, { deletes: false }).texts, reason },
  });
  if (sync.relocating?.refused) return unchecked(make('relocating', [DEVICE, RETRY, DISCARD_MINE]), sync.relocating.unchecked && 'move'); // a refused move to the device (`relocate.ts`)
  if (!sync.remote) return sync.refused ? make('createRefused', [DEVICE, RETRY, DISCARD]) : undefined;
  if (!sync.refused && !refusedContent(tables, id)) return undefined;
  return unchecked(make('refused', [RETRY, DISCARD_MINE]), sync.refused?.unchecked && (sync.deleted ? 'delete' : 'archive'));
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
    await reconcile(ctx, 'boards', idOf(id, 'readOnly'), gone ? undefined : readOnlyConflict(ctx.store.getState().tables, id, row));
  }
}

/** A board no longer archived or deleted here (Keep Board, a refusal, an undo): its #47 conflict, hold and Anyway go. */
const reviewKept = (ctx: EngineContext, id: string, sync: BoardSync) => reviewKeptContainer(ctx, 'boards', id, sync, (row) => removing(row as Row<Board>));

/** The board and its rows (and its cards' drafts) leave the device: purged, their conflicts dropped, the workspace told. */
export async function forgetBoard(ctx: EngineContext, id: string): Promise<void> {
  ctx.write((tx) => {
    const remote = (tx.raw('boards', id)?.sync as BoardSync | undefined)?.remote;
    if (remote) ctx.former.boards.set(remote.id, id);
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
  await dropConflicts(ctx, 'boards', id);
  ctx.boardRemoved(id);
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
      chooseFields<Board>(ctx, 'boards', id, conflict, resolution.choices, (data, field, value) => {
        data[field as Field] = String(value);
      });
      return;
    case 'containerDeleteChanged':
      if (chosen === 'delete') return removeAnyway(ctx, 'boards', id);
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

/** Keep Board (#47): the board and its rows are back, nothing is archived or deleted (its failed attempts are forgotten); its other edits stay. */
function keepBoard(ctx: EngineContext, id: string): void {
  ctx.write((tx) => {
    const row = tx.raw('boards', id);
    if (!row?.sync) return;
    const sync = syncOf(row);
    tx.putRow('boards', id, { data: { ...row.data, archived: false }, sync: without(sync, 'deleted', 'held', 'force', 'attempts'), origin: row.origin });
    if (sync.deleted) restoreContents(tx, id);
  });
}

/**
 * A board moved back to this backend after its server copy went (its move's delete landed): kept on
 * the device as the move would end, then created on this backend again with its contents (`relocate.ts`).
 */
export function createAgain(ctx: EngineContext, id: string): Promise<void> {
  return createAgainOn(ctx, 'boards', id, keepOnDevice);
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
    tx.putRow('boards', id, { data: deviceBoard(row.data), origin: row.origin });
    const contents = contentsOf(tx.state().tables, id);
    for (const [table, rows] of contentTables(contents)) {
      for (const [rowId, item] of rows) {
        if (leavesOnKeep(tx, table, item)) tx.purge(table, rowId);
        else if (item.sync) tx.setSync(table, rowId, undefined);
      }
    }
  });
  await dropConflicts(ctx, 'boards', id);
}
