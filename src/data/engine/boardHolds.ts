import { sameColor, type Card, type Column, type FieldConflict, type Label } from '../../model';
import type { BoardContents, BoardRef, RemoteCard } from '../backends/types';
import { mergeNamed } from '../deck/merge';
import { errorCategory } from '../errorText';
import type { Row, Tables, Tx } from '../store/types';
import { conflictId, type Conflict, type ConflictOption, type ConflictOwner, type Resolution } from '../sync/conflicts';
import { cardDirty, commentDirty, contentsOf, draftKeys, dropHeld, leaveComments, restoreCards } from './boards';
import { moot, without, type BoardSync, type CardSync, type ColumnSync, type EngineContext, type LabelSync } from './types';

/**
 * A board's content conflicts (docs/conflicts.md #43–#46, #52, #53): what the cards step holds its column
 * and tag rows on, how those conflicts follow the rows, and the `board:<id>` resolver that applies
 * a choice. Owner `{ kind: 'board', id: <local board id> }`, keyed by the row's local id. Columns
 * and tags are never copied (decision 13): a clash is a `fields` conflict or one of the named options.
 */

/** One board's content sync in a pass: its fresh read (kept current by the writes made after it) and the rows that wait. */
export interface BoardRun {
  readonly boardId: string;
  readonly ref: BoardRef;
  readonly contents: BoardContents;
  /** Rows a hold couldn't be stored for: not sent this pass, so the next pass meets the case again. */
  readonly waiting: Set<string>;
}

/** The tables whose rows sync a name (and a tag its colour). */
export type NamedTable = 'columns' | 'labels';
export interface NamedFields { title: string; color?: string }

/** What a reconcile found to hold a row on; recorded after its transaction, against the row as it is then. */
export type ContentHold =
  | { kind: 'fields'; table: NamedTable; id: string; cloud: NamedFields }
  | { kind: 'editedDeleted'; table: NamedTable; id: string };

type Wanted = Omit<Conflict, 'detectedAt'>;
type NamedSync = ColumnSync | LabelSync;
type NamedRow = Row<Column> | Row<Label>;

const ACCEPT: ConflictOption = { id: 'accept', label: 'Accept Deletion' };
const recreate = (table: NamedTable): ConflictOption => ({ id: 'recreate', label: table === 'columns' ? 'Recreate Column' : 'Recreate Tag' });
const DELETE_ANYWAY: ConflictOption = { id: 'delete', label: 'Delete Anyway' };
const KEEP_COLUMN: ConflictOption = { id: 'keep', label: 'Keep Column' };

export const ownerOf = (boardId: string): ConflictOwner => ({ kind: 'board', id: boardId });
export const contentId = (boardId: string, key: string, kind: Conflict['kind']) => conflictId(ownerOf(boardId), key, kind);
const typeOf = (table: NamedTable): Conflict['object']['type'] => (table === 'columns' ? 'stack' : 'label');
const tableOf = (type: Conflict['object']['type']): NamedTable | undefined => (type === 'stack' ? 'columns' : type === 'label' ? 'labels' : undefined);
const whereOf = (tables: Tables, boardId: string) => tables.boards.get(boardId)?.data.title ?? '';
const objectOf = (tables: Tables, table: NamedTable, boardId: string, id: string, title: string): Conflict['object'] =>
  ({ type: typeOf(table), key: id, title, where: whereOf(tables, boardId) });
const syncOf = (row: NamedRow | undefined) => row?.sync as NamedSync | undefined;
const namedRow = (tables: Tables, table: NamedTable, id: string): NamedRow | undefined => (table === 'columns' ? tables.columns.get(id) : tables.labels.get(id));
const rawNamed = (tx: Tx, table: NamedTable, id: string): NamedRow | undefined => (table === 'columns' ? tx.raw('columns', id) : tx.raw('labels', id));

/** The synced name (and colour) of a row or base. */
export function namedOf(table: NamedTable, fields: { title: string; color?: string }): NamedFields {
  return table === 'columns' ? { title: fields.title } : { title: fields.title, color: fields.color };
}

