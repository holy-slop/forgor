import { needsCopy, type Card, type FieldConflict } from '../../model';
import { outcomeOf } from '../backends/outcome';
import type { BoardContents, BoardsBackend, RemoteCard } from '../backends/types';
import { mergeCard } from '../deck/merge';
import { byOrder } from '../deck/order';
import { errorCategory } from '../errorText';
import type { Row, Tables, Tx } from '../store/types';
import type { Conflict, ConflictOption, Resolution } from '../sync/conflicts';
import { copyNotice } from '../taskConflicts';
import { contentId, ownerOf, purgeCard, type BoardRun } from './boardHolds';
import {
  ACCEPT, addCopy, baseOf, cardObject, cardRow, cloudFields, fieldKey, fieldsOf, holdMissing, idsOf, KEEP_ARCHIVED, lastKnown, liveColumn, moving,
  ownCards, readFresh, reconcileCards, remoteOf, RESTORE, shown, UNARCHIVE, withFields, type Ids,
} from './cards';
import { commonRun } from './columns';
import { DISCARD } from './containers';
import { contentsOf, dropHeld, failed, fieldsDirty, readBoardAgain, sendable } from './contentRows';
import { endsPass, without, type BoardSync, type CardBase, type CardSync, type ColumnSync, type ConflictRecord, type EngineContext } from './types';

/**
 * Card moves in the cards step (docs/conflicts.md #37, #38, #41): a card whose column or order
 * differs from its base is moving. Its move goes out before its other writes, over a fresh read:
 * - its column has no server copy yet (a create here), or is held or refused: it waits;
 * - its column is gone in the cloud: `containerGone` (#41), Recreate Column or Discard (a create
 *   into such a column asks too);
 * - the cloud moved it to a third column: `moveClash` (#37), Move to or Keep in. Until the choice
 *   every read folds the cloud's card into the row (`fold`): nothing is copied, written or noticed;
 * - else its index is taken in the target as the cloud has it, local order winning (#38): there
 *   already, nothing is sent; else Deck's reorder, then the board is read again (Deck renumbers the
 *   target). Moving never sends `done`: the server's (a done column sets or clears it) merges by
 *   the done rule.
 * A move here renumbers the target's other cards. Those whose order among the others didn't change
 * (`renumbered`) are never sent; they take the cloud's place once no move into their column waits.
 */

type Entry = [string, Row<Card>];

const RECREATE: ConflictOption = { id: 'recreate', label: 'Recreate Column' };
const clashOptions = (mine: string, cloud: string): ConflictOption[] => [{ id: 'mine', label: `Move to ${mine}` }, { id: 'cloud', label: `Keep in ${cloud}` }];

const syncOf = (row: Row<Card> | undefined) => row?.sync as CardSync | undefined;
const columnName = (tables: Tables, id: string) => tables.columns.get(id)?.data.title ?? '';
const sorted = (entries: readonly Entry[], order: (row: Row<Card>) => number) =>
  [...entries].sort((a, b) => byOrder({ id: a[0], order: order(a[1]) }, { id: b[0], order: order(b[1]) }));

/** The cloud's cards in a stack, in its order. */
function cardsIn(run: BoardRun, stack: number): RemoteCard[] {
  return run.contents.cards.filter((c) => c.ref.stackId === stack).sort((a, b) => a.card.order - b.card.order || a.ref.cardId - b.ref.cardId);
}

/** The board's live card rows of this backend in a column, in its order here. */
function columnCards(ctx: EngineContext, tables: Tables, boardId: string, columnId: string): Entry[] {
  return sorted(ownCards(ctx, tables, boardId).filter(([, row]) => !row.sync?.deleted && row.data.columnId === columnId), (row) => row.data.order);
}

/** A move into the column waits: it has no server copy yet (a create here), or its own conflict or refusal decides it first. */
function columnWaits(tables: Tables, columnId: string): boolean {
  const column = tables.columns.get(columnId);
  const sync = column?.sync as ColumnSync | undefined;
  return !column || !!sync?.deleted || !sync?.remote || !!sync.held || !!sync.refused;
}

/** The column has a server copy the read doesn't list: the cloud deleted it. */
function columnGone(tables: Tables, run: BoardRun, columnId: string): boolean {
  const remote = (tables.columns.get(columnId)?.sync as ColumnSync | undefined)?.remote;
  return !!remote && !run.contents.columns.some((c) => c.id === remote.id);
}

