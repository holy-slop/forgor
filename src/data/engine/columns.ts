import type { Column } from '../../model';
import type { BoardsBackend, Outcome, RemoteColumn } from '../backends/types';
import { nextOrder } from '../deck/order';
import type { Row, SyncMeta, Tables, Tx } from '../store/types';
import { contentsOf, dropHeld } from './boards';
import {
  applyNamed, contentId, dropGoneColumn, holdDeleteChanged, planNamed, purgeColumn, renamed, type BoardRun, type ContentHold,
} from './boardHolds';
import { countAttempt, endsPass, passError, refuse, without, type CardSync, type ColumnSync, type EngineContext } from './types';

/**
 * Columns in the cards step (docs/conflicts.md #43, #44): a board's column rows reconciled with
 * its fresh read, then their creates, renames and order, and (after the cards) their deletes.
 */

const FALLBACK_MESSAGE = 'Something went wrong.';
/** Decision 8: a lost create is adopted from items made no earlier than its stamp less this (device vs server clock). */
const ADOPT_WINDOW_S = 900;

type Entry = [string, Row<Column>];
const syncOf = (row: Row<Column> | undefined) => row?.sync as ColumnSync | undefined;

/** The column as the server gave it, without its cards (they are rows of their own). */
function originOf(cloud: RemoteColumn): unknown {
  if (!cloud.origin || typeof cloud.origin !== 'object') return cloud.origin;
  const { cards: _cards, ...rest } = cloud.origin as { cards?: unknown };
  return rest;
}

/** The board's column rows of this backend (a row without sync is a create here), tombstones included, in table order. */
export function ownColumns(ctx: EngineContext, tables: Tables, boardId: string): Entry[] {
  return contentsOf(tables, boardId).columns.filter(([, row]) => !row.sync || row.sync.backend === ctx.backendId);
}

const byOrder = (key: (row: Row<Column>) => number) => (a: Entry, b: Entry) => key(a[1]) - key(b[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
const live = (rows: Entry[]) => rows.filter(([, row]) => !row.sync?.deleted);

// -- order (#43) -----------------------------------------------------------------------------------

/**
 * Where the columns are here, before a read changes them: the live rows in their local order, and
 * those whose place was set here (`placed`): rows the cloud has that moved relative to the others
 * (the fewest: outside the longest common run of the base order and the local one), and creates.
 * `arrange`: the board's order is to be rebuilt (a move, or a create placed before a known column).
 */
interface Layout {
  local: string[];
  placed: Set<string>;
  arrange: boolean;
}

function layoutOf(rows: Entry[]): Layout {
  const rowsLive = live(rows);
  const local = [...rowsLive].sort(byOrder((row) => row.data.order)).map(([id]) => id);
  const known = rowsLive.filter(([, row]) => syncOf(row)?.remote && syncOf(row)?.base);
  const baseSeq = [...known].sort(byOrder((row) => syncOf(row)!.base!.order)).map(([id]) => id);
  const knownIds = new Set(baseSeq);
  const kept = commonRun(baseSeq, local.filter((id) => knownIds.has(id)));
  const placed = new Set(local.filter((id) => !kept.has(id)));
  const lastKept = local.reduce((last, id, i) => (kept.has(id) ? i : last), -1);
  const arrange = [...placed].some((id) => knownIds.has(id) || local.indexOf(id) < lastKept);
  return { local, placed, arrange };
}

/** The longest common subsequence of two orders (ties keep the earlier item of `a`). */
function commonRun(a: string[], b: string[]): Set<string> {
  const n = a.length;
  const m = b.length;
  const len = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  }
  const kept = new Set<string>();
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) {
      kept.add(a[i]);
      i++;
      j++;
    } else if (len[i + 1][j] > len[i][j + 1]) i++;
    else j++;
  }
  return kept;
}

/**
 * Column order never conflicts (#43). Without a move here, the rows take the cloud's order (creates
 * after its columns). With one, the cloud's order is kept for the others and each placed row goes
 * between its neighbours here (first or last when it was), and the board is renumbered 0..n−1: the
 * push writes the orders that differ from the cloud's (each row's base).
 */
