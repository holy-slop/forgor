import { copyTitle, needsCopy, type Card, type FieldConflict } from '../../model';
import { failure } from '../backends/outcome';
import type { BoardsBackend, CardRead, CardRef, CardWriteFields, RemoteCard } from '../backends/types';
import { mergeCard, sameDue, type CardFields } from '../deck/merge';
import { byOrder, nextOrder } from '../deck/order';
import { errorCategory } from '../errorText';
import type { Row, Tables, Tx } from '../store/types';
import { ResolutionRefused, type Conflict, type ConflictOption, type Resolution } from '../sync/conflicts';
import { copyNotice } from '../taskConflicts';
import { contentId, ownerOf, purgeCard, unsavedDrafts, type BoardRun } from './boardHolds';
import {
  adoptable, cardDirty, columnDeleteFirst, commentDirty, contentsOf, dropHeld, editedFields, failed, fieldsDirty, restoreCards, sameSet, sendable,
} from './contentRows';
import { moot, without, type BoardSync, type CardBase, type CardSync, type ColumnSync, type ConflictRecord, type EngineContext, type LabelSync } from './types';

/**
 * Cards in the cards step (docs/conflicts.md #32–#36, #39, #40, decision 13): a board's card rows
 * reconciled with its fresh read, then their field and tag edits, archives, creates and deletes.
 * Deck has no conditional writes: a dirty card is read fresh right before its write and merged
 * with its base (`mergeCard`); the write is one full PUT over that read. A card's move (its column
 * or place changed here) is sent by `cardMoves.ts` before these writes; until it lands the row
 * keeps its base place.
 */

type Entry = [string, Row<Card>];
type Fresh = { card: RemoteCard; read: CardRead };

export const UNARCHIVE: ConflictOption = { id: 'unarchive', label: 'Unarchive and Apply' };
export const KEEP_ARCHIVED: ConflictOption = { id: 'keepArchived', label: 'Keep Archived' };
export const RESTORE: ConflictOption = { id: 'restore', label: 'Restore with My Edits' };
export const ACCEPT: ConflictOption = { id: 'accept', label: 'Accept Deletion' };
const DELETE_ANYWAY: ConflictOption = { id: 'delete', label: 'Delete Anyway' };
const KEEP_CLOUD: ConflictOption = { id: 'keep', label: 'Keep Cloud Version' };

const syncOf = (row: Row<Card> | undefined) => row?.sync as CardSync | undefined;
export const cardRow = (ctx: EngineContext, id: string) => ctx.store.getState().tables.cards.get(id);
const refOf = (run: BoardRun, remote: NonNullable<CardSync['remote']>): CardRef => ({ boardId: run.ref.id, stackId: remote.column, cardId: remote.id });
export const remoteOf = (cloud: RemoteCard): NonNullable<CardSync['remote']> =>
  (cloud.lastModified === undefined ? { id: cloud.ref.cardId, column: cloud.ref.stackId } : { id: cloud.ref.cardId, column: cloud.ref.stackId, lastModified: cloud.lastModified });
const sameDone = (a: string | null, b: string | null) => a === b || (!!a && !!b && Date.parse(a) === Date.parse(b));
const sortIds = (ids: readonly number[]) => [...new Set(ids)].sort((a, b) => a - b);

/** The board's card rows of this backend (a row without sync is a create here), tombstones included, in table order. */
export function ownCards(ctx: EngineContext, tables: Tables, boardId: string): Entry[] {
  return contentsOf(tables, boardId).cards.filter(([, row]) => !row.sync || row.sync.backend === ctx.backendId);
}

/** The card's column or place differs from its base: a move, sent by the moves of the cards step (`cardMoves.ts`). */
export function moving(row: Row<Card>): boolean {
  const base = syncOf(row)?.base;
  return !!base && (row.data.columnId !== base.columnId || row.data.order !== base.order);
}

// -- ids ---------------------------------------------------------------------------------------------

/**
 * The board's columns and tags as server ids and back (tombstones included). `tagRows`: every tag
 * row of the board. `pending`: tags the read no longer has whose row stays (renamed here and
 * deleted in the cloud: their conflict decides them); cards keep carrying them meanwhile, outside
 * the merge.
 */
export interface Ids {
  column: Map<number, string>;
  stack: Map<string, number>;
  label: Map<number, string>;
  tag: Map<string, number>;
  tagRows: Set<string>;
  pending: Set<string>;
}

export function idsOf(ctx: EngineContext, tables: Tables, run: BoardRun): Ids {
  const contents = contentsOf(tables, run.boardId);
  const ids: Ids = { column: new Map(), stack: new Map(), label: new Map(), tag: new Map(), tagRows: new Set(), pending: new Set() };
  const listed = new Set(run.contents.labels.map((label) => label.id));
  const own = (row: Row<unknown>) => !row.sync || row.sync.backend === ctx.backendId;
  for (const [id, row] of contents.columns) {
    const remote = own(row) ? (row.sync as ColumnSync | undefined)?.remote : undefined;
    if (!remote) continue;
    ids.column.set(remote.id, id);
    ids.stack.set(id, remote.id);
  }
  for (const [id, row] of contents.labels) {
    ids.tagRows.add(id);
    const remote = own(row) ? (row.sync as LabelSync | undefined)?.remote : undefined;
    if (!remote) continue;
    ids.label.set(remote.id, id);
    ids.tag.set(id, remote.id);
    if (!listed.has(remote.id)) ids.pending.add(id);
  }
  return ids;
}

const toRemote = (ids: Ids, labelIds: readonly string[]) =>
  sortIds(labelIds.flatMap((l) => (ids.tag.has(l) && !ids.pending.has(l) ? [ids.tag.get(l)!] : [])));
const toLocal = (ids: Ids, labelIds: readonly number[]) => [...new Set(labelIds.flatMap((l) => (ids.label.has(l) ? [ids.label.get(l)!] : [])))];
/** `to` with the pending tags `from` carries (see `Ids`). */
const keepPending = (ids: Ids, from: readonly string[], to: readonly string[]) => [...to, ...from.filter((l) => ids.pending.has(l) && !to.includes(l))];