// -- layout (#38) ----------------------------------------------------------------------------------

/**
 * The board's moving cards: `placed` were moved here (into another column, or out of the longest
 * run their column's cards keep from the base order to the order here); `renumbered` only took a
 * new order as a move made room, and are never sent.
 */
interface Layout {
  placed: Set<string>;
  renumbered: Set<string>;
}

function layoutOf(ctx: EngineContext, tables: Tables, boardId: string): Layout {
  const rows = ownCards(ctx, tables, boardId).filter(([, row]) => !row.sync?.deleted && !!syncOf(row)?.remote && !!syncOf(row)?.base);
  const stay = new Map<string, Entry[]>();
  for (const entry of rows) {
    const base = syncOf(entry[1])!.base!;
    if (entry[1].data.columnId === base.columnId) stay.set(base.columnId, [...(stay.get(base.columnId) ?? []), entry]);
  }
  const kept = new Set<string>();
  for (const entries of stay.values()) {
    const ids = (order: (row: Row<Card>) => number) => sorted(entries, order).map(([id]) => id);
    for (const id of commonRun(ids((row) => syncOf(row)!.base!.order), ids((row) => row.data.order))) kept.add(id);
  }
  const layout: Layout = { placed: new Set(), renumbered: new Set() };
  for (const [id, row] of rows) {
    if (!moving(row)) continue;
    if (row.data.columnId === syncOf(row)!.base!.columnId && kept.has(id)) layout.renumbered.add(id);
    else layout.placed.add(id);
  }
  return layout;
}

/**
 * The columns a placed card goes into, and those where a card created here sits before a card the
 * cloud has: it is posted at the end and then moved (`landed`), so until then a read keeps it
 * between the same cards and the cards its creation renumbered keep their order.
 */
function targets(ctx: EngineContext, tables: Tables, boardId: string, layout: Layout): Set<string> {
  const into = new Set([...layout.placed].map((id) => tables.cards.get(id)!.data.columnId));
  for (const [, row] of ownCards(ctx, tables, boardId)) {
    if (!syncOf(row)?.remote && !row.sync?.deleted && !lastKnown(ctx, tables, row)) into.add(row.data.columnId);
  }
  return into;
}

/**
 * For the read's check (`dueRead`): a card whose only change is its place and whose move waits
 * (for its column's create or conflict; a renumbered card for the moves into its column) needs no
 * read of its board.
 */
export function moveWaits(ctx: EngineContext, tables: Tables, boardId: string): (id: string, row: Row<Card>) => boolean {
  const layout = layoutOf(ctx, tables, boardId);
  const into = targets(ctx, tables, boardId, layout);
  return (id, row) => {
    if (row.sync?.deleted || !moving(row) || fieldsDirty(row)) return false;
    return layout.renumbered.has(id) ? into.has(row.data.columnId) : columnWaits(tables, row.data.columnId);
  };
}

// -- reads -----------------------------------------------------------------------------------------

/** Where the moving cards (and creates) sit among the others of their columns, per column, before a read. */
export type Places = Map<string, string[]>;

/**
 * First in a read's transaction: a card the read lacks (deleted or archived in the cloud) whose
 * only move is a new order in its column drops it (an order means nothing there; its read decides
 * the card). Returns where the moving cards sit here (`afterRead` keeps them there).
 */
export function beforeRead(ctx: EngineContext, tx: Tx, run: BoardRun): Places {
  const listed = new Set(run.contents.cards.map((c) => c.ref.cardId));
  for (const [id, row] of ownCards(ctx, tx.state().tables, run.boardId)) {
    const sync = syncOf(row);
    if (!sync?.remote || !sync.base || sync.deleted || sync.held || listed.has(sync.remote.id)) continue;
    if (row.data.columnId === sync.base.columnId && row.data.order !== sync.base.order) {
      tx.putRow('cards', id, { data: { ...row.data, order: sync.base.order }, sync: row.sync, origin: row.origin });
    }
  }
  const tables = tx.state().tables;
  const places: Places = new Map();
  for (const columnId of targets(ctx, tables, run.boardId, layoutOf(ctx, tables, run.boardId))) {
    places.set(columnId, columnCards(ctx, tables, run.boardId, columnId).map(([id]) => id));
  }
  return places;
}

/**
 * Last in a read's transaction, after the card rows were reconciled: a card held on its
 * `moveClash` folds the cloud's card in; a moving card the read has where it is here (the cloud
 * made the same move, or a move's answer was lost) arrives; a card held on a gone column (#41)
 * whose column is back, or being created again, goes on (its conflict joins `held`). The moving
 * cards and creates keep their place among the others (`places`), whose orders the read changed.
 */
