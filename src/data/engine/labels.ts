import { sameColor, tagKey, type Label } from '../../model';
import type { BoardsBackend, RemoteLabel } from '../backends/types';
import type { Row, Tables, Tx } from '../store/types';
import { contentsOf, dropHeld } from './boards';
import {
  applyNamed, contentId, heldCard, planNamed, purgeLabel, releaseRestored, renamed, replaceTag, type BoardRun, type ContentHold,
} from './boardHolds';
import { failed, sendable } from './contentRows';
import { without, type CardSync, type EngineContext, type LabelSync } from './types';

/**
 * Tags in the cards step (docs/conflicts.md #45, #46): a board's tag rows reconciled with its fresh
 * read, then their creates (adopting a tag the board has by name), renames and colours (a rename
 * onto another tag's name merges into it), and (after the cards) their deletes.
 */

type Entry = [string, Row<Label>];
const syncOf = (row: Row<Label> | undefined) => row?.sync as LabelSync | undefined;

/** The board's tag rows of this backend (a row without sync is a create here), tombstones included, in table order. */
function ownLabels(ctx: EngineContext, tables: Tables, boardId: string): Entry[] {
  return contentsOf(tables, boardId).labels.filter(([, row]) => !row.sync || row.sync.backend === ctx.backendId);
}

const labelRowOf = (ctx: EngineContext, tables: Tables, boardId: string, remoteId: number) =>
  ownLabels(ctx, tables, boardId).find(([, row]) => syncOf(row)?.remote?.id === remoteId)?.[0];

/** A tag row for a label of the server (as listed: its base too). */
function addLabelRow(ctx: EngineContext, tx: Tx, boardId: string, cloud: RemoteLabel): string {
  const id = tx.newId();
  const sync: LabelSync = { backend: ctx.backendId, remote: { id: cloud.id }, base: { title: cloud.title, color: cloud.color } };
  tx.putRow('labels', id, { data: { id, boardId, title: cloud.title, color: cloud.color }, sync, origin: cloud });
  return id;
}

/** Tag row `from` merged into `to` here: its cards carry `to` instead (shown and synced), and it goes. */
function mergeRows(tx: Tx, boardId: string, from: string, to: string, held: Set<string>): void {
  replaceTag(tx, boardId, from, to, { data: true, base: true });
  const row = tx.raw('labels', from);
  if (row?.sync?.held) held.add(row.sync.held);
  tx.purge('labels', from);
}

/** #45: the first tag the read has with the row's name (by `tagKey`); it may already be another row's. */
function sameNamed(labels: readonly RemoteLabel[], title: string): RemoteLabel | undefined {
  const key = tagKey(title);
  return labels.find((label) => tagKey(label.title) === key);
}

// -- reconciling -----------------------------------------------------------------------------------

/**
 * The board's tag rows brought in line with its fresh read, in the read's transaction: a create
 * whose name the board has (by `tagKey`) adopts that tag, with no POST (#45; one the device
 * already has a row for merges into it); new tags become rows; names and colours merge three ways
 * (#46: both changed, a `fields` hold). A tag the cloud deleted leaves with its assignments,
 * unless renamed or recoloured here (`editedDeleted`). Returns the holds to record; `held`
 * collects the conflicts of rows that went.
 */
export function reconcileLabels(ctx: EngineContext, tx: Tx, run: BoardRun, held: Set<string>): ContentHold[] {
  const holds: ContentHold[] = [];
  const rows = ownLabels(ctx, tx.state().tables, run.boardId);
  const byRemote = new Map<number, string>();
  for (const [id, row] of rows) {
    const remote = syncOf(row)?.remote;
    if (remote) byRemote.set(remote.id, id);
  }
  for (const [id, row] of rows) {
    if (syncOf(row)?.remote || row.sync?.deleted) continue;
    const cloud = sameNamed(run.contents.labels, row.data.title);
    if (!cloud) continue;
    const owner = byRemote.get(cloud.id);
    if (owner) {
      mergeRows(tx, run.boardId, id, owner, held);
      continue;
    }
    byRemote.set(cloud.id, id);
    adopt(ctx, tx, id, row, cloud);
  }
  for (const cloud of run.contents.labels) {
    const id = byRemote.get(cloud.id);
    if (!id) {
      addLabelRow(ctx, tx, run.boardId, cloud);
      continue;
    }
    const row = releaseRestored(tx, 'labels', run.boardId, id, held) as Row<Label>;
    if (row.sync?.deleted) continue; // its delete goes out after the cards
    const fields = { title: cloud.title, color: cloud.color };
    const plan = planNamed(ctx, run.boardId, 'labels', id, row, fields);
    if (plan.fresh.length) holds.push({ kind: 'fields', table: 'labels', id, cloud: fields });
    else applyNamed(tx, 'labels', id, row, plan, cloud);
  }
  const inCloud = new Set(run.contents.labels.map((label) => label.id));
  for (const [id] of rows) {
    const row = tx.raw('labels', id);
    const sync = syncOf(row);
    if (!row || !sync?.remote || inCloud.has(sync.remote.id)) continue;
    if (!sync.deleted && renamed('labels', row)) {
      if (sync.held !== contentId(run.boardId, id, 'editedDeleted')) holds.push({ kind: 'editedDeleted', table: 'labels', id });
    } else purgeLabel(tx, run.boardId, id, held); // deleted on both sides, or clean
  }
  return holds;
}