/** A tag of the card has a row but no server id yet: the card waits for the tag's create. */
const waitsForTag = (ids: Ids, row: Row<Card>) => row.data.labelIds.some((l) => ids.tagRows.has(l) && !ids.tag.has(l));

/** The card's local column for the cloud's stack, when it is one the device has and doesn't delete (#44 decides those). */
export function liveColumn(tx: Tx, ids: Ids, stackId: number): string | undefined {
  const id = ids.column.get(stackId);
  return id !== undefined && tx.raw('columns', id) && !tx.raw('columns', id)!.sync?.deleted ? id : undefined;
}

/**
 * The cloud's card as a row base: tags as local ids, `columnId` its local column. With the row
 * (`card`): a due it spells another way for the same day or instant stays as it spells it, and the
 * pending tags it carries stay.
 */
export function baseOf(cloud: RemoteCard, columnId: string, ids: Ids, card?: Pick<Card, 'due' | 'labelIds'>): CardBase {
  const due = card && sameDue(card.due, cloud.card.duedate) ? card.due : cloud.card.duedate;
  const labelIds = toLocal(ids, cloud.card.labelIds);
  return {
    title: cloud.card.title, description: cloud.card.description, due, done: cloud.card.done, labelIds: card ? keepPending(ids, card.labelIds, labelIds) : labelIds,
    columnId, order: cloud.card.order, archived: cloud.card.archived,
  };
}

/** The row's shown fields set to a base's (its place aside). */
export function withFields(card: Card, base: CardBase): Card {
  return { ...card, title: base.title, description: base.description, due: base.due, done: base.done, labelIds: [...base.labelIds], archived: base.archived };
}

/**
 * The cloud's card becomes the row's base: the cloud's place too, unless the card is moved here
 * (its base place stays for the move) or the cloud's column is one deleted here.
 */
function rebased(tx: Tx, ids: Ids, row: Row<Card>, cloud: RemoteCard, data: Card): { data: Card; base: CardBase } {
  const old = syncOf(row)!.base!;
  const column = liveColumn(tx, ids, cloud.ref.stackId);
  const follow = !moving(row) && column !== undefined;
  const base = baseOf(cloud, follow ? column : old.columnId, ids, data);
  if (!follow) base.order = old.order;
  return { data: follow ? { ...data, columnId: column, order: cloud.card.order } : data, base };
}

// -- reconciling -------------------------------------------------------------------------------------

/**
 * The board's card rows brought in line with its fresh read, in the read's transaction (after its
 * columns and tags): stamped creates whose POST may have landed are adopted (decision 8), new cards
 * become rows, and a clean row takes the cloud's card (a due by `sameDue`). Dirty, held and deleted
 * rows wait for their push, which reads them fresh. A clean row the read lacks (archived or
 * deleted in the cloud) leaves the device, unless the user has an unsaved draft on it: then its
 * push asks (#39, #40). A card in a column deleted here that no row had there is left to that
 * delete's check (#44). Either way the board is read again next pass (`deferred`) until that is
 * settled. `held` collects the conflicts of rows that went.
 */
export function reconcileCards(ctx: EngineContext, tx: Tx, run: BoardRun, held: Set<string>): { deferred: boolean } {
  const rows = ownCards(ctx, tx.state().tables, run.boardId);
  const ids = idsOf(ctx, tx.state().tables, run);
  let deferred = false;
  const byRemote = new Map<number, string>();
  for (const [id, row] of rows) {
    const remote = syncOf(row)?.remote;
    if (remote) byRemote.set(remote.id, id);
  }
  // The stack and title each was sent with first, for every stamped create, so a card another
  // one was sent as is never taken by a create moved or renamed into its place; then its current
  // ones too (moved or renamed since; a stamp without them: the current ones only).
  for (const current of [false, true]) {
    for (const [id] of rows) {
      const row = tx.raw('cards', id)!;
      const sync = syncOf(row);
      if (!sync || sync.remote || !sync.sent) continue;
      const stack = ids.stack.get(row.data.columnId);
      const stacks = new Set([sync.sent.column ?? stack, current ? stack : undefined].filter((s) => s !== undefined));
      const titles = new Set([sync.sent.title ?? row.data.title, ...(current ? [row.data.title] : [])]);
      const found = adoptable(run.contents.cards.filter((c) => stacks.has(c.ref.stackId)), sync.sent, byRemote,
        (c) => ({ id: c.ref.cardId, lastModified: c.lastModified }), (c) => titles.has(c.card.title));
      const columnId = found && ids.column.get(found.ref.stackId);
      if (!found || columnId === undefined) continue;
      byRemote.set(found.ref.cardId, id);
      tx.putRow('cards', id, landed(ctx, tx, row, found, ids, columnId));
    }
  }
  const listed = new Set<number>();
  for (const cloud of run.contents.cards) {
    listed.add(cloud.ref.cardId);
    const id = byRemote.get(cloud.ref.cardId);
    const columnId = ids.column.get(cloud.ref.stackId);
    const column = columnId === undefined ? undefined : tx.raw('columns', columnId);
    if (!column || column.sync?.deleted) {
      // Added or moved into a column deleted here: its delete asks first (#44).
      if (!id || syncOf(tx.raw('cards', id))?.base?.columnId !== columnId) deferred = true;
      continue;
    }
    if (!id) {
      addRow(ctx, tx, run.boardId, cloud, columnId!, ids);
      continue;
    }
    releaseReturned(tx, run.boardId, id, held);
    const row = releaseMoot(ctx, tx, run.boardId, id, cloud, ids, held);
    if (row.sync?.deleted || row.sync?.held || cardDirty(row)) continue; // its push merges it over a fresh read
    const base = baseOf(cloud, columnId!, ids, row.data);
    const next: Row<Card> = { data: { ...withFields(row.data, base), columnId: columnId!, order: base.order }, sync: { ...syncOf(row)!, remote: remoteOf(cloud), base }, origin: cloud.origin };
    if (JSON.stringify(next) !== JSON.stringify(row)) tx.putRow('cards', id, next);
  }
  for (const [id] of rows) {
    const row = tx.raw('cards', id);
    const sync = syncOf(row);
    if (!row || !sync?.remote || listed.has(sync.remote.id) || sync.deleted || sync.held || cardDirty(row)) continue;
    const comments = [...tx.state().tables.comments.values()].filter((c) => c.data.cardId === id);
    if (comments.some(commentDirty)) continue; // its comments' case decides it (#50)
    if (unsavedDrafts(tx.state().tables, id).length) {
      deferred = true; // kept for the draft: read again until its push has asked
      continue;
    }
    purgeCard(tx, id, held);
  }
  return { deferred };
}