function arrange(tx: Tx, run: BoardRun, layout: Layout, matched: Map<string, RemoteColumn>): void {
  if (!layout.arrange) {
    let next = nextOrder(run.contents.columns);
    for (const id of layout.local) {
      const row = tx.raw('columns', id);
      if (!row || row.sync?.deleted) continue;
      const cloud = matched.get(id);
      if (cloud) setOrder(tx, id, cloud.order, cloud.order);
      else if (!syncOf(row)?.remote) setOrder(tx, id, next++);
    }
    return;
  }
  const result = [...matched].sort((a, b) => a[1].order - b[1].order || a[1].id - b[1].id).map(([id]) => id).filter((id) => !layout.placed.has(id));
  layout.local.forEach((id, i) => {
    if (!layout.placed.has(id)) return;
    const row = tx.raw('columns', id);
    if (!row || row.sync?.deleted || (syncOf(row)?.remote && !matched.has(id))) return;
    const pred = layout.local.slice(0, i).reverse().find((other) => result.includes(other));
    const succ = layout.local.slice(i + 1).find((other) => result.includes(other));
    if (pred === undefined) result.unshift(id);
    else if (succ === undefined) result.push(id);
    else result.splice(result.indexOf(pred) + 1, 0, id);
  });
  result.forEach((id, order) => setOrder(tx, id, order, matched.get(id)?.order));
}

/** The row's order (and its base's, the cloud's), written only when it changed. */
function setOrder(tx: Tx, id: string, order: number, baseOrder?: number): void {
  const row = tx.raw('columns', id);
  if (!row) return;
  const sync = syncOf(row);
  const rebase = baseOrder !== undefined && !!sync?.base && sync.base.order !== baseOrder;
  if (row.data.order === order && !rebase) return;
  const next = rebase ? { ...sync!, base: { ...sync!.base!, order: baseOrder! } } : row.sync;
  tx.putRow('columns', id, { data: { ...row.data, order }, sync: next, origin: row.origin });
}

// -- reconciling -----------------------------------------------------------------------------------

/**
 * The board's column rows brought in line with its fresh read, in the read's transaction: stamped
 * creates whose POST may have landed are adopted (decision 8), new columns become rows, names merge
 * three ways (#43: both changed, a `fields` hold), and the order merges by itself. A column the
 * cloud deleted goes as Deck left it (with its cards), unless renamed here (`editedDeleted`); a
 * delete here waits for its push (#44). Returns the holds to record; `held` collects the
 * conflicts of rows that went.
 */
export function reconcileColumns(ctx: EngineContext, tx: Tx, run: BoardRun, held: Set<string>): ContentHold[] {
  const holds: ContentHold[] = [];
  const rows = ownColumns(ctx, tx.state().tables, run.boardId);
  const layout = layoutOf(rows);
  const byRemote = new Map<number, string>();
  for (const [id, row] of rows) {
    const remote = syncOf(row)?.remote;
    if (remote) byRemote.set(remote.id, id);
  }
  for (const [id, row] of rows) {
    const sync = syncOf(row);
    const found = sync && !sync.remote && sync.sent ? adoptable(run.contents.columns, sync.sent, row.data.title, byRemote) : undefined;
    if (!found) continue;
    byRemote.set(found.id, id);
    const data: Column = { ...row.data, isDoneColumn: !!found.isDoneColumn };
    tx.putRow('columns', id, { data, sync: { ...without(sync!, 'sent', 'attempts', 'refused'), remote: { id: found.id }, base: { title: found.title, order: found.order } }, origin: originOf(found) });
  }
  const matched = new Map<string, RemoteColumn>();
  for (const cloud of run.contents.columns) {
    const id = byRemote.get(cloud.id);
    if (!id) {
      const newId = tx.newId();
      const data: Column = { id: newId, boardId: run.boardId, title: cloud.title, order: cloud.order, isDoneColumn: !!cloud.isDoneColumn };
      const sync: ColumnSync = { backend: ctx.backendId, remote: { id: cloud.id }, base: { title: cloud.title, order: cloud.order } };
      tx.putRow('columns', newId, { data, sync, origin: originOf(cloud) });
      matched.set(newId, cloud);
      continue;
    }
    let row = tx.raw('columns', id)!;
    if (row.sync?.deleted) continue; // a delete here waits for its check (#44)
    matched.set(id, cloud);
    if (!!row.data.isDoneColumn !== !!cloud.isDoneColumn) {
      tx.putRow('columns', id, { data: { ...row.data, isDoneColumn: !!cloud.isDoneColumn }, sync: row.sync, origin: row.origin });
      row = tx.raw('columns', id)!;
    }
    const plan = planNamed(ctx, run.boardId, 'columns', id, row, { title: cloud.title });
    if (plan.fresh.length) holds.push({ kind: 'fields', table: 'columns', id, cloud: { title: cloud.title } });
    else applyNamed(tx, 'columns', id, row, plan, originOf(cloud));
  }
  const inCloud = new Set(run.contents.columns.map((c) => c.id));
  for (const [id] of rows) {
    const row = tx.raw('columns', id);
    const sync = syncOf(row);
    if (!row || !sync?.remote || inCloud.has(sync.remote.id)) continue;
    if (sync.deleted) purgeColumn(tx, id, held); // deleted on both sides
    else if (renamed('columns', row)) {
      if (sync.held !== contentId(run.boardId, id, 'editedDeleted')) holds.push({ kind: 'editedDeleted', table: 'columns', id });
    } else dropGoneColumn(tx, id, held);
  }
  arrange(tx, run, layout, matched);
  return holds;
}