/** Renamed here (a tag: or recoloured): its name differs from its base. Order changes don't count. */
export function renamed(table: NamedTable, row: NamedRow): boolean {
  const base = syncOf(row)?.base;
  if (!base) return false;
  const data = row.data as { title: string; color?: string };
  return data.title !== base.title || (table === 'labels' && !sameColor(data.color, (base as { color: string }).color));
}

/** The fields held on the row's `fields` conflict (its conflict decides them). */
function heldFields(ctx: EngineContext, boardId: string, id: string, row: NamedRow): Set<string> {
  const cid = contentId(boardId, id, 'fields');
  if (row.sync?.held !== cid) return new Set();
  const conflict = ctx.center.getSnapshot().conflicts.find((c) => c.id === cid);
  return new Set(conflict?.fields?.map((f) => f.field) ?? []);
}

export interface NamedPlan {
  value: NamedFields;
  cloud: NamedFields;
  /** Conflicts in fields not held yet: a conflict to record (or extend). */
  fresh: FieldConflict[];
}

/** The cloud's name merged into the row's three ways (`held`: fields kept as mine, decided by their conflict). */
export function planNamed(ctx: EngineContext, boardId: string, table: NamedTable, id: string, row: NamedRow, cloud: NamedFields, held = heldFields(ctx, boardId, id, row)): NamedPlan {
  const mine = namedOf(table, row.data);
  const base = syncOf(row)?.base;
  const { value, conflicts } = mergeNamed(base ? namedOf(table, base) : cloud, mine, cloud);
  for (const field of held) value[field as keyof NamedFields] = mine[field as keyof NamedFields]!;
  return { value, cloud, fresh: conflicts.filter((c) => !held.has(c.field)) };
}

/**
 * The merged name becomes the row's, the cloud's its base (a column's base keeps its order; the
 * same colour in another spelling stays as the row has it); written only when something changed.
 */
export function applyNamed(tx: Tx, table: NamedTable, id: string, row: NamedRow, plan: NamedPlan, origin: unknown, held?: string): void {
  const sync = syncOf(row)!;
  const data = { ...row.data, title: plan.value.title } as Column & Label;
  if (table === 'labels') data.color = sameColor(plan.value.color, (row.data as Label).color) ? (row.data as Label).color : plan.value.color!;
  const base = { ...sync.base!, ...plan.cloud };
  const next = { data, sync: { ...sync, base, ...(held ? { held } : {}) }, origin };
  if (JSON.stringify(next) === JSON.stringify(row)) return;
  if (table === 'columns') tx.putRow('columns', id, next as Row<Column>);
  else tx.putRow('labels', id, next as Row<Label>);
}

// -- holds -----------------------------------------------------------------------------------------

/** Records what a reconcile found and holds the row on it. Not held: the row waits this pass (`run.waiting`). */
export async function holdContent(ctx: EngineContext, run: BoardRun, hold: ContentHold): Promise<void> {
  const held = hold.kind === 'fields' ? await holdFields(ctx, run, hold.table, hold.id, hold.cloud) : await holdGone(ctx, run, hold.table, hold.id);
  if (!held) run.waiting.add(hold.id);
}

/**
 * #43, #46: the name (or a tag's colour) changed on both sides to different values. The conflict
 * is recorded first, then the row is held on it (merged fields applied, conflicted ones mine, the
 * cloud's as base).
 */