/** The create maps to the board's tag of the same name (#45): the row shows it as the server has it. */
function adopt(ctx: EngineContext, tx: Tx, id: string, row: Row<Label>, cloud: RemoteLabel): void {
  const sync: LabelSync = { ...without(row.sync ?? { backend: ctx.backendId }, 'attempts', 'refused'), remote: { id: cloud.id }, base: { title: cloud.title, color: cloud.color } };
  tx.putRow('labels', id, { data: { ...row.data, title: cloud.title, color: cloud.color }, sync, origin: cloud });
}

// -- pushing ---------------------------------------------------------------------------------------

/**
 * The board's tag creates, then renames and colours, over the read of this pass. False: a failure
 * stops the board's push until the next pass.
 */
export async function pushLabels(ctx: EngineContext, backend: BoardsBackend, run: BoardRun): Promise<boolean> {
  for (const [id] of ownLabels(ctx, ctx.store.getState().tables, run.boardId)) {
    const row = ctx.store.getState().tables.labels.get(id);
    if (!row || syncOf(row)?.remote || !sendable(run.waiting, id, row) || !row.data.title.trim()) continue;
    if (!(await sendCreate(ctx, backend, run, id))) return false;
  }
  for (const [id] of ownLabels(ctx, ctx.store.getState().tables, run.boardId)) {
    const row = ctx.store.getState().tables.labels.get(id);
    const sync = syncOf(row);
    if (!row || !sync?.remote || !sync.base || !sendable(run.waiting, id, row)) continue;
    const current = run.contents.labels.find((label) => label.id === sync.remote!.id);
    if (!current) continue;
    const patch: { title?: string; color?: string } = {};
    if (row.data.title !== sync.base.title) patch.title = row.data.title;
    if (!sameColor(row.data.color, sync.base.color)) patch.color = row.data.color;
    if (!Object.keys(patch).length) continue;
    const target = patch.title === undefined ? undefined : run.contents.labels.find((label) => label.id !== current.id && tagKey(label.title) === tagKey(row.data.title));
    const sent = target ? await mergeInto(ctx, backend, run, id, current, target) : await sendUpdate(ctx, backend, run, id, current, patch);
    if (!sent) return false;
  }
  return true;
}

/**
 * Tags take no stamp (decision 8): a create whose answer was lost is adopted by its name at the
 * next read (#45). One the read already has by name is adopted here, with no POST.
 */
async function sendCreate(ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string): Promise<boolean> {
  const row = ctx.store.getState().tables.labels.get(id)!;
  const existing = sameNamed(run.contents.labels, row.data.title);
  if (existing) {
    const held = new Set<string>();
    ctx.write((tx) => {
      const now = tx.raw('labels', id);
      if (!now || syncOf(now)?.remote) return;
      const owner = labelRowOf(ctx, tx.state().tables, run.boardId, existing.id);
      if (owner) mergeRows(tx, run.boardId, id, owner, held);
      else adopt(ctx, tx, id, now, existing);
    });
    await dropHeld(ctx, held);
    return true;
  }
  await ctx.stored();
  const result = await backend.createLabel(run.ref, { title: row.data.title, color: row.data.color });
  if (!result.ok) return failed(ctx, 'labels', id, result, 'create');
  const created = result.value;
  ctx.write((tx) => {
    const now = tx.raw('labels', id);
    if (!now) return;
    const color = sameColor(now.data.color, created.color) ? now.data.color : created.color;
    const sync: LabelSync = { ...without(now.sync ?? { backend: ctx.backendId }, 'attempts', 'refused'), remote: { id: created.id }, base: { title: created.title, color: created.color } };
    tx.putRow('labels', id, { data: { ...now.data, color }, sync, origin: created });
  });
  run.contents.labels.push(created);
  return true;
}