export function afterRead(ctx: EngineContext, tx: Tx, run: BoardRun, held: Set<string>, places: Places): void {
  const ids = idsOf(ctx, tx.state().tables, run);
  const read = new Map(run.contents.cards.map((c) => [c.ref.cardId, c]));
  for (const [id] of ownCards(ctx, tx.state().tables, run.boardId)) {
    const row = tx.raw('cards', id);
    const sync = syncOf(row);
    if (!row || !sync || sync.deleted) continue;
    if (sync.held === contentId(run.boardId, id, 'containerGone')) {
      if (!columnGone(tx.state().tables, run, row.data.columnId)) {
        held.add(sync.held);
        tx.setSync('cards', id, without(sync, 'held'));
      }
      continue;
    }
    const cloud = sync.remote && read.get(sync.remote.id);
    if (!cloud || !sync.base) continue;
    if (sync.held === contentId(run.boardId, id, 'moveClash')) {
      if (liveColumn(tx, ids, cloud.ref.stackId) !== undefined) fold(tx, ids, id, cloud);
      continue;
    }
    if (sync.held || sync.refused || !moving(row)) continue;
    if (liveColumn(tx, ids, cloud.ref.stackId) === row.data.columnId && cloud.card.order === row.data.order) arrive(tx, ids, id, cloud);
  }
  keepPlaces(tx, places);
}

/**
 * The cards still moving (and creates) in each column keep their place among the others there,
 * whose orders a read may have changed: each run of them goes between the others before and after
 * it (by fractions of an order: local orders are never sent, only a move's index).
 */
function keepPlaces(tx: Tx, places: Places): void {
  const settled = (row: Row<Card> | undefined) => !!row && !!syncOf(row)?.remote && !moving(row);
  for (const [columnId, ids] of places) {
    const rows = ids.map((id) => [id, tx.raw('cards', id)] as const).filter(([, row]) => !!row && !row.sync?.deleted && row.data.columnId === columnId);
    let start = 0;
    while (start < rows.length) {
      if (settled(rows[start][1])) {
        start++;
        continue;
      }
      let end = start;
      while (end < rows.length && !settled(rows[end][1])) end++;
      const lo = start > 0 ? rows[start - 1][1]!.data.order : undefined;
      const hi = end < rows.length ? rows[end][1]!.data.order : undefined;
      const count = end - start;
      for (let i = 0; i < count; i++) {
        const [id, row] = rows[start + i];
        let order = row!.data.order;
        if (lo !== undefined && hi !== undefined && hi > lo) order = lo + ((hi - lo) * (i + 1)) / (count + 1);
        else if (lo !== undefined) order = lo + i + 1;
        else if (hi !== undefined) order = hi - (count - i);
        if (order !== row!.data.order) tx.putRow('cards', id, { data: { ...row!.data, order }, sync: row!.sync, origin: row!.origin });
      }
      start = end;
    }
  }
}

/**
 * The cloud's card folded into a row waiting on its `moveClash` (#37): its server copy and base
 * become the cloud's (the cloud's column; the row stays where it is here), the cloud's other
 * changes merge in, and fields changed on both sides keep mine in `folded` with the value both
 * sides changed from. A field folded before is merged from that value again, so its clash takes the
 * cloud's newer value (or ends). Nothing is copied, held or written before the choice.
 */
function fold(tx: Tx, ids: Ids, id: string, cloud: RemoteCard): void {
  const row = tx.raw('cards', id)!;
  const sync = syncOf(row)!;
  const from = foldedBase(sync.base!, sync.folded ?? []);
  const { value, conflicts } = mergeCard(fieldsOf(from, ids), fieldsOf(row.data, ids), cloudFields(cloud));
  const base = baseOf(cloud, liveColumn(tx, ids, cloud.ref.stackId)!, ids, row.data);
  const rest = without(sync, 'folded', 'attempts');
  const next: CardSync = conflicts.length ? { ...rest, remote: remoteOf(cloud), base, folded: conflicts } : { ...rest, remote: remoteOf(cloud), base };
  const after: Row<Card> = { data: { ...row.data, ...shown(value, ids, row.data) }, sync: next, origin: cloud.origin };
  if (JSON.stringify(after) !== JSON.stringify(row)) tx.putRow('cards', id, after);
}