/**
 * Decision 8: the first column in the read not known when the create was stamped, not another
 * row's, with the same title, and made no earlier than the stamp less 15 minutes.
 */
function adoptable(columns: readonly RemoteColumn[], sent: NonNullable<SyncMeta['sent']>, title: string, taken: Map<number, string>): RemoteColumn | undefined {
  const known = new Set(sent.known);
  const since = Date.parse(sent.at) / 1000 - ADOPT_WINDOW_S;
  return columns.find((cloud) =>
    !known.has(String(cloud.id)) && !taken.has(cloud.id) && cloud.title === title && (cloud.lastModified === undefined || cloud.lastModified >= since));
}

// -- pushing ---------------------------------------------------------------------------------------

/** A row the push may send now: not refused, held or waiting this pass. */
const sendable = (run: BoardRun, id: string, row: Row<unknown>) => !row.sync?.refused && !row.sync?.held && !run.waiting.has(id);

/**
 * The board's column creates, then renames and order changes (one write per column, over the read
 * of this pass), in the board's order. False: a failure stops the board's push until the next pass.
 */
export async function pushColumns(ctx: EngineContext, backend: BoardsBackend, run: BoardRun): Promise<boolean> {
  const inOrder = () => live(ownColumns(ctx, ctx.store.getState().tables, run.boardId)).sort(byOrder((row) => row.data.order)).map(([id]) => id);
  for (const id of inOrder()) {
    const row = ctx.store.getState().tables.columns.get(id);
    if (!row || syncOf(row)?.remote || !sendable(run, id, row) || !row.data.title.trim()) continue;
    if (!(await sendCreate(ctx, backend, run, id))) return false;
  }
  for (const id of inOrder()) {
    const row = ctx.store.getState().tables.columns.get(id);
    const sync = syncOf(row);
    if (!row || !sync?.remote || !sync.base || !sendable(run, id, row)) continue;
    if (!run.contents.columns.some((c) => c.id === sync.remote!.id)) continue;
    const patch: { title?: string; order?: number } = {};
    if (row.data.title !== sync.base.title) patch.title = row.data.title;
    if (row.data.order !== sync.base.order) patch.order = row.data.order;
    if (!Object.keys(patch).length) continue;
    if (!(await sendUpdate(ctx, backend, run, id, sync.remote.id, patch))) return false;
  }
  return true;
}

/**
 * Decision 8: the create is stamped with the time and the columns the board had (stored before
 * the POST), so after a lost answer or a crash the next read adopts it instead of creating it again.
 */
async function sendCreate(ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string): Promise<boolean> {
  ctx.write((tx) => {
    const row = tx.raw('columns', id);
    if (!row) return;
    const known = ownColumns(ctx, tx.state().tables, run.boardId).flatMap(([, other]) => {
      const remote = syncOf(other)?.remote;
      return remote ? [String(remote.id)] : [];
    });
    tx.setSync('columns', id, { ...(row.sync ?? { backend: ctx.backendId }), sent: { at: ctx.now().toISOString(), known } });
  });
  await ctx.stored();
  const row = ctx.store.getState().tables.columns.get(id);
  if (!row || syncOf(row)?.remote || row.sync?.held) return true;
  const result = await backend.createColumn(run.ref, { title: row.data.title, order: row.data.order });
  if (!result.ok) return failed(ctx, 'columns', id, result, 'create');
  const created = result.value;
  ctx.write((tx) => {
    const now = tx.raw('columns', id);
    if (!now?.sync) return;
    const sync: ColumnSync = { ...without(syncOf(now)!, 'sent', 'attempts', 'refused'), remote: { id: created.id }, base: { title: created.title, order: created.order } };
    tx.putRow('columns', id, { data: { ...now.data, isDoneColumn: !!created.isDoneColumn }, sync, origin: originOf(created) });
  });
  run.contents.columns.push(created);
  return true;
}