/** A row for a card of the server, as read. */
function addRow(ctx: EngineContext, tx: Tx, boardId: string, cloud: RemoteCard, columnId: string, ids: Ids): void {
  const id = tx.newId();
  const base = baseOf(cloud, columnId, ids);
  const createdAt = cloud.lastModified === undefined ? ctx.now().toISOString() : new Date(cloud.lastModified * 1000).toISOString();
  const data: Card = { id, boardId, ...base, labelIds: [...base.labelIds], createdAt };
  tx.putRow('cards', id, { data, sync: { backend: ctx.backendId, remote: remoteOf(cloud), base } as CardSync, origin: cloud.origin });
}

/**
 * A create that landed as `cloud` (its POST answered, or adopted): the row maps to it and the
 * cloud's card is its base, so its done and tags follow as an update. Posted at the end of
 * `columnId`, it takes the cloud's place there when that is its place here: still in that column,
 * after every card of it the cloud has (#38, as a move's index; creates after it go to the end
 * too). A card placed between others here (the board screen creates it at the end, then moves it)
 * keeps its order, so it is moving and the cards step sends it there in the same pass (`landedMoving`).
 */
function landed(ctx: EngineContext, tx: Tx, row: Row<Card>, cloud: RemoteCard, ids: Ids, columnId: string): Row<Card> {
  const sync = without(row.sync ?? { backend: ctx.backendId }, 'sent', 'attempts', 'refused') as CardSync;
  const stays = row.data.columnId === columnId && lastKnown(ctx, tx.state().tables, row);
  if (stays) keepAfter(ctx, tx, row, cloud.card.order);
  const data = stays ? { ...row.data, order: cloud.card.order } : row.data;
  return { data, sync: { ...sync, remote: remoteOf(cloud), base: baseOf(cloud, columnId, ids, row.data) }, origin: cloud.origin };
}

/**
 * The cards after `row` in its column here (creates not sent yet: it is `lastKnown`) stay after it
 * as it takes the cloud's `order`: one that order would reach goes past it, the next past that.
 * Local orders of creates are never sent, so only their place here counts; without this an order
 * tie would leave it to the ids, which don't always sort by creation.
 */
function keepAfter(ctx: EngineContext, tx: Tx, row: Row<Card>, order: number): void {
  const { id, columnId } = row.data;
  const after = ownCards(ctx, tx.state().tables, row.data.boardId)
    .filter(([other, r]) => other !== id && !r.sync?.deleted && r.data.columnId === columnId && byOrder({ id: other, order: r.data.order }, { id, order: row.data.order }) > 0)
    .sort((a, b) => byOrder({ id: a[0], order: a[1].data.order }, { id: b[0], order: b[1].data.order }));
  let last = order;
  for (const [other, r] of after) {
    if (r.data.order > last) {
      last = r.data.order;
      continue;
    }
    last += 1;
    tx.putRow('cards', other, { data: { ...r.data, order: last }, sync: r.sync, origin: r.origin });
  }
}

/** A create that landed this pass (`BoardRun.landed`) still has a move to send: it was placed between others. */
export function landedMoving(ctx: EngineContext, run: BoardRun): boolean {
  return [...run.landed].some((id) => {
    const row = cardRow(ctx, id);
    return !!row && !row.sync?.deleted && moving(row);
  });
}

/** No card after `row` in its column here has a server copy. */
export function lastKnown(ctx: EngineContext, tables: Tables, row: Row<Card>): boolean {
  const { id, columnId, order } = row.data;
  return !ownCards(ctx, tables, row.data.boardId).some(([other, r]) => other !== id && !r.sync?.deleted && r.data.columnId === columnId
    && !!syncOf(r)?.remote && byOrder({ id: other, order: r.data.order }, { id, order }) > 0);
}

/** The read lists a card held as gone or archived (#39, #40): the cloud brought it back, its hold ends (`held`). */
function releaseReturned(tx: Tx, boardId: string, id: string, held: Set<string>): Row<Card> {
  const row = tx.raw('cards', id)!;
  const cid = contentId(boardId, id, 'editedDeleted');
  if (row.sync?.held !== cid) return row;
  held.add(cid);
  tx.setSync('cards', id, without(row.sync, 'held'));
  return tx.raw('cards', id)!;
}

/**
 * A card held on its `fields` conflict whose read now has mine on every clashing field, where the
 * cloud changed since the conflict recorded it (`moot`): the conflict went away rather than being
 * resolved by an edit (decision 12 doesn't apply; typing the cloud's value never ends it). The hold
 * ends here and the conflict joins `held` (dropped once the transaction committed); the row then
 * merges as any other, its push over a fresh read. Returns the row as it is now.
 */
function releaseMoot(ctx: EngineContext, tx: Tx, boardId: string, id: string, cloud: RemoteCard, ids: Ids, held: Set<string>): Row<Card> {
  const row = tx.raw('cards', id)!;
  const cid = contentId(boardId, id, 'fields');
  const conflict = row.sync?.held === cid ? ctx.center.getSnapshot().conflicts.find((c) => c.id === cid) : undefined;
  if (!conflict?.fields?.length || !syncOf(row)?.base || row.sync?.deleted) return row;
  const mine = fieldsOf(row.data, ids);
  const theirs = cloudFields(cloud);
  const now = conflict.fields.map((f) => ({ ...f, mine: mine[f.field as keyof CardFields], cloud: theirs[f.field as keyof CardFields] }));
  const same = (field: string, a: unknown, b: unknown) => field === 'duedate' ? sameDue(a as CardFields['duedate'], b as CardFields['duedate'])
    : field === 'done' ? sameDone(a as CardFields['done'], b as CardFields['done']) : JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  if (!moot(conflict.fields, now, same)) return row;
  held.add(cid);
  tx.setSync('cards', id, without(row.sync!, 'held'));
  return tx.raw('cards', id)!;
}