/** `base` with each folded field at the value both sides changed from. */
function foldedBase(base: CardBase, folded: readonly FieldConflict[]): CardBase {
  const next = { ...base } as Record<string, unknown>;
  for (const f of folded) next[fieldKey(f.field)] = f.base;
  return next as unknown as CardBase;
}

/**
 * The card is where the cloud has it (`cloud`, in a live column): its place and server copy
 * become the cloud's, and its fields too unless edited here (its update merges those over a fresh
 * read; a done column's `done` by the done rule).
 */
function arrive(tx: Tx, ids: Ids, id: string, cloud: RemoteCard): void {
  const row = tx.raw('cards', id);
  const sync = syncOf(row);
  const columnId = liveColumn(tx, ids, cloud.ref.stackId);
  if (!row || !sync?.base || columnId === undefined) return;
  const place = { columnId, order: cloud.card.order };
  const edited = fieldsDirty(row);
  const base: CardBase = edited ? { ...sync.base, ...place } : baseOf(cloud, columnId, ids, row.data);
  const data: Card = edited ? { ...row.data, ...place } : { ...withFields(row.data, base), ...place };
  tx.putRow('cards', id, { data, sync: { ...sync, remote: remoteOf(cloud), base }, origin: edited ? row.origin : cloud.origin });
}

// -- pushing ---------------------------------------------------------------------------------------

/**
 * The board's moves, before its other card writes: #41 for creates whose column the cloud deleted,
 * then each card placed here (by its column's order, then its own), then the renumbered cards of
 * columns no move waits for take the cloud's place. False: a failure stops the board's push.
 */
export async function pushMoves(ctx: EngineContext, backend: BoardsBackend, run: BoardRun): Promise<boolean> {
  await decideOrphans(ctx, run);
  await askGoneCreates(ctx, run);
  const tables = ctx.store.getState().tables;
  // Which cards were moved here is decided once, from the base orders before any move lands.
  const order = (id: string) => {
    const row = tables.cards.get(id)!;
    return [tables.columns.get(row.data.columnId)?.data.order ?? 0, row.data.order] as const;
  };
  const layout = layoutOf(ctx, tables, run.boardId);
  const placed = [...layout.placed].sort((a, b) => {
    const [ca, oa] = order(a);
    const [cb, ob] = order(b);
    return ca - cb || byOrder({ id: a, order: oa }, { id: b, order: ob });
  });
  for (const id of placed) if (!(await sendMove(ctx, backend, run, id))) return false;
  settleRenumbered(ctx, run, layout);
  return true;
}

/**
 * Folded fields whose `moveClash` is gone without a choice (its record lost: the hold was released)
 * are decided as if the card stays where it is here, before anything of the card is sent. One that
 * can't be decided now (its conflict not stored) waits this pass.
 */
async function decideOrphans(ctx: EngineContext, run: BoardRun): Promise<void> {
  for (const [id, row] of ownCards(ctx, ctx.store.getState().tables, run.boardId)) {
    if (!syncOf(row)?.folded || row.sync?.held || row.sync?.deleted) continue;
    try {
      await chooseMove(ctx, run.boardId, id, contentId(run.boardId, id, 'moveClash'), 'mine');
    } catch (error) {
      ctx.log(`sync: card conflict not stored: ${errorCategory(error)}`);
      run.waiting.add(id);
    }
  }
}

/** #41 for creates (copies and restored cards too) whose column the cloud deleted. */
async function askGoneCreates(ctx: EngineContext, run: BoardRun): Promise<void> {
  const tables = ctx.store.getState().tables;
  for (const [id, row] of ownCards(ctx, tables, run.boardId)) {
    if (syncOf(row)?.remote || row.sync?.deleted || !sendable(run.waiting, id, row) || !row.data.title.trim()) continue;
    const column = tables.columns.get(row.data.columnId)?.sync as ColumnSync | undefined;
    if (column?.held || column?.refused || column?.deleted || !columnGone(tables, run, row.data.columnId)) continue;
    await holdGone(ctx, run, id);
  }
}

/**
 * The renumbered cards of the pass's `layout`, in columns no move goes into any more (its placed
 * cards all landed), take the cloud's place (where the cloud moved one is its column now: only its
 * order changed here, #38). One the read lacks goes back to its base place (its read decides it).
 */