/** One write of the tag's changed fields over the tag as read this pass (Deck's PUT takes both). */
async function sendUpdate(
  ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string, current: RemoteLabel, patch: { title?: string; color?: string },
): Promise<boolean> {
  await ctx.stored();
  const result = await backend.updateLabel(run.ref, current.id, patch, current);
  if (!result.ok) return failed(ctx, 'labels', id, result, 'update');
  const value = result.value;
  ctx.write((tx) => {
    const now = tx.raw('labels', id);
    const sync = syncOf(now);
    if (!now || !sync?.base) return;
    const base = { ...sync.base };
    if ('title' in patch) base.title = value.title;
    if ('color' in patch) base.color = value.color;
    tx.putRow('labels', id, { data: now.data, sync: { ...without(sync, 'attempts'), base }, origin: value });
  });
  const at = run.contents.labels.findIndex((label) => label.id === current.id);
  if (at >= 0) run.contents.labels[at] = value;
  return true;
}

/**
 * #45: renamed onto another tag's name, the tag merges into that one: every card the read lists
 * with it gets the other tag (archived cards are not listed: Deck drops it from them), then it is
 * deleted. Here its cards carry the other tag and its row goes.
 */
async function mergeInto(ctx: EngineContext, backend: BoardsBackend, run: BoardRun, id: string, source: RemoteLabel, target: RemoteLabel): Promise<boolean> {
  await ctx.stored();
  for (const card of run.contents.cards) {
    if (!card.card.labelIds.includes(source.id) || card.card.labelIds.includes(target.id)) continue;
    const result = await backend.setLabels(card.ref, [target.id], []);
    if (!result.ok) {
      if (result.outcome === 'gone') continue; // the card is gone: nothing to carry over
      return failed(ctx, 'labels', id, result, 'merge');
    }
    if (result.value.dropped.length) return true; // the other tag went meanwhile: the next read decides again
    card.card.labelIds.push(target.id);
  }
  const removed = await backend.removeLabel(run.ref, source.id);
  if (!removed.ok) return failed(ctx, 'labels', id, removed, 'merge');
  const held = new Set<string>();
  ctx.write((tx) => {
    if (!tx.raw('labels', id)) return;
    const to = labelRowOf(ctx, tx.state().tables, run.boardId, target.id) ?? addLabelRow(ctx, tx, run.boardId, target);
    mergeRows(tx, run.boardId, id, to, held);
  });
  await dropHeld(ctx, held);
  for (const card of run.contents.cards) card.card.labelIds = card.card.labelIds.filter((l) => l !== source.id);
  run.contents.labels.splice(run.contents.labels.indexOf(source), 1);
  return true;
}

/**
 * The board's tag deletes, after its cards' changes: a delete that lands takes the tag off the cards
 * here too. A held card carrying the tag holds its delete (decision 12).
 */
export async function pushLabelDeletes(ctx: EngineContext, backend: BoardsBackend, run: BoardRun): Promise<boolean> {
  for (const [id] of ownLabels(ctx, ctx.store.getState().tables, run.boardId)) {
    const tables = ctx.store.getState().tables;
    const row = tables.labels.get(id);
    const sync = syncOf(row);
    if (!row || !sync?.deleted || !sendable(run.waiting, id, row)) continue;
    if (heldCard(tables, run.boardId, (card) => card.data.labelIds.includes(id) || !!(card.sync as CardSync | undefined)?.base?.labelIds.includes(id))) continue;
    const held = new Set<string>();
    if (sync.remote) {
      await ctx.stored();
      const result = await backend.removeLabel(run.ref, sync.remote.id);
      if (!result.ok) {
        if (!failed(ctx, 'labels', id, result, 'delete')) return false;
        continue;
      }
    }
    ctx.write((tx) => purgeLabel(tx, run.boardId, id, held));
    await dropHeld(ctx, held);
  }
  return true;
}