// -- pushing -----------------------------------------------------------------------------------------

/**
 * The board's card changes, after its column and tag creates: edits (fields, tags, archive) of
 * cards the cloud has, then creates (copies included), then deletes (before the column deletes).
 * False: a failure stops the board's push until the next pass.
 */
export async function pushCards(ctx: EngineContext, backend: BoardsBackend, run: BoardRun): Promise<boolean> {
  const list = (test: (row: Row<Card>) => boolean) =>
    ownCards(ctx, ctx.store.getState().tables, run.boardId).filter(([, row]) => test(row)).map(([id]) => id);
  for (const id of list((row) => !!syncOf(row)?.remote && !row.sync?.deleted)) if (!(await sendUpdate(ctx, backend, run, id))) return false;
  for (const id of list((row) => !syncOf(row)?.remote && !row.sync?.deleted)) if (!(await sendCreate(ctx, backend, run, id))) return false;
  for (const id of list((row) => !!row.sync?.deleted)) if (!(await sendDelete(ctx, backend, run, id))) return false;
  return true;
}

/** A clean card the read lacks, kept for an unsaved draft: its push reads it to ask (#39, #40) instead of dropping the draft. */
function draftOnGone(ctx: EngineContext, run: BoardRun, id: string, remote: NonNullable<CardSync['remote']>): boolean {
  return !run.contents.cards.some((c) => c.ref.cardId === remote.id) && unsavedDrafts(ctx.store.getState().tables, id).length > 0;
}

/**
 * A board without edit rights sends nothing, but a clean card its read lacks, kept for an unsaved
 * draft, still asks once (read fresh): deleted, Accept Deletion; archived, Keep Archived. Restore
 * and Unarchive can't be sent there; the draft is offered to copy. One still there waits for the
 * next read; a failed read stops until the next pass.
 */
export async function askGoneReadOnly(ctx: EngineContext, backend: BoardsBackend, run: BoardRun): Promise<void> {
  for (const [id, row] of ownCards(ctx, ctx.store.getState().tables, run.boardId)) {
    const sync = syncOf(row);
    if (!sync?.remote || sync.deleted || sync.held || cardDirty(row) || !draftOnGone(ctx, run, id, sync.remote)) continue;
    const fresh = await readFresh(ctx, backend, run, id, sync.remote);
    if (fresh === 'gone') await holdMissing(ctx, run, id, [ACCEPT]);
    else if (fresh === 'archived') await holdMissing(ctx, run, id, [KEEP_ARCHIVED]);
    else if (fresh === false) return;
  }
}

/** The card read fresh; a failure is `failed`'s answer (decision 10). */
export async function readFresh(ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string, remote: NonNullable<CardSync['remote']>): Promise<Fresh | 'gone' | 'archived' | boolean> {
  try {
    return await backend.readCard(refOf(run, remote));
  } catch (error) {
    return failed(ctx, 'cards', id, failure(error), 'read');
  }
}

/**
 * A card's field, tag or archive change: read fresh, then by what the read found. Gone: #40.
 * Archived: Unarchive and Apply was chosen (base archived, the row not) unarchives it first;
 * archived here too with nothing else changed, the row goes; else #39. A card whose only change
 * is its place waits for the moves.
 */
async function sendUpdate(ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string): Promise<boolean> {
  const row = cardRow(ctx, id);
  const sync = syncOf(row);
  if (!row || !sync?.remote || !sync.base || sync.deleted || !sendable(run.waiting, id, row)) return true;
  if (!fieldsDirty(row) && !draftOnGone(ctx, run, id, sync.remote)) return true;
  if (waitsForTag(idsOf(ctx, ctx.store.getState().tables, run), row)) return true;
  let fresh = await readFresh(ctx, backend, run, id, sync.remote);
  if (typeof fresh === 'boolean') return fresh;
  if (fresh === 'gone') {
    await holdMissing(ctx, run, id, [RESTORE, ACCEPT]);
    return true;
  }
  if (fresh === 'archived') {
    const now = cardRow(ctx, id);
    const nowSync = syncOf(now);
    if (!now || !nowSync?.base || nowSync.deleted || nowSync.held) return true;
    if (nowSync.base.archived && !now.data.archived) {
      await ctx.stored();
      const result = await backend.setArchived(refOf(run, sync.remote), false);
      if (!result.ok) return failed(ctx, 'cards', id, result, 'unarchive');
      fresh = await readFresh(ctx, backend, run, id, sync.remote);
      if (typeof fresh === 'boolean') return fresh;
      if (typeof fresh === 'string') return true; // archived or deleted again meanwhile: the next pass decides
    } else if (now.data.archived && !editedFields(now)) {
      await forget(ctx, id); // archived on both sides
      return true;
    } else {
      await holdMissing(ctx, run, id, [UNARCHIVE, KEEP_ARCHIVED]);
      return true;
    }
  }
  return writeMerged(ctx, backend, run, id, fresh);
}

/** The card's synced fields for a merge (tags as server ids). */
export function fieldsOf(card: Pick<CardBase, 'title' | 'description' | 'due' | 'done' | 'labelIds'>, ids: Ids): CardFields {
  return { title: card.title, description: card.description, duedate: card.due, done: card.done, labels: toRemote(ids, card.labelIds) };
}

export const cloudFields = (cloud: RemoteCard): CardFields => ({
  title: cloud.card.title, description: cloud.card.description, duedate: cloud.card.duedate, done: cloud.card.done, labels: sortIds(cloud.card.labelIds),
});

interface Plan {
  value: CardFields;
  cloud: CardFields;
  conflicts: FieldConflict[];
}