function settleRenumbered(ctx: EngineContext, run: BoardRun, layout: Layout): void {
  const tables = ctx.store.getState().tables;
  const live = (id: string) => {
    const row = tables.cards.get(id);
    return row && !row.sync?.deleted && moving(row) ? row : undefined;
  };
  const into = targets(ctx, tables, run.boardId, { placed: new Set([...layout.placed].filter((id) => !!live(id))), renumbered: new Set() });
  const due = [...layout.renumbered].filter((id) => {
    const row = live(id);
    return !!row && sendable(run.waiting, id, row) && !into.has(row.data.columnId);
  });
  if (!due.length) return;
  ctx.write((tx) => {
    const ids = idsOf(ctx, tx.state().tables, run);
    for (const id of due) {
      const row = tx.raw('cards', id);
      const sync = syncOf(row);
      if (!row || !sync?.remote || !sync.base || !moving(row)) continue;
      const cloud = run.contents.cards.find((c) => c.ref.cardId === sync.remote!.id);
      if (cloud && liveColumn(tx, ids, cloud.ref.stackId) !== undefined) arrive(tx, ids, id, cloud);
      else tx.putRow('cards', id, { data: { ...row.data, columnId: sync.base.columnId, order: sync.base.order }, sync: row.sync, origin: row.origin });
    }
  });
}

/** Keeps the run's read current with a card read since. */
function keepRead(run: BoardRun, card: RemoteCard): void {
  const at = run.contents.cards.findIndex((c) => c.ref.cardId === card.ref.cardId);
  if (at >= 0) run.contents.cards[at] = card;
  else run.contents.cards.push(card);
}

/**
 * One card's move, over a fresh read of it. Gone: #40; archived: #39 (Unarchive and Apply, or an
 * archive here too: its update goes first). Its column gone in the cloud: #41. Where the cloud
 * moved it to a third column: #37 (only its order changed here: the cloud's column stands). Else
 * the reorder at its index, unless it is there already.
 */
async function sendMove(ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string): Promise<boolean> {
  const row = cardRow(ctx, id);
  const sync = syncOf(row);
  if (!row || !sync?.remote || !sync.base || sync.deleted || !sendable(run.waiting, id, row) || !moving(row)) return true;
  const target = row.data.columnId;
  if (columnWaits(ctx.store.getState().tables, target)) return true;
  const fresh = await readFresh(ctx, backend, run, id, sync.remote);
  if (typeof fresh === 'boolean') return fresh;
  if (fresh === 'gone') {
    await holdMissing(ctx, run, id, [RESTORE, ACCEPT]);
    return true;
  }
  if (fresh === 'archived') {
    const now = cardRow(ctx, id);
    if (now && !now.data.archived && !syncOf(now)?.base?.archived) await holdMissing(ctx, run, id, [UNARCHIVE, KEEP_ARCHIVED]);
    return true;
  }
  keepRead(run, fresh.card);
  const tables = ctx.store.getState().tables;
  const now = tables.cards.get(id);
  const nowSync = syncOf(now);
  // Changed while it was read: the next pass decides.
  if (!now || !nowSync?.base || nowSync.deleted || nowSync.held || !moving(now) || now.data.columnId !== target || columnWaits(tables, target)) return true;
  const stack = (tables.columns.get(target)!.sync as ColumnSync).remote!.id;
  if (!run.contents.columns.some((c) => c.id === stack)) {
    await holdGone(ctx, run, id);
    return true;
  }
  const ids = idsOf(ctx, tables, run);
  const from = ids.stack.get(nowSync.base.columnId) ?? nowSync.remote!.column;
  const at = fresh.card.ref.stackId;
  if (at !== from && at !== stack) {
    const there = ids.column.get(at);
    if (there === undefined || !tables.columns.get(there) || tables.columns.get(there)!.sync?.deleted) return true; // into a column deleted here: its delete asks first (#44)
    if (now.data.columnId === nowSync.base.columnId) ctx.write((tx) => arrive(tx, idsOf(ctx, tx.state().tables, run), id, fresh.card));
    else await holdClash(ctx, run, id, fresh.card);
    return true;
  }
  const index = indexIn(ctx, tables, run, id, stack);
  if (at === stack && cardsIn(run, stack).findIndex((c) => c.ref.cardId === fresh.card.ref.cardId) === index) {
    ctx.write((tx) => arrive(tx, idsOf(ctx, tx.state().tables, run), id, fresh.card));
    return true;
  }
  await ctx.stored();
  const result = await backend.moveCard(fresh.read.ref, { columnId: stack, index });
  if (!result.ok) return result.outcome === 'gone' ? movedGone(ctx, backend, run, id, stack) : failed(ctx, 'cards', id, result, 'move');
  return reread(ctx, backend, run, id, stack);
}