async function holdFields(ctx: EngineContext, run: BoardRun, table: NamedTable, id: string, cloud: NamedFields): Promise<boolean> {
  const tables = ctx.store.getState().tables;
  const row = namedRow(tables, table, id);
  const origin = row?.origin;
  if (!row?.sync || row.sync.deleted || !syncOf(row)?.remote) return false;
  const plan = planNamed(ctx, run.boardId, table, id, row, cloud);
  if (!plan.fresh.length) {
    ctx.write((tx) => applyNamed(tx, table, id, row, plan, origin));
    return true;
  }
  const cid = contentId(run.boardId, id, 'fields');
  const existing = row.sync.held === cid ? ctx.center.getSnapshot().conflicts.find((c) => c.id === cid) : undefined;
  const conflict: Wanted = {
    id: cid, owner: ownerOf(run.boardId), object: objectOf(tables, table, run.boardId, id, row.data.title), kind: 'fields',
    fields: [...(existing?.fields ?? []), ...plan.fresh],
  };
  return ctx.hold(table, id, conflict, (tx) => {
    const now = rawNamed(tx, table, id);
    if (!now?.sync || now.sync.deleted || !syncOf(now)?.remote) return false;
    const kept = new Set([...heldFields(ctx, run.boardId, id, now), ...conflict.fields!.map((f) => f.field)]);
    const next = planNamed(ctx, run.boardId, table, id, now, cloud, kept);
    applyNamed(tx, table, id, now, next, now.origin, cid);
    // Conflicts an edit made while recording brought up join the conflict.
    return next.fresh.length ? { ...conflict, fields: [...conflict.fields!, ...next.fresh] } : true;
  });
}

/** Renamed here (a tag: or recoloured) and deleted in the cloud: Recreate or Accept Deletion. */
async function holdGone(ctx: EngineContext, run: BoardRun, table: NamedTable, id: string): Promise<boolean> {
  const tables = ctx.store.getState().tables;
  const row = namedRow(tables, table, id);
  if (!row?.sync || row.sync.deleted) return false;
  const conflict: Wanted = {
    id: contentId(run.boardId, id, 'editedDeleted'), owner: ownerOf(run.boardId), object: objectOf(tables, table, run.boardId, id, row.data.title),
    kind: 'editedDeleted', options: [recreate(table), ACCEPT],
  };
  return ctx.hold(table, id, conflict, (tx) => {
    const now = rawNamed(tx, table, id);
    return !!now?.sync && !now.sync.deleted && !!syncOf(now)?.remote && renamed(table, now);
  });
}

/**
 * The row's remote is in the read again (the cloud restored the column or tag): a hold on its
 * `editedDeleted` no longer applies. The hold ends here and the conflict joins `held` (dropped
 * once the transaction committed); the row then merges as any other. Returns the row as it is now.
 */
export function releaseRestored(tx: Tx, table: NamedTable, boardId: string, id: string, held: Set<string>): NamedRow {
  const row = rawNamed(tx, table, id)!;
  const cid = contentId(boardId, id, 'editedDeleted');
  if (row.sync?.held !== cid) return row;
  held.add(cid);
  tx.setSync(table, id, without(row.sync, 'held'));
  return rawNamed(tx, table, id)!;
}

/** #44: a column deleted here while the cloud added or moved cards into it: Delete Anyway or Keep Column. */
export async function holdDeleteChanged(ctx: EngineContext, run: BoardRun, id: string, added: readonly RemoteCard[]): Promise<void> {
  const tables = ctx.store.getState().tables;
  const row = tables.columns.get(id);
  if (!row?.sync?.deleted) return;
  const conflict: Wanted = {
    id: contentId(run.boardId, id, 'containerDeleteChanged'), owner: ownerOf(run.boardId), object: objectOf(tables, 'columns', run.boardId, id, row.data.title),
    kind: 'containerDeleteChanged', options: [DELETE_ANYWAY, KEEP_COLUMN],
    detail: { affected: added.map((card) => card.card.title), keys: added.map((card) => String(card.ref.cardId)) },
  };
  const held = await ctx.hold('columns', id, conflict, (tx) => {
    const now = tx.raw('columns', id);
    return !!now?.sync?.deleted && !(now.sync as ColumnSync).force;
  });
  if (!held) run.waiting.add(id);
}

/**
 * The held column and tag rows' conflicts with mine as it is now (decision 12: a held row stays
 * editable) and the cloud as last read. A `fields` conflict a newer cloud copy made moot (`moot`)
 * goes, and its hold with it. Never throws.
 */