/** The row merged three ways with the cloud's card: its base, the row, the fresh read (#32–#35). */
function planOf(row: Row<Card>, cloud: RemoteCard, ids: Ids): Plan {
  const theirs = cloudFields(cloud);
  const { value, conflicts } = mergeCard(fieldsOf(syncOf(row)!.base!, ids), fieldsOf(row.data, ids), theirs);
  return { value, cloud: theirs, conflicts };
}

/** The merge's fields as the row (`card`) shows them: tags as local ids, its pending tags kept. */
export function shown(value: CardFields, ids: Ids, card: Card): Pick<Card, 'title' | 'description' | 'due' | 'done' | 'labelIds'> {
  return { title: value.title, description: value.description, due: value.duedate, done: value.done, labelIds: keepPending(ids, card.labelIds, toLocal(ids, value.labels)) };
}

/**
 * The merge written over the fresh read: one scalar clash holds the row on `fields`, a complex
 * clash keeps both versions (decision 13) and writes the original's merge; otherwise the tags go
 * first (`setLabels`; a tag the cloud deleted is dropped, #36), then one full PUT when title,
 * description, due or done differ from the read, then the archive. What was sent becomes the base;
 * an edit made meanwhile stays on the row for the next pass.
 */
async function writeMerged(ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string, fresh: Fresh): Promise<boolean> {
  let row = cardRow(ctx, id);
  if (!row || row.sync?.deleted || row.sync?.held || !syncOf(row)?.base) return true;
  let ids = idsOf(ctx, ctx.store.getState().tables, run);
  if (waitsForTag(ids, row)) return true;
  let plan = planOf(row, fresh.card, ids);
  if (plan.conflicts.length) {
    if (!needsCopy(plan.conflicts)) {
      await holdFields(ctx, run, id, fresh.card);
      return true;
    }
    if (!keepBoth(ctx, run, id, fresh.card)) return true;
    row = cardRow(ctx, id)!;
    ids = idsOf(ctx, ctx.store.getState().tables, run);
    plan = planOf(row, fresh.card, ids);
    if (plan.conflicts.length) return true;
  }
  const sent = { ...row.data };
  const { value, cloud } = plan;
  const ref = fresh.read.ref;
  const add = value.labels.filter((l) => !cloud.labels.includes(l));
  const remove = cloud.labels.filter((l) => !value.labels.includes(l));
  let dropped: number[] = [];
  if (add.length || remove.length) {
    await ctx.stored();
    const result = await backend.setLabels(ref, add, remove);
    if (!result.ok) return failed(ctx, 'cards', id, result, 'tags');
    dropped = result.value.dropped;
  }
  // Unchanged fields go out as read: the same due or done in another spelling is the read's.
  const fields: CardWriteFields = {
    title: value.title, description: value.description,
    duedate: sameDue(value.duedate, cloud.duedate) ? cloud.duedate : value.duedate,
    done: sameDone(value.done, cloud.done) ? cloud.done : value.done,
  };
  let answer: RemoteCard | undefined;
  if (fields.title !== cloud.title || fields.description !== cloud.description || fields.duedate !== cloud.duedate || fields.done !== cloud.done) {
    await ctx.stored();
    const result = await backend.updateCard(fresh.read, fields);
    if (!result.ok) return failed(ctx, 'cards', id, result, 'update');
    answer = result.value;
  }
  let archived = fresh.card.card.archived;
  if (sent.archived && !archived) {
    await ctx.stored();
    const result = await backend.setArchived(ref, true);
    if (!result.ok) return failed(ctx, 'cards', id, result, 'archive');
    archived = true;
  }
  const labels = value.labels.filter((l) => !dropped.includes(l));
  ctx.write((tx) => {
    const now = tx.raw('cards', id);
    const nowSync = syncOf(now);
    if (!now || !nowSync?.base) return;
    const tagIds = idsOf(ctx, tx.state().tables, run);
    const gone = new Set(toLocal(tagIds, dropped));
    const labelIds = keepPending(tagIds, sent.labelIds, toLocal(tagIds, labels));
    const server = { title: fields.title, description: fields.description, due: fields.duedate, done: fields.done, labelIds, archived };
    const data = { ...now.data };
    if (now.data.title === sent.title) data.title = server.title;
    if (now.data.description === sent.description) data.description = server.description;
    if (now.data.due === sent.due) data.due = server.due;
    if (now.data.done === sent.done) data.done = server.done;
    if (sameSet(now.data.labelIds, sent.labelIds)) data.labelIds = server.labelIds;
    if (now.data.archived === sent.archived) data.archived = archived;
    data.labelIds = data.labelIds.filter((l) => !gone.has(l));
    // The card's last change time as the server has it now: the PUT's answer when nothing went after
    // it, else unknown (tag and archive calls answer without it), so #47 compares fields instead.
    const stamp = archived !== fresh.card.card.archived ? undefined : answer ? answer.lastModified : add.length || remove.length ? undefined : fresh.card.lastModified;
    const written: RemoteCard = { ...fresh.card, lastModified: stamp };
    const placed = rebased(tx, tagIds, now, written, data);
    const base: CardBase = { ...placed.base, ...server };
    tx.putRow('cards', id, { data: placed.data, sync: { ...without(nowSync, 'attempts'), remote: remoteOf(written), base }, origin: fresh.card.origin });
  });
  const at = run.contents.cards.findIndex((c) => c.ref.cardId === ref.cardId);
  if (at >= 0) run.contents.cards[at] = { ...fresh.card, card: { ...fresh.card.card, ...fields, labelIds: labels, archived } };
  return true;
}

/**
 * Decision 13 for a merge: my version becomes a new card (`addCopy`, which a `moveClash` choice
 * uses too) at the end of the column the card is in here; the original takes the cloud's value for
 * each clashing field (the others still merge) and the cloud's card as base, in the same
 * transaction; the notice shows once it committed.
 * False: the clash went away meanwhile (nothing changed; the next pass merges again).
 */