/**
 * Where the card goes in the target as the cloud has it (#38): the cloud's order for the others,
 * the card after its nearest card here that the cloud has there (first or last when it is so here).
 */
function indexIn(ctx: EngineContext, tables: Tables, run: BoardRun, id: string, stack: number): number {
  const own = syncOf(tables.cards.get(id))!.remote!.id;
  const others = cardsIn(run, stack).filter((c) => c.ref.cardId !== own);
  const position = new Map(others.map((c, i) => [c.ref.cardId, i]));
  const here = columnCards(ctx, tables, run.boardId, tables.cards.get(id)!.data.columnId);
  const at = here.findIndex(([cid]) => cid === id);
  const known = ([, row]: Entry) => position.has(syncOf(row)?.remote?.id ?? Number.NaN);
  const before = here.slice(0, at).reverse().find(known);
  if (!before) return 0;
  if (!here.slice(at + 1).some(known)) return others.length;
  return position.get(syncOf(before[1])!.remote!.id)! + 1;
}

/** The board read again into the run (after a move: Deck renumbered the target). Undefined: the read failed or the board is gone. */
async function readAgain(ctx: EngineContext, backend: BoardsBackend, run: BoardRun): Promise<BoardContents | undefined> {
  let contents: BoardContents | 'gone';
  try {
    contents = await backend.readContents(run.ref);
  } catch (error) {
    const outcome = outcomeOf(error);
    ctx.log(`sync: board read failed: ${errorCategory(error)}`);
    if (endsPass(outcome)) throw error;
    if (outcome !== 'gone') ctx.stall();
    return undefined;
  }
  if (contents === 'gone') return undefined;
  run.contents.cards.splice(0, run.contents.cards.length, ...contents.cards);
  run.contents.columns.splice(0, run.contents.columns.length, ...contents.columns);
  return contents;
}

/** After a reorder: the board read again; the card is where it was sent, the others follow the read. */
async function reread(ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string, stack: number): Promise<boolean> {
  const contents = await readAgain(ctx, backend, run);
  if (!contents) return false;
  const held = new Set<string>();
  ctx.write((tx) => {
    const places = beforeRead(ctx, tx, run);
    const remote = syncOf(tx.raw('cards', id))?.remote;
    const cloud = remote && contents.cards.find((c) => c.ref.cardId === remote.id);
    if (cloud && cloud.ref.stackId === stack) arrive(tx, idsOf(ctx, tx.state().tables, run), id, cloud);
    reconcileCards(ctx, tx, run, held);
    afterRead(ctx, tx, run, held, places);
  });
  await dropHeld(ctx, held);
  return true;
}

/** Deck answered `gone`: the target column (#41), or else the card (#40, #39 by its read), went meanwhile. */
async function movedGone(ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string, stack: number): Promise<boolean> {
  const contents = await readAgain(ctx, backend, run);
  if (!contents) return false;
  if (!contents.columns.some((c) => c.id === stack)) {
    await holdGone(ctx, run, id);
    return true;
  }
  const remote = syncOf(cardRow(ctx, id))?.remote;
  if (!remote) return true;
  const fresh = await readFresh(ctx, backend, run, id, remote);
  if (fresh === 'gone') await holdMissing(ctx, run, id, [RESTORE, ACCEPT]);
  else if (fresh === 'archived') await holdMissing(ctx, run, id, [UNARCHIVE, KEEP_ARCHIVED]);
  return typeof fresh === 'boolean' ? fresh : true;
}

// -- holds -----------------------------------------------------------------------------------------

/** #41: moved or created here into a column the cloud deleted. Not held: it waits this pass. */
async function holdGone(ctx: EngineContext, run: BoardRun, id: string): Promise<void> {
  const tables = ctx.store.getState().tables;
  const row = tables.cards.get(id);
  if (!row) return;
  const target = row.data.columnId;
  const conflict: ConflictRecord = {
    id: contentId(run.boardId, id, 'containerGone'), owner: ownerOf(run.boardId), object: cardObject(tables, run.boardId, id, row.data),
    kind: 'containerGone', options: [RECREATE, DISCARD], detail: { texts: [row.data.title].filter((t) => t.trim()) },
  };
  const held = await ctx.hold('cards', id, conflict, (tx) => {
    const now = tx.raw('cards', id);
    return !!now && !now.sync?.deleted && now.data.columnId === target && (!now.sync?.held || now.sync.held === conflict.id);
  });
  if (!held) run.waiting.add(id);
}