export async function reviewContent(ctx: EngineContext, boardId: string): Promise<void> {
  const tables = ctx.store.getState().tables;
  const contents = contentsOf(tables, boardId);
  const rows: [NamedTable, [string, NamedRow][]][] = [['columns', contents.columns], ['labels', contents.labels]];
  for (const [table, entries] of rows) {
    for (const [id, row] of entries) {
      const cid = row.sync?.held;
      if (!cid || row.sync?.backend !== ctx.backendId || row.sync.deleted) continue;
      const current = ctx.center.getSnapshot().conflicts.find((c) => c.id === cid);
      if (!current || (current.kind !== 'fields' && current.kind !== 'editedDeleted')) continue;
      const object = objectOf(tables, table, boardId, id, row.data.title);
      const patch: Partial<Pick<Conflict, 'object' | 'fields'>> = {};
      if (JSON.stringify(object) !== JSON.stringify(current.object)) patch.object = object;
      if (current.kind === 'fields') {
        const mine = namedOf(table, row.data);
        const base = syncOf(row)?.base;
        const fields = (current.fields ?? []).map((f) => {
          const field = f.field as keyof NamedFields;
          return { ...f, mine: mine[field], cloud: base ? (namedOf(table, base))[field] : f.cloud };
        });
        // A tag's colour in another spelling is the same colour.
        const same = (field: string, a: unknown, b: unknown) => (field === 'color' ? sameColor(a as string | undefined, b as string | undefined) : a === b);
        if (base && moot(current.fields ?? [], fields, same)) {
          await releaseMoot(ctx, table, id, cid);
          continue;
        }
        if (JSON.stringify(fields) !== JSON.stringify(current.fields)) patch.fields = fields;
      }
      if (!patch.object && !patch.fields) continue;
      try {
        await ctx.center.update(cid, patch);
      } catch (error) {
        ctx.log(`sync: board conflict not stored: ${errorCategory(error)}`);
      }
    }
  }
}

/** A held column or tag's conflict went away: dropped, then the hold ends (the merged row syncs normally). Never throws. */
async function releaseMoot(ctx: EngineContext, table: NamedTable, id: string, cid: string): Promise<void> {
  try {
    await ctx.center.drop(cid);
  } catch (error) {
    ctx.log(`sync: board conflict not dropped: ${errorCategory(error)}`);
    return;
  }
  ctx.write((tx) => {
    const sync = rawNamed(tx, table, id)?.sync;
    if (sync?.held === cid) tx.setSync(table, id, without(sync, 'held'));
  });
}

// -- rows leaving ----------------------------------------------------------------------------------

/**
 * Decision 12 as a dependency: a held card of the board (that `test` picks) holds a later delete of
 * its column, of a tag it carries, and of its board.
 */
export function heldCard(tables: Tables, boardId: string, test: (card: Row<Card>) => boolean = () => true): boolean {
  return contentsOf(tables, boardId).cards.some(([, card]) => !!card.sync?.held && test(card));
}

/** The card has unsent work: a change, a comment change, or a draft with unsaved text. */
export function cardPending(tables: Tables, cardId: string): boolean {
  const card = tables.cards.get(cardId);
  if (!card) return false;
  if (cardDirty(card)) return true;
  for (const comment of tables.comments.values()) if (comment.data.cardId === cardId && commentDirty(comment)) return true;
  return unsavedDrafts(tables, cardId).length > 0;
}

/** The texts of the card's comment and description drafts not saved yet (the user's typing). */
export function unsavedDrafts(tables: Tables, cardId: string): string[] {
  return draftKeys(cardId).flatMap((key) => {
    const draft = tables.drafts.get(key)?.data;
    return draft?.text.trim() && draft.text !== draft.original ? [draft.text] : [];
  });
}

/**
 * The card leaves the device with its comments and drafts (a card never created keeps its unsent
 * comments for #50, `leaveComments`); the conflicts they were held on join `held`.
 */