function keepBoth(ctx: EngineContext, run: BoardRun, id: string, cloud: RemoteCard): boolean {
  let notice: string | undefined;
  ctx.write((tx) => {
    const now = tx.raw('cards', id);
    const sync = syncOf(now);
    if (!now || !sync?.base || sync.deleted || sync.held) return;
    const ids = idsOf(ctx, tx.state().tables, run);
    const plan = planOf(now, cloud, ids);
    if (!needsCopy(plan.conflicts)) return;
    const copy = addCopy(ctx, tx, now.data, now.data.columnId);
    const value = { ...plan.value };
    for (const c of plan.conflicts) (value as Record<string, unknown>)[c.field] = c.cloud;
    const placed = rebased(tx, ids, now, cloud, { ...now.data, ...shown(value, ids, now.data) });
    tx.putRow('cards', id, { data: placed.data, sync: { ...sync, remote: remoteOf(cloud), base: placed.base }, origin: cloud.origin });
    notice = copyNotice(sync.base.title || 'A card', copy.title);
  });
  if (notice === undefined) return false;
  ctx.notice(run.boardId, notice);
  return true;
}

/**
 * Decision 13's copy: `mine` as a new local card titled `copyTitle(title)` at the end of `columnId`,
 * with my description, due, done and tags (a create the next pass sends).
 */
export function addCopy(ctx: EngineContext, tx: Tx, mine: Card, columnId: string): Card {
  const id = tx.newId();
  const copy: Card = {
    id, boardId: mine.boardId, columnId, title: copyTitle(mine.title), description: mine.description,
    order: nextOrder(tx.state().index.cardsByColumn.get(columnId) ?? []), due: mine.due, done: mine.done, archived: false,
    labelIds: [...mine.labelIds], createdAt: ctx.now().toISOString(),
  };
  tx.put('cards', id, copy);
  return copy;
}

/**
 * Decision 8: the create is stamped with the time, the cards its column had, and the title and
 * stack it is sent with (stored before the POST), so after a lost answer or a crash the next read
 * adopts it instead of creating it again, even once it is renamed or moved.
 * It goes to the end of its column as the cloud has it; its done and tags follow as an update. A
 * card waits for its column's create; one whose column the cloud deleted asks first (#41, `cardMoves.ts`).
 */
async function sendCreate(ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string): Promise<boolean> {
  const row = cardRow(ctx, id);
  if (!row || syncOf(row)?.remote || row.sync?.deleted || !sendable(run.waiting, id, row) || !row.data.title.trim()) return true;
  const stack = idsOf(ctx, ctx.store.getState().tables, run).stack.get(row.data.columnId);
  if (stack === undefined || !run.contents.columns.some((c) => c.id === stack)) return true;
  let title: string | undefined;
  ctx.write((tx) => {
    const now = tx.raw('cards', id);
    if (!now) return;
    const known = ownCards(ctx, tx.state().tables, run.boardId).flatMap(([, other]) => {
      const remote = syncOf(other)?.remote;
      return remote && remote.column === stack ? [String(remote.id)] : [];
    });
    title = now.data.title;
    tx.setSync('cards', id, { ...(now.sync ?? { backend: ctx.backendId }), sent: { at: ctx.now().toISOString(), known, title, column: stack } } as CardSync);
  });
  await ctx.stored();
  const sent = cardRow(ctx, id);
  if (!sent || title === undefined || syncOf(sent)?.remote || sent.sync?.deleted || sent.sync?.held || sent.data.columnId !== row.data.columnId) return true;
  const order = nextOrder(run.contents.cards.filter((c) => c.ref.stackId === stack).map((c) => ({ id: c.ref.cardId, order: c.card.order })));
  const result = await backend.createCard(run.ref, stack, { title, order, description: sent.data.description, due: sent.data.due });
  if (!result.ok) return failed(ctx, 'cards', id, result, 'create');
  const created = result.value;
  ctx.write((tx) => {
    const now = tx.raw('cards', id);
    if (now) tx.putRow('cards', id, landed(ctx, tx, now, created, idsOf(ctx, tx.state().tables, run), sent.data.columnId));
  });
  run.contents.cards.push(created);
  run.landed.add(id);
  const now = cardRow(ctx, id);
  return now && !now.sync?.deleted && fieldsDirty(now) ? sendUpdate(ctx, backend, run, id) : true;
}

/** The fields the user sees differ between the base and the cloud's card (not its column or place): #40 asks before a delete, #47 before a board's. */
export function shownChanged(row: Row<Card>, cloud: RemoteCard, ids: Ids): boolean {
  const base = syncOf(row)!.base!;
  const card = cloud.card;
  return base.title !== card.title || base.description !== card.description || !sameDue(base.due, card.duedate) || !!base.done !== !!card.done
    || !sameSet(toRemote(ids, base.labelIds), sortIds(card.labelIds));
}

/**
 * A card deleted here: read first (unless its column, or its server copy's, is deleted here: that
 * delete goes first, `columnDeleteFirst`). Gone (deleted on both sides): done. Changed in the cloud in
 * what it shows, unless Delete Anyway was chosen (`force`): #40 asks. Else DELETE (Deck deletes
 * its comments with it).
 */
async function sendDelete(ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string): Promise<boolean> {
  const row = cardRow(ctx, id);
  const sync = syncOf(row);
  if (!row || !sync?.deleted || !sendable(run.waiting, id, row)) return true;
  // The delete of the column holding its server copy takes it along (or Keep Column brings it back).
  // A card moved here into a column deleted here waits for that delete too, as Keep Column (#44)
  // brings it back; once the column is gone its own delete goes, where the cloud has it.
  if (columnDeleteFirst(ctx.store.getState().tables, row)) return true;
  if (!sync.remote) {
    await forget(ctx, id); // never created: a stamped create the read had was adopted
    return true;
  }
  let ref = refOf(run, sync.remote);
  if (!sync.force) {
    const fresh = await readFresh(ctx, backend, run, id, sync.remote);
    if (typeof fresh === 'boolean') return fresh;
    if (fresh === 'gone') {
      await forget(ctx, id);
      return true;
    }
    if (fresh !== 'archived') {
      if (shownChanged(row, fresh.card, idsOf(ctx, ctx.store.getState().tables, run))) {
        await holdDeletedEdited(ctx, run, id, fresh.card);
        return true;
      }
      ref = fresh.read.ref;
    }
  }
  await ctx.stored();
  const result = await backend.removeCard(ref);
  if (!result.ok) return failed(ctx, 'cards', id, result, 'delete');
  await forget(ctx, id);
  const at = run.contents.cards.findIndex((c) => c.ref.cardId === ref.cardId);
  if (at >= 0) run.contents.cards.splice(at, 1);
  return true;
}