/**
 * #37: moved here, moved to another column in the cloud. The conflict is recorded first; then the
 * row folds the cloud's card in (`fold`) and is held: "mine" moves it from where the cloud put it.
 */
async function holdClash(ctx: EngineContext, run: BoardRun, id: string, cloud: RemoteCard): Promise<void> {
  const tables = ctx.store.getState().tables;
  const row = tables.cards.get(id)!;
  const target = row.data.columnId;
  const there = idsOf(ctx, tables, run).column.get(cloud.ref.stackId)!;
  const conflict: ConflictRecord = {
    id: contentId(run.boardId, id, 'moveClash'), owner: ownerOf(run.boardId), object: cardObject(tables, run.boardId, id, row.data), kind: 'moveClash',
    options: clashOptions(columnName(tables, target), columnName(tables, there)),
  };
  const held = await ctx.hold('cards', id, conflict, (tx) => {
    const now = tx.raw('cards', id);
    const sync = syncOf(now);
    if (!now || !sync?.base || !sync.remote || sync.deleted || now.data.columnId !== target || (sync.held && sync.held !== conflict.id)) return false;
    const ids = idsOf(ctx, tx.state().tables, run);
    if (liveColumn(tx, ids, cloud.ref.stackId) === undefined) return false;
    fold(tx, ids, id, cloud);
    return true;
  });
  if (!held) run.waiting.add(id);
}

/**
 * The cards held on their `moveClash` with the options as the columns are named now: "Move to" the
 * card's column here, "Keep in" the cloud's (its base). Never throws.
 */
export async function reviewMoves(ctx: EngineContext, boardId: string): Promise<void> {
  const tables = ctx.store.getState().tables;
  for (const [id, row] of ownCards(ctx, tables, boardId)) {
    const cid = contentId(boardId, id, 'moveClash');
    const base = syncOf(row)?.base;
    if (row.sync?.held !== cid || !base) continue;
    const current = ctx.center.getSnapshot().conflicts.find((c) => c.id === cid);
    const options = clashOptions(columnName(tables, row.data.columnId), columnName(tables, base.columnId));
    if (!current || JSON.stringify(options) === JSON.stringify(current.options)) continue;
    try {
      await ctx.center.update(cid, { options });
    } catch (error) {
      ctx.log(`sync: card conflict not stored: ${errorCategory(error)}`);
    }
  }
}

// -- resolutions -----------------------------------------------------------------------------------

/** The `board:<id>` resolver's part for a card's `moveClash` (#37) and `containerGone` (#41). */
export async function resolveCardMove(ctx: EngineContext, conflict: Conflict, resolution: Resolution): Promise<void> {
  const boardId = conflict.owner.kind === 'board' ? conflict.owner.id : '';
  const board = ctx.store.getState().tables.boards.get(boardId);
  if ((board?.sync as BoardSync | undefined)?.backend !== ctx.backendId) return; // the board is gone or kept on the device
  const id = conflict.object.key;
  const row = cardRow(ctx, id);
  if (!row?.sync || row.sync.backend !== ctx.backendId) return; // the card is gone: nothing left to decide
  const chosen = resolution.kind === 'option' ? resolution.option : undefined;
  const unsupported = () => new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
  if (chosen === undefined || !conflict.options?.some((o) => o.id === chosen)) throw unsupported();
  if (conflict.kind === 'moveClash' && (chosen === 'mine' || chosen === 'cloud')) return chooseMove(ctx, boardId, id, conflict.id, chosen);
  if (conflict.kind !== 'containerGone' || (chosen !== 'recreate' && chosen !== 'discard')) throw unsupported();
  const held = new Set<string>();
  ctx.write((tx) => (chosen === 'recreate' ? recreateColumn(tx, boardId, id, held) : discardMove(tx, boardId, id, held)));
  held.delete(conflict.id); // the resolve removes it
  await dropHeld(ctx, held);
}

/**
 * A `moveClash` choice, in one transaction that ends the hold. Only the place is chosen: `mine`
 * stays in its column here (the next pass moves it from the cloud's column, its base), `cloud`
 * goes to the cloud's column and place. The folded fields are then decided as any merge, where the
 * card ends: a complex clash keeps both (decision 13: the copy at the end of that column), one
 * scalar field asks in the card's `fields` conflict (recorded first). A card deleted here meanwhile
 * has nothing left to decide: its folded fields go with it (no copy, no question).
 */