export function purgeCard(tx: Tx, cardId: string, held: Set<string>): void {
  leaveComments(tx, cardId, held);
  const card = tx.raw('cards', cardId);
  if (card?.sync?.held) held.add(card.sync.held);
  for (const key of draftKeys(cardId)) tx.purge('drafts', key);
  tx.purge('cards', cardId);
}

/**
 * The column leaves the device with its cards (Deck deletes them with it), their comments and
 * drafts. A card deleted here whose server copy is in another column (moved here into this one)
 * stays: its own delete reaches the server copy.
 */
export function purgeColumn(tx: Tx, columnId: string, held: Set<string>): void {
  const elsewhere = (card: Row<Card>) => {
    const sync = card.sync as CardSync | undefined;
    return !!sync?.deleted && !!sync.remote && !!sync.base && sync.base.columnId !== columnId;
  };
  for (const [id, card] of [...tx.state().tables.cards]) if (card.data.columnId === columnId && !elsewhere(card)) purgeCard(tx, id, held);
  const column = tx.raw('columns', columnId);
  if (column?.sync?.held) held.add(column.sync.held);
  tx.purge('columns', columnId);
}

/**
 * A column the cloud no longer has, as Deck left it: gone with its cards, unless one of them has
 * unsent work (its own case decides it: the column stays until then).
 */
export function dropGoneColumn(tx: Tx, columnId: string, held: Set<string>): void {
  const tables = tx.state().tables;
  if ([...tables.cards].some(([id, card]) => card.data.columnId === columnId && cardPending(tables, id))) return;
  purgeColumn(tx, columnId, held);
}

/** Tag `from` replaced by `to` (none: removed) on the board's cards, in what they show and (`base`) in what the server has. */
export function replaceTag(tx: Tx, boardId: string, from: string, to: string | undefined, places: { data: boolean; base: boolean }): void {
  const swap = (ids: readonly string[]) => [...new Set(ids.flatMap((l) => (l === from ? (to ? [to] : []) : [l])))];
  for (const [id, card] of tx.state().tables.cards) {
    if (card.data.boardId !== boardId) continue;
    const sync = card.sync as CardSync | undefined;
    const inData = places.data && card.data.labelIds.includes(from);
    const inBase = places.base && !!sync?.base?.labelIds.includes(from);
    if (!inData && !inBase) continue;
    const data: Card = inData ? { ...card.data, labelIds: swap(card.data.labelIds) } : card.data;
    const next = inBase ? { ...sync!, base: { ...sync!.base!, labelIds: swap(sync!.base!.labelIds) } } : card.sync;
    tx.putRow('cards', id, { data, sync: next, origin: card.origin });
  }
}

/** The tag leaves the device and its cards (the server dropped it from them too). */
export function purgeLabel(tx: Tx, boardId: string, labelId: string, held: Set<string>): void {
  replaceTag(tx, boardId, labelId, undefined, { data: true, base: true });
  const label = tx.raw('labels', labelId);
  if (label?.sync?.held) held.add(label.sync.held);
  tx.purge('labels', labelId);
}

// -- resolutions -----------------------------------------------------------------------------------