/** The card leaves the device with its comments and drafts; their conflicts go. */
async function forget(ctx: EngineContext, id: string): Promise<void> {
  const held = new Set<string>();
  ctx.write((tx) => purgeCard(tx, id, held));
  await dropHeld(ctx, held);
}

// -- holds -------------------------------------------------------------------------------------------

/** "Board › Column", the card's place for the conflict editor. */
export function cardObject(tables: Tables, boardId: string, id: string, card: Card): Conflict['object'] {
  const board = tables.boards.get(boardId)?.data.title ?? '';
  const column = tables.columns.get(card.columnId)?.data.title;
  return { type: 'card', key: id, title: card.title, where: column === undefined ? board : `${board} › ${column}` };
}

/**
 * #33 (one scalar clash): the conflict is recorded first, then the row is held on it: the merged
 * fields applied, the clashing one mine, the cloud's card as base. Not held: it waits this pass.
 */
async function holdFields(ctx: EngineContext, run: BoardRun, id: string, cloud: RemoteCard): Promise<void> {
  const tables = ctx.store.getState().tables;
  const row = tables.cards.get(id)!;
  const plan = planOf(row, cloud, idsOf(ctx, tables, run));
  const conflict: ConflictRecord = {
    id: contentId(run.boardId, id, 'fields'), owner: ownerOf(run.boardId), object: cardObject(tables, run.boardId, id, row.data), kind: 'fields', fields: plan.conflicts,
  };
  const held = await ctx.hold('cards', id, conflict, (tx) => {
    const now = tx.raw('cards', id);
    const sync = syncOf(now);
    if (!now || !sync?.base || !sync.remote || sync.deleted) return false;
    const ids = idsOf(ctx, tx.state().tables, run);
    const next = planOf(now, cloud, ids);
    if (!next.conflicts.length || needsCopy(next.conflicts)) return false; // an edit meanwhile: merged again next pass
    const placed = rebased(tx, ids, now, cloud, { ...now.data, ...shown(next.value, ids, now.data) });
    tx.putRow('cards', id, { data: placed.data, sync: { ...sync, remote: remoteOf(cloud), base: placed.base }, origin: cloud.origin });
    return JSON.stringify(next.conflicts) === JSON.stringify(conflict.fields) ? true : { ...conflict, fields: next.conflicts };
  });
  if (!held) run.waiting.add(id);
}

/**
 * #39 or #40: edited here, archived or deleted in the cloud (`options` tell which). What could be
 * lost is offered to copy (`detail.texts`), unless Unarchive and Apply keeps it. Not held: it
 * waits this pass.
 */
export async function holdMissing(ctx: EngineContext, run: BoardRun, id: string, options: ConflictOption[]): Promise<void> {
  const tables = ctx.store.getState().tables;
  const row = tables.cards.get(id);
  if (!row) return;
  const texts = [row.data.title, row.data.description, ...unsavedDrafts(tables, id)].filter((t) => t.trim());
  const conflict: ConflictRecord = {
    id: contentId(run.boardId, id, 'editedDeleted'), owner: ownerOf(run.boardId), object: cardObject(tables, run.boardId, id, row.data), kind: 'editedDeleted',
    options, ...(options[0] !== UNARCHIVE ? { detail: { texts } } : {}),
  };
  const held = await ctx.hold('cards', id, conflict, (tx) => {
    const now = tx.raw('cards', id);
    return !!now?.sync && !now.sync.deleted && !!syncOf(now)?.remote && (cardDirty(now) || unsavedDrafts(tx.state().tables, id).length > 0);
  });
  if (!held) run.waiting.add(id);
}

/** #40: deleted here, changed in the cloud. The tombstone takes the cloud's card (what Keep Cloud Version brings back). */
async function holdDeletedEdited(ctx: EngineContext, run: BoardRun, id: string, cloud: RemoteCard): Promise<void> {
  const tables = ctx.store.getState().tables;
  const row = tables.cards.get(id)!;
  const conflict: ConflictRecord = {
    id: contentId(run.boardId, id, 'deletedEdited'), owner: ownerOf(run.boardId),
    object: cardObject(tables, run.boardId, id, { ...row.data, title: cloud.card.title }), kind: 'deletedEdited', options: [DELETE_ANYWAY, KEEP_CLOUD],
  };
  const held = await ctx.hold('cards', id, conflict, (tx) => {
    const now = tx.raw('cards', id);
    const sync = syncOf(now);
    if (!now || !sync?.base || !sync.deleted || sync.force) return false;
    const ids = idsOf(ctx, tx.state().tables, run);
    const placed = rebased(tx, ids, now, cloud, now.data);
    tx.putRow('cards', id, { data: withFields(placed.data, placed.base), sync: { ...sync, remote: remoteOf(cloud), base: placed.base }, origin: cloud.origin });
    return true;
  });
  if (!held) run.waiting.add(id);
}

/** A field of a card's `fields` conflict, as the row and its base hold it. */
export const fieldKey = (field: string): keyof CardBase => (field === 'duedate' ? 'due' : field === 'labels' ? 'labelIds' : (field as keyof CardBase));

/**
 * The held card rows' conflicts with mine as it is now (decision 12: a held card stays editable)
 * and the cloud as last read (the base). Never throws.
 */