async function chooseMove(ctx: EngineContext, boardId: string, id: string, clashId: string, chosen: 'mine' | 'cloud'): Promise<void> {
  const tables = ctx.store.getState().tables;
  const row = tables.cards.get(id)!;
  const sync = syncOf(row)!;
  const folded = sync.deleted ? [] : sync.folded ?? [];
  const fieldsId = contentId(boardId, id, 'fields');
  const ask = !!sync.base && folded.length > 0 && !needsCopy(folded);
  if (ask) {
    const base = sync.base!;
    const columnId = chosen === 'cloud' ? base.columnId : row.data.columnId;
    const data = row.data as unknown as Record<string, unknown>;
    await ctx.record({
      id: fieldsId, owner: ownerOf(boardId), object: cardObject(tables, boardId, id, { ...row.data, columnId }), kind: 'fields',
      fields: folded.map((f) => ({ ...f, mine: data[fieldKey(f.field)], cloud: base[fieldKey(f.field)] })),
    });
  }
  let notice: string | undefined;
  let asked = false;
  try {
    ctx.write((tx) => {
      const now = tx.raw('cards', id);
      const nowSync = syncOf(now);
      if (!now || !nowSync) return;
      const base = nowSync.base;
      let data: Card = chosen === 'cloud' && base ? { ...now.data, columnId: base.columnId, order: base.order } : now.data;
      let next: CardSync = without(nowSync, 'folded');
      if (next.held === clashId) next = without(next, 'held');
      const fields = nowSync.deleted ? [] : nowSync.folded ?? [];
      if (base && fields.length && needsCopy(fields)) {
        const copy = addCopy(ctx, tx, data, data.columnId);
        const original = { ...data } as unknown as Record<string, unknown>;
        for (const f of fields) original[fieldKey(f.field)] = base[fieldKey(f.field)];
        data = original as unknown as Card;
        const title = fields.find((f) => f.field === 'title')?.base as string | undefined;
        notice = copyNotice(title || base.title || 'A card', copy.title);
      } else if (base && fields.length && ask) {
        // Held without `center.has(fieldsId)` (as `reown` checks for tasks, holds.ts): safe only while
        // no board sweep drops card conflicts between the record above and this write. Revisit
        // (check `center.has` here) if one is added.
        next = { ...next, held: fieldsId };
        asked = true;
      }
      tx.putRow('cards', id, { data, sync: next, origin: now.origin });
    });
  } catch (error) {
    if (ask) await ctx.center.drop(fieldsId).catch(() => undefined);
    throw error;
  }
  if (ask && !asked) await ctx.center.drop(fieldsId).catch(() => undefined);
  if (notice !== undefined) ctx.notice(boardId, notice);
}

/**
 * Recreate Column (#41): the column becomes a create with its name (the next pass sends it,
 * stamped, then the move); every card held on its absence goes on with it.
 */
function recreateColumn(tx: Tx, boardId: string, id: string, held: Set<string>): void {
  const row = tx.raw('cards', id);
  if (!row) return;
  const columnId = row.data.columnId;
  const column = tx.raw('columns', columnId);
  if (column?.sync && (column.sync as ColumnSync).remote) tx.setSync('columns', columnId, { backend: column.sync.backend });
  for (const [cid, card] of contentsOf(tx.state().tables, boardId).cards) {
    if (card.data.columnId !== columnId || card.sync?.held !== contentId(boardId, cid, 'containerGone')) continue;
    held.add(card.sync.held);
    tx.setSync('cards', cid, without(card.sync, 'held'));
  }
}

/**
 * Discard (#41): a moved card goes back to its column (its base: where the cloud has it), a create
 * leaves the device. The board is read again next pass, so the column the cloud deleted goes once
 * nothing needs it.
 */
function discardMove(tx: Tx, boardId: string, id: string, held: Set<string>): void {
  const row = tx.raw('cards', id);
  const sync = syncOf(row);
  if (!row || !sync) return;
  if (!sync.remote || !sync.base) purgeCard(tx, id, held);
  else tx.putRow('cards', id, { data: { ...row.data, columnId: sync.base.columnId, order: sync.base.order }, sync: without(sync, 'held'), origin: row.origin });
  readBoardAgain(tx, boardId);
}