/** The `board:<id>` resolver: applies a choice on a column or tag conflict to the rows (sent by a later pass). */
export async function resolveContent(ctx: EngineContext, conflict: Conflict, resolution: Resolution): Promise<void> {
  const boardId = conflict.owner.kind === 'board' ? conflict.owner.id : '';
  const board = ctx.store.getState().tables.boards.get(boardId);
  if ((board?.sync as BoardSync | undefined)?.backend !== ctx.backendId) return; // the board is gone or kept on the device
  const unsupported = () => new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
  const table = tableOf(conflict.object.type);
  if (!table) throw unsupported();
  const id = conflict.object.key;
  const row = namedRow(ctx.store.getState().tables, table, id);
  if (!row?.sync || row.sync.backend !== ctx.backendId) return; // the row is gone: nothing left to decide
  const chosen = resolution.kind === 'option' ? resolution.option : undefined;
  if (chosen !== undefined && !conflict.options?.some((o) => o.id === chosen)) throw unsupported();
  const held = new Set<string>();
  switch (conflict.kind) {
    case 'fields':
      if (resolution.kind !== 'fields') throw unsupported();
      ctx.write((tx) => chooseFields(tx, table, id, conflict, resolution.choices));
      return;
    case 'editedDeleted':
      if (chosen === 'recreate') ctx.write((tx) => recreateRow(tx, boardId, table, id));
      else if (chosen === 'accept') ctx.write((tx) => acceptGone(tx, boardId, table, id, held));
      else throw unsupported();
      break;
    case 'containerDeleteChanged':
      if (table !== 'columns') throw unsupported();
      if (chosen === 'delete') ctx.write((tx) => deleteAnyway(tx, id));
      else if (chosen === 'keep') ctx.write((tx) => keepColumn(tx, boardId, id));
      else throw unsupported();
      break;
    default:
      throw unsupported();
  }
  held.delete(conflict.id); // the resolve removes it
  await dropHeld(ctx, held);
}

/** Each field takes its choice: mine stays, cloud takes the base (the cloud as last read). The hold ends. */
function chooseFields(tx: Tx, table: NamedTable, id: string, conflict: Conflict, choices: Record<string, 'mine' | 'cloud'>): void {
  const row = rawNamed(tx, table, id);
  const sync = syncOf(row);
  if (!row || !sync) return;
  const data = { ...row.data } as Column & Label;
  for (const f of conflict.fields ?? []) {
    if (choices[f.field] !== 'cloud') continue;
    const base = sync.base as Partial<Record<string, unknown>> | undefined;
    (data as unknown as Record<string, unknown>)[f.field] = base && f.field in base ? base[f.field] : f.cloud;
  }
  const next = { data, sync: sync.held === conflict.id ? without(sync, 'held') : sync, origin: row.origin };
  if (table === 'columns') tx.putRow('columns', id, next as Row<Column>);
  else tx.putRow('labels', id, next as Row<Label>);
}

/**
 * Recreate Column or Recreate Tag: the row becomes a create with my name (the next pass sends
 * it). The cloud dropped a deleted tag from its cards: those carrying it here send it again.
 */
function recreateRow(tx: Tx, boardId: string, table: NamedTable, id: string): void {
  const row = rawNamed(tx, table, id);
  if (!row?.sync) return;
  tx.setSync(table, id, { backend: row.sync.backend });
  if (table === 'labels') replaceTag(tx, boardId, id, undefined, { data: false, base: true });
}

/** Accept Deletion: a tag leaves with its assignments; a column takes its name back and goes as Deck left it. */
function acceptGone(tx: Tx, boardId: string, table: NamedTable, id: string, held: Set<string>): void {
  if (table === 'labels') {
    purgeLabel(tx, boardId, id, held);
    return;
  }
  const row = tx.raw('columns', id);
  const sync = row?.sync as ColumnSync | undefined;
  if (!row || !sync?.base) return;
  tx.putRow('columns', id, { data: { ...row.data, title: sync.base.title }, sync: without(sync, 'held'), origin: row.origin });
  dropGoneColumn(tx, id, held);
}

/** Delete Anyway (#44): the delete goes out unchecked. */
function deleteAnyway(tx: Tx, id: string): void {
  const row = tx.raw('columns', id);
  if (row?.sync) tx.setSync('columns', id, { ...without(row.sync as ColumnSync, 'held'), force: true } as ColumnSync);
}

/** Keep Column (#44): the column and its cards are back, nothing is deleted. */
function keepColumn(tx: Tx, boardId: string, id: string): void {
  const row = tx.raw('columns', id);
  if (!row?.sync) return;
  tx.setSync('columns', id, without(row.sync as ColumnSync, 'deleted', 'held', 'force'));
  const contents = contentsOf(tx.state().tables, boardId);
  restoreCards(tx, contents.cards.filter(([, card]) => card.data.columnId === id), contents.comments);
}