export async function reviewCards(ctx: EngineContext, boardId: string): Promise<void> {
  const tables = ctx.store.getState().tables;
  for (const [id, row] of ownCards(ctx, tables, boardId)) {
    const cid = row.sync?.held;
    if (!cid || !row.sync || row.sync.deleted) continue;
    const current = ctx.center.getSnapshot().conflicts.find((c) => c.id === cid);
    if (!current || current.owner.kind !== 'board') continue;
    const patch: Partial<Pick<Conflict, 'object' | 'fields'>> = {};
    const object = cardObject(tables, boardId, id, row.data);
    if (JSON.stringify(object) !== JSON.stringify(current.object)) patch.object = object;
    const base = syncOf(row)?.base;
    if (current.kind === 'fields' && base) {
      const fields = (current.fields ?? []).map((f) => ({ ...f, mine: row.data[fieldKey(f.field) as keyof Card], cloud: base[fieldKey(f.field)] }));
      if (JSON.stringify(fields) !== JSON.stringify(current.fields)) patch.fields = fields;
    }
    if (!patch.object && !patch.fields) continue;
    try {
      await ctx.center.update(cid, patch);
    } catch (error) {
      ctx.log(`sync: card conflict not stored: ${errorCategory(error)}`);
    }
  }
}

// -- resolutions -------------------------------------------------------------------------------------

/** The `board:<id>` resolver's part for card conflicts: applies the choice to the row (sent by a later pass). */
export async function resolveCard(ctx: EngineContext, conflict: Conflict, resolution: Resolution): Promise<void> {
  const boardId = conflict.owner.kind === 'board' ? conflict.owner.id : '';
  const board = ctx.store.getState().tables.boards.get(boardId);
  if ((board?.sync as BoardSync | undefined)?.backend !== ctx.backendId) return; // the board is gone or kept on the device
  const id = conflict.object.key;
  const row = cardRow(ctx, id);
  if (!row?.sync || row.sync.backend !== ctx.backendId) return; // the card is gone: nothing left to decide
  const unsupported = () => new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
  const chosen = resolution.kind === 'option' ? resolution.option : undefined;
  if (chosen !== undefined && !conflict.options?.some((o) => o.id === chosen)) throw unsupported();
  const held = new Set<string>();
  switch (conflict.kind) {
    case 'fields':
      if (resolution.kind !== 'fields') throw unsupported();
      ctx.write((tx) => chooseFields(tx, id, conflict, resolution.choices));
      return;
    case 'editedDeleted':
      if (chosen === 'unarchive') ctx.write((tx) => unarchive(tx, id));
      else if (chosen === 'keepArchived' || chosen === 'accept') ctx.write((tx) => purgeCard(tx, id, held));
      else if (chosen === 'restore') restore(ctx, boardId, id);
      else throw unsupported();
      break;
    case 'deletedEdited':
      if (chosen === 'delete') ctx.write((tx) => deleteAnyway(tx, id));
      else if (chosen === 'keep') ctx.write((tx) => keepCloud(tx, boardId, id));
      else throw unsupported();
      break;
    default:
      throw unsupported();
  }
  held.delete(conflict.id); // the resolve removes it
  await dropHeld(ctx, held);
}

/** Each field takes its choice: mine stays, cloud takes the base (the cloud as last read). The hold ends. */
function chooseFields(tx: Tx, id: string, conflict: Conflict, choices: Record<string, 'mine' | 'cloud'>): void {
  const row = tx.raw('cards', id);
  const sync = syncOf(row);
  if (!row || !sync) return;
  const data = { ...row.data } as Record<string, unknown>;
  for (const f of conflict.fields ?? []) if (choices[f.field] === 'cloud' && sync.base) data[fieldKey(f.field)] = sync.base[fieldKey(f.field)];
  tx.putRow('cards', id, { data: data as unknown as Card, sync: sync.held === conflict.id ? without(sync, 'held') : sync, origin: row.origin });
}

/** Unarchive and Apply (#39): the base says archived and the row doesn't, so the push unarchives it before the edit. */
function unarchive(tx: Tx, id: string): void {
  const row = tx.raw('cards', id);
  const sync = syncOf(row);
  if (!row || !sync?.base) return;
  tx.putRow('cards', id, { data: { ...row.data, archived: false }, sync: { ...without(sync, 'held'), base: { ...sync.base, archived: true } }, origin: row.origin });
}

/**
 * Restore with My Edits (#40): my version becomes a create (Deck can't undelete: a new card) in
 * its column, else the board's first column; the next pass sends it, its done and tags after.
 */
function restore(ctx: EngineContext, boardId: string, id: string): void {
  const tables = ctx.store.getState().tables;
  const columns = contentsOf(tables, boardId).columns.filter(([, c]) => !c.sync?.deleted).sort((a, b) => a[1].data.order - b[1].data.order);
  const row = tables.cards.get(id)!;
  const keeps = columns.some(([columnId]) => columnId === row.data.columnId);
  const target = keeps ? row.data.columnId : columns[0]?.[0];
  if (target === undefined) throw new ResolutionRefused('The board has no column to restore the card in.');
  ctx.write((tx) => {
    const now = tx.raw('cards', id);
    if (!now?.sync) return;
    const data = keeps ? now.data : { ...now.data, columnId: target, order: nextOrder(tx.state().index.cardsByColumn.get(target) ?? []) };
    tx.putRow('cards', id, { data, sync: { backend: now.sync.backend }, origin: now.origin });
  });
}

/** Delete Anyway (#40): the delete goes out unchecked. */
function deleteAnyway(tx: Tx, id: string): void {
  const row = tx.raw('cards', id);
  if (row?.sync) tx.setSync('cards', id, { ...without(row.sync as CardSync, 'held'), force: true } as CardSync);
}

/** Keep Cloud Version (#40): the card is back as the cloud had it (the hold stored it), its comments too. */
function keepCloud(tx: Tx, boardId: string, id: string): void {
  const row = tx.raw('cards', id);
  if (!row?.sync) return;
  tx.setSync('cards', id, without(row.sync as CardSync, 'deleted', 'held', 'force'));
  restoreCards(tx, [[id, tx.raw('cards', id)!]], contentsOf(tx.state().tables, boardId).comments);
}