/** One write of the column's changed name and order (Deck's PUT takes both: the adapter reads it first). */
async function sendUpdate(
  ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string, remoteId: number, patch: { title?: string; order?: number },
): Promise<boolean> {
  await ctx.stored();
  const result = await backend.updateColumn(run.ref, remoteId, patch);
  if (!result.ok) return failed(ctx, 'columns', id, result, 'update');
  const value = result.value;
  ctx.write((tx) => {
    const now = tx.raw('columns', id);
    const sync = syncOf(now);
    if (!now || !sync?.base) return;
    const base = { ...sync.base };
    if ('title' in patch) base.title = value.title;
    if ('order' in patch) base.order = value.order;
    tx.putRow('columns', id, { data: now.data, sync: { ...without(sync, 'attempts'), base }, origin: originOf(value) });
  });
  const at = run.contents.columns.findIndex((c) => c.id === remoteId);
  if (at >= 0) run.contents.columns[at] = value;
  return true;
}

/**
 * The board's column deletes, after its cards' changes (a card moving out goes first). #44: cards
 * the cloud has in the column that no card row had there (added or moved in) hold the delete on
 * `containerDeleteChanged`; Delete Anyway (`force`) skips the check. A delete that lands takes the
 * column's card rows along (Deck deletes them with it). False: a failure stops the board's push.
 */
export async function pushColumnDeletes(ctx: EngineContext, backend: BoardsBackend, run: BoardRun): Promise<boolean> {
  for (const [id] of ownColumns(ctx, ctx.store.getState().tables, run.boardId)) {
    const tables = ctx.store.getState().tables;
    const row = tables.columns.get(id);
    const sync = syncOf(row);
    if (!row || !sync?.deleted || !sendable(run, id, row)) continue;
    const held = new Set<string>();
    if (!sync.remote || !run.contents.columns.some((c) => c.id === sync.remote!.id)) {
      // Never created (a stamped create the read had was adopted), or deleted on both sides.
      ctx.write((tx) => purgeColumn(tx, id, held));
      await dropHeld(ctx, held);
      continue;
    }
    if (movingOut(tables, id)) continue;
    if (!sync.force) {
      const added = cloudAdded(tables, run, id, sync.remote.id);
      if (added.length) {
        await holdDeleteChanged(ctx, run, id, added);
        continue;
      }
    }
    await ctx.stored();
    const result = await backend.removeColumn(run.ref, sync.remote.id);
    if (!result.ok) {
      if (!failed(ctx, 'columns', id, result, 'delete')) return false;
      continue;
    }
    ctx.write((tx) => purgeColumn(tx, id, held));
    await dropHeld(ctx, held);
    const at = run.contents.columns.findIndex((c) => c.id === sync.remote!.id);
    if (at >= 0) run.contents.columns.splice(at, 1);
  }
  return true;
}

/** A card whose server copy is in the column is still here and not deleted: its move out goes first (decision 12). */
function movingOut(tables: Tables, columnId: string): boolean {
  return [...tables.cards.values()].some((card) => !card.sync?.deleted && (card.sync as CardSync | undefined)?.base?.columnId === columnId);
}

/** #44: the cloud's cards in the column that no card row had there (its base column): added or moved in by the cloud. */
function cloudAdded(tables: Tables, run: BoardRun, columnId: string, remoteId: number) {
  const known = new Set(contentsOf(tables, run.boardId).cards.flatMap(([, card]) => {
    const sync = card.sync as CardSync | undefined;
    return sync?.base?.columnId === columnId && sync.remote ? [sync.remote.id] : [];
  }));
  return run.contents.cards.filter((card) => card.ref.stackId === remoteId && !known.has(card.ref.cardId));
}

/**
 * A failed column or tag write (decision 10). Offline and sign-in end the pass; `gone` is left to
 * the next read (the item or its board was deleted meanwhile; a create stops the board's push). A
 * refusal, or the fifth transient failure, marks the row `refused` (the board's `readOnly`
 * conflict follows); otherwise the attempt counts and the board's push stops (false) until the
 * backoff's next pass.
 */
export function failed(
  ctx: EngineContext, table: 'columns' | 'labels', id: string, result: { outcome: Outcome; message?: string }, op: string,
): boolean {
  const { outcome } = result;
  ctx.log(`sync: ${table === 'columns' ? 'column' : 'tag'} ${op} failed: ${outcome}`);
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
