import type { Task, TaskMap, TaskRecord } from '../../model';
import type { RemoteTask } from '../backends/types';
import { errorCategory } from '../errorText';
import { deleteTasks } from '../store/lists';
import type { Row, Tables, Tx } from '../store/types';
import { conflictId, ResolutionRefused, type Conflict, type Resolution } from '../sync/conflicts';
import { MOVED_AWAY, READ_ONLY_LIST } from '../sync/messages';
import {
  cloudFields, liveFields, planResolution, planStructure, resolutionContext,
  type ConflictDraft, type ResolutionPlan, type StructureHold,
} from '../taskConflicts';
import { releaseHold } from './containers';
import { resolveMoveClash, settleFolded, settleMoved } from './moves';
import { mine, moot, taskDirty, without, withParent, type ConflictRecord, type EngineContext, type ListSync, type TaskSync } from './types';
import { allTasks, rowsIn } from './rows';

/**
 * Reminder conflicts in the engine (docs/conflicts.md #14–#20, #24; decision 12): the conflict
 * records of held task rows (owner `list:<id>`, object the task by uid), the structural checks
 * after a read, the live "mine" side of held rows, and the resolutions applied to the rows. The
 * merges themselves are `planMerge`'s (tasks.ts applies them); the pure decisions live in
 * taskConflicts.ts and structure.ts. A conflict is always recorded before its hold
 * (`EngineContext.hold`); a hold whose conflict is missing is released at the next pass start.
 */

type Entry = [string, Row<TaskRecord>];

const ownerOf = (listId: string) => ({ kind: 'list', id: listId }) as const;
const syncOf = (row: Row<TaskRecord>) => row.sync as TaskSync | undefined;

/** The list's task rows of this backend, tombstones included. */
function listRows(ctx: EngineContext, tables: Tables, listId: string): Entry[] {
  return rowsIn(ctx.store, tables, listId).filter(([, row]) => mine(ctx, row, tables));
}

/** The given rows as they are in `tx`, those still in the list and of this backend. */
function rowsById(ctx: EngineContext, tx: Tx, listId: string, ids: readonly string[]): Entry[] {
  const out: Entry[] = [];
  for (const id of new Set(ids)) {
    const row = tx.raw('tasks', id);
    if (row && row.data.listId === listId && mine(ctx, row, tx.state().tables)) out.push([id, row]);
  }
  return out;
}

/** The row of `uid` in the list (a live row before a tombstone). */
function rowByUid(rows: readonly Entry[], uid: string): Entry | undefined {
  const matches = rows.filter(([, row]) => row.data.task.uid === uid);
  return matches.find(([, row]) => !row.sync?.deleted) ?? matches[0];
}

/** The task conflict a draft describes, owned by the task's list. */
export function taskConflict(tables: Tables, listId: string, uid: string, draft: ConflictDraft): ConflictRecord {
  const { kind, title, ...extra } = draft;
  const owner = ownerOf(listId);
  const where = tables.lists.get(listId)?.data.name ?? '';
  return { id: conflictId(owner, uid, kind), owner, object: { type: 'task', key: uid, title, where }, kind, ...extra };
}

/** The same choices to show (object, fields, options and detail). */
export function sameConflict(a: ConflictRecord, b: ConflictRecord): boolean {
  return JSON.stringify([a.object, a.fields, a.options, a.detail]) === JSON.stringify([b.object, b.fields, b.options, b.detail]);
}

// -- structural checks (#17, #18, #20) -----------------------------------------------------------

/** The list as the structural checks need it from before a read: server bases and live tasks by uid. */
export interface ListBefore {
  base: TaskMap;
  current: TaskMap;
}

export function listBefore(ctx: EngineContext, tables: Tables, listId: string): ListBefore {
  const base: Record<string, Task> = {};
  const current: Record<string, Task> = {};
  for (const [, row] of listRows(ctx, tables, listId)) {
    const sync = syncOf(row);
    if (sync?.base) base[sync.base.uid] = sync.base;
    if (!sync?.deleted) current[row.data.task.uid] = row.data.task;
  }
  return { base, current };
}

/** The live tasks of the rows by uid, and the reasons of their unsent deletes. */
function liveTasks(rows: readonly Entry[]): { next: TaskMap; deleted: Map<string, 'user' | 'clear'> } {
  const next: Record<string, Task> = {};
  const deleted = new Map<string, 'user' | 'clear'>();
  for (const [, row] of rows) {
    const reason = row.sync?.deleted?.reason;
    if (reason) deleted.set(row.data.task.uid, reason);
    else next[row.data.task.uid] = row.data.task;
  }
  return { next, deleted };
}

/**
 * The structural checks after a read of the list, in the read's transaction (`planStructure`):
 * `before` is the list before the read, `cloud` the read. They run while the list has dirty or
 * held rows. A task created or moved here under a parent that is gone goes to the top level at
 * once, like an edit (#17, `lift`); a held, refused or moving row is left as it is until the
 * engine would send it (`liftOrphans`). Returns what to hold (`holdStructure`, once the
 * transaction is done).
 */
export function checkStructure(
  ctx: EngineContext, tx: Tx, listId: string, listHref: string, before: ListBefore, cloud: readonly RemoteTask[],
  ids?: readonly string[],
): StructureHold[] {
  const rows = ids ? rowsById(ctx, tx, listId, ids) : listRows(ctx, tx.state().tables, listId);
  if (!rows.some(([, row]) => row.sync?.held || taskDirty(row, listHref))) return [];
  const { next, deleted } = liveTasks(rows);
  const found = planStructure(
    { base: before.base, cloud: Object.fromEntries(cloud.map((c) => [c.task.uid, c.task])), current: before.current, next },
    deleted,
    (uid) => rowByUid(rows, uid)?.[1].sync?.acceptedParent,
  );
  lift(ctx, tx, rows, found.topLevel);
  return found.holds;
}

/**
 * #17 outside a read, against the server as last read (the bases): each row of the list (`only`:
 * of those row ids) under a parent that is gone, created or moved there here, goes to the top
 * level. Run where a row becomes sendable again without a read before its send: a released hold,
 * and right before a write or a moved task's copy (`liftBeforeSend`: a refusal retried or a move
 * settled since the read).
 */
export function liftOrphans(ctx: EngineContext, tx: Tx, listId: string, only?: readonly string[]): void {
  const rows = listRows(ctx, tx.state().tables, listId);
  const base: Record<string, Task> = {};
  for (const [, row] of rows) {
    const known = syncOf(row)?.base;
    if (known) base[known.uid] = known;
  }
  const { next } = liveTasks(rows);
  const { topLevel } = planStructure({ base, cloud: base, current: next, next }, new Map(), () => undefined);
  lift(ctx, tx, only ? rows.filter(([id]) => only.includes(id)) : rows, topLevel);
}

/**
 * Right before the row is sent to the list (a write, or a moved task's copy): when its parent is
 * no task of the list here, the row goes to the top level if that parent is gone (#17). It may
 * have become sendable since the read without one: a refusal retried, a move settled.
 */
export function liftBeforeSend(ctx: EngineContext, listId: string, id: string): void {
  const { tables, index } = ctx.store.getState();
  const parentUid = tables.tasks.get(id)?.data.task.parentUid;
  if (parentUid && !index.tasksByList.get(listId)?.[parentUid]) ctx.write((tx) => liftOrphans(ctx, tx, listId, [id]));
}

/**
 * The rows of `uids` go to the top level, like an edit (they stay dirty, so they are sent; their
 * own subtasks stay under them). Only a row the engine would send changes: a held, refused or
 * moving one keeps its parent (and its hold or move) until then.
 */
function lift(ctx: EngineContext, tx: Tx, rows: readonly Entry[], uids: readonly string[]): void {
  let moved = 0;
  for (const uid of uids) {
    const entry = rowByUid(rows, uid);
    const row = entry && tx.raw('tasks', entry[0]);
    const sync = row && syncOf(row);
    if (!row || sync?.deleted || sync?.held || sync?.refused || sync?.remote?.moving) continue;
    tx.put('tasks', entry[0], { ...row.data, task: withParent(row.data.task, undefined) });
    moved++;
  }
  if (moved) ctx.log(`sync: ${moved} tasks under a deleted parent moved to the top level`);
}

/**
 * Holds what a structural check found, each on its conflict (recorded first). A row held on the
 * same conflict gets it brought up to date (fields and #18 children it doesn't list yet, the
 * options); a row held on another conflict is checked again once released. A pending change
 * whose hold can't be stored waits (`waiting`): it isn't sent before a later check holds it.
 */
export async function holdStructure(
  ctx: EngineContext, listId: string, listHref: string, found: readonly StructureHold[], waiting: Set<string>,
): Promise<void> {
  for (const { uid, draft } of found) {
    const tables = ctx.store.getState().tables;
    const entry = rowByUid(listRows(ctx, tables, listId), uid);
    if (!entry) continue;
    const [id, row] = entry;
    const wanted = taskConflict(tables, listId, uid, draft);
    const held = row.sync?.held;
    if (held === wanted.id) {
      await refresh(ctx, wanted);
      continue;
    }
    if (held || !taskDirty(row, listHref)) continue;
    const stored = await ctx.hold('tasks', id, wanted, (tx) => {
      const now = tx.raw('tasks', id);
      return !!now && taskDirty(now, listHref) && (!now.sync?.held || now.sync.held === wanted.id);
    });
    if (!stored) waiting.add(id);
  }
}

/** A held row's structural conflict found again: fields and #18 children it doesn't list yet are added. */
async function refresh(ctx: EngineContext, wanted: ConflictRecord): Promise<void> {
  const current = ctx.center.getSnapshot().conflicts.find((c) => c.id === wanted.id);
  const next: ConflictRecord = { ...wanted };
  if (current) {
    next.object = current.object;
    const known = new Set((current.fields ?? []).map((f) => f.field));
    const fields = [...(current.fields ?? []), ...(wanted.fields ?? []).filter((f) => !known.has(f.field))];
    next.fields = fields.length ? fields : undefined;
    next.detail = mergeChildren(current.detail, wanted.detail); // (children moved away since go in `reviewHolds`)
  }
  if (current && sameConflict(current, next)) return;
  try {
    await ctx.record(next);
  } catch (error) {
    ctx.log(`sync: task conflict not stored: ${errorCategory(error)}`);
  }
}

/** Two #18 child lists as one (by key, in order); otherwise the newer detail. */
function mergeChildren(detail: Conflict['detail'], added: Conflict['detail']): Conflict['detail'] {
  if (!detail?.keys || !added?.keys) return added ?? detail;
  const keys = [...detail.keys];
  const affected = [...(detail.affected ?? [])];
  added.keys.forEach((key, i) => {
    if (keys.includes(key)) return;
    keys.push(key);
    affected.push(added.affected?.[i] ?? '');
  });
  return { ...detail, affected, keys };
}

/** The listed children (#18) still under the task here; none left: no detail. */
function listedChildren(ctx: EngineContext, tables: Tables, listId: string, uid: string, detail: NonNullable<Conflict['detail']>): Conflict['detail'] {
  const under = new Set<string>();
  for (const [, row] of rowsIn(ctx.store, tables, listId)) {
    if (!row.sync?.deleted && row.data.task.parentUid === uid) under.add(row.data.task.uid);
  }
  const keys: string[] = [];
  const affected: string[] = [];
  (detail.keys ?? []).forEach((key, i) => {
    if (!under.has(key)) return;
    keys.push(key);
    affected.push(detail.affected?.[i] ?? '');
  });
  return keys.length ? { ...detail, affected, keys } : undefined;
}

// -- the end of a pass ---------------------------------------------------------------------------

/**
 * Brings the conflicts of this backend's held task rows in line with the rows (at the end of each
 * pass): a `fields` conflict's "mine" side is the row's current value (decision 12) and its
 * "cloud" side the server copy as last read (the row's base: a row waiting on a moveClash folds
 * newer copies in, `fold`), and the children a #18 conflict lists are those still under the task.
 * A `fields` conflict a newer cloud copy made moot goes (`moot`), and its hold with it. Never throws.
 */
export async function reviewHolds(ctx: EngineContext): Promise<void> {
  await reviewOwners(ctx);
  const tables = ctx.store.getState().tables;
  for (const [id, row] of allTasks(tables)) {
    const held = row.sync?.held;
    if (!held || row.sync?.backend !== ctx.backendId) continue;
    const conflict = ctx.center.getSnapshot().conflicts.find((c) => c.id === held);
    if (!conflict || conflict.owner.kind !== 'list') continue;
    const patch: Partial<Pick<Conflict, 'fields' | 'detail'>> = {};
    if (conflict.fields && !row.sync?.deleted) {
      const base = syncOf(row)?.base;
      const live = liveFields(conflict.fields, row.data.task);
      const fields = conflict.kind === 'fields' && base ? cloudFields(live, base) : live;
      if (conflict.kind === 'fields' && base && moot(conflict.fields, fields)) {
        await releaseHold(ctx, 'tasks', id, held, 'task'); // dropped, then the hold ends (the merged row syncs normally)
        continue;
      }
      if (JSON.stringify(fields) !== JSON.stringify(conflict.fields)) patch.fields = fields;
    }
    if (conflict.kind === 'deletedEdited' && conflict.detail?.keys) {
      const detail = listedChildren(ctx, tables, conflict.owner.id, conflict.object.key, conflict.detail);
      if (JSON.stringify(detail) !== JSON.stringify(conflict.detail)) patch.detail = detail;
    }
    if (!('fields' in patch) && !('detail' in patch)) continue;
    try {
      await ctx.center.update(held, patch);
    } catch (error) {
      ctx.log(`sync: task conflict not stored: ${errorCategory(error)}`);
    }
  }
}

/**
 * Task conflicts of this backend's lists that no row is held on. One whose row was moved to another
 * list (still held on it) goes along to that list; any other is dropped: its row left the device
 * (e.g. a held delete the cloud deleted too), or it is still in the list but not held on it. A
 * conflict is recorded before its hold, and the two are stored apart: one whose hold never came
 * (the app stopped in between, or a merge released the row, decision 13) asks about nothing. A
 * resolution recording one while this runs never ends held on a missing one: the drop checks for a
 * hold and removes the record in one step (`ConflictCenter.dropIf`), and holds are set only on a
 * conflict still there (`applyFolded`, `EngineContext.hold`). A row whose conflict went first keeps
 * its pending merge and asks again later (`settleFolded`, or its next read). Never throws.
 */
async function reviewOwners(ctx: EngineContext): Promise<void> {
  for (const conflict of ctx.center.getSnapshot().conflicts) {
    if (conflict.owner.kind !== 'list' || conflict.object.type !== 'task') continue;
    const tables = ctx.store.getState().tables;
    const listId = conflict.owner.id;
    if (tables.lists.get(listId)?.sync?.backend !== ctx.backendId) continue;
    const moved = [...tables.tasks].find(([, row]) => row.sync?.backend === ctx.backendId && row.sync.held === conflict.id);
    const here = rowByUid(listRows(ctx, tables, listId), conflict.object.key);
    if (moved && (here || moved[1].data.listId === listId)) continue; // held (its row in the list keeps it there)
    try {
      if (moved) await reown(ctx, conflict, moved[0], moved[1]);
      else await ctx.center.dropIf([conflict.id], unheldTask(ctx)); // checked again at its turn: a hold may land first
    } catch (error) {
      ctx.log(`sync: task conflict not stored: ${errorCategory(error)}`);
    }
  }
}

/** A held row's conflict owned by the list the row is in now (recorded first, then the hold follows). */
async function reown(ctx: EngineContext, conflict: Conflict, id: string, row: Row<TaskRecord>): Promise<void> {
  const tables = ctx.store.getState().tables;
  const owner = ownerOf(row.data.listId);
  const uid = row.data.task.uid;
  const where = tables.lists.get(row.data.listId)?.data.name ?? '';
  const { detectedAt: _detectedAt, ...rest } = conflict;
  const next: ConflictRecord = { ...rest, id: conflictId(owner, uid, conflict.kind), owner, object: { ...conflict.object, key: uid, where } };
  // A clash's "mine" is where the task is now.
  if (conflict.kind === 'moveClash') next.options = conflict.options?.map((o) => (o.id === 'mine' ? { ...o, label: `Move to ${where}` } : o));
  await ctx.record(next);
  ctx.write((tx) => {
    const sync = tx.raw('tasks', id)?.sync;
    if (sync?.held === conflict.id && ctx.center.has(next.id)) tx.setSync('tasks', id, { ...sync, held: next.id });
  });
  await ctx.center.dropIf([conflict.id], unheldTask(ctx));
}

/**
 * Whether no task row is held on a conflict, read live: `ConflictCenter.dropIf` asks it when the
 * drop's turn comes, so a hold set meanwhile keeps its conflict.
 */
export const unheldTask = (ctx: EngineContext) => (cid: string): boolean =>
  ![...ctx.store.getState().tables.tasks.values()].some((row) => row.sync?.held === cid);

// -- resolutions ---------------------------------------------------------------------------------

/**
 * The `list:<id>` resolver: a choice on a task conflict (`planResolution`) applied to the rows in
 * one transaction, ending the hold; a later pass sends what it changed. Refused on a read-only
 * list (the conflict stays). A task or list no longer here has nothing left to decide. A released
 * row with a moveClash's folded fields (held on this conflict when its move was chosen) is then
 * decided (`settleFolded`; else at the next pass).
 */
export async function resolveTask(ctx: EngineContext, conflict: Conflict, resolution: Resolution): Promise<void> {
  const unsupported = () => new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
  if (conflict.owner.kind !== 'list') throw unsupported();
  const listId = conflict.owner.id;
  const uid = conflict.object.key;
  const { tables, index } = ctx.store.getState();
  const list = tables.lists.get(listId);
  if (!list?.sync || list.sync.backend !== ctx.backendId) return;
  const listSync = list.sync as ListSync;
  if (list.data.readOnly || listSync.base?.readOnly) throw new ResolutionRefused(READ_ONLY_LIST);
  const rows = listRows(ctx, tables, listId);
  if (!rowByUid(rows, uid)) {
    // Moved to another list of this backend: a choice here would be released unapplied.
    if (movedAway(ctx, tables, listId, uid, conflict.id)) throw new ResolutionRefused(MOVED_AWAY);
    return; // gone: nothing left to decide
  }
  if (conflict.kind === 'moveClash') {
    await resolveMoveClash(ctx, conflict, resolution);
    return;
  }
  const server = new Map<string, { task: Task }>();
  for (const [, row] of rows) {
    const base = syncOf(row)?.base;
    if (base) server.set(base.uid, { task: base });
  }
  const dirty = rows.filter(([, row]) => taskDirty(row, listSync.remote?.href)).map(([, row]) => row.data.task.uid);
  const tasks = index.tasksByList.get(listId) ?? {};
  const plan = planResolution(conflict, resolution, resolutionContext(uid, { tasks, server, dirty }));
  if (!plan) throw unsupported();
  const accepted = resolution.kind === 'fields' && resolution.choices.parentUid === 'mine';
  ctx.write((tx) => {
    // A task moved here that the cloud deleted takes the subtasks that moved with it along (moves.ts).
    if (conflict.kind === 'editedDeleted' && (plan.kind === 'send' || plan.kind === 'remove')) settleMoved(ctx, tx, listId, uid, plan.kind === 'send');
    applyResolution(ctx, tx, listId, uid, plan, accepted);
    const entry = rowByUid(listRows(ctx, tx.state().tables, listId), uid);
    const sync = entry?.[1].sync;
    if (entry && sync?.held === conflict.id) tx.setSync('tasks', entry[0], without(sync, 'held'));
    // What the resolution released goes to the top level if its parent is gone (#17), before any send.
    liftOrphans(ctx, tx, listId);
  });
  await settleFolded(ctx, [listId]).catch((error) => ctx.log(`sync: task changes not stored: ${errorCategory(error)}`));
}

/** The conflict's task lives in another list of this backend now (held on it, or by its uid). */
function movedAway(ctx: EngineContext, tables: Tables, listId: string, uid: string, conflictId: string): boolean {
  for (const row of tables.tasks.values()) {
    if (row.sync?.backend !== ctx.backendId || row.sync.deleted || row.data.listId === listId) continue;
    if (tables.lists.get(row.data.listId)?.sync?.backend !== ctx.backendId) continue;
    if (row.sync.held === conflictId || row.data.task.uid === uid) return true;
  }
  return false;
}

function applyResolution(ctx: EngineContext, tx: Tx, listId: string, uid: string, plan: ResolutionPlan, accepted: boolean): void {
  const rows = listRows(ctx, tx.state().tables, listId);
  const [id, row] = rowByUid(rows, uid)!;
  switch (plan.kind) {
    case 'set': {
      // A parent link kept as "mine" on a cycle conflict (#20) isn't asked about again until sent.
      const sync = accepted && plan.task.parentUid && row.sync ? { ...row.sync, acceptedParent: plan.task.parentUid } : row.sync;
      tx.putRow('tasks', id, { data: { ...row.data, task: plan.task }, sync, origin: row.origin });
      return;
    }
    case 'send': {
      // The pending write goes as it is; the children the cloud added (#18) go with the delete,
      // those still under the task (one moved away since stays).
      const live = tx.state().index.tasksByList.get(listId) ?? {};
      const present = plan.children.filter((child) => live[child]?.parentUid === uid);
      if (present.length) deleteTasks(tx, listId, present, 'user');
      return;
    }
    case 'remove':
      tx.purge('tasks', id);
      return;
    case 'takeServer':
      for (const restored of [uid, ...plan.also]) {
        const entry = rowByUid(rows, restored);
        const base = entry && syncOf(entry[1])?.base;
        if (!entry || !base) continue;
        const [rid, r] = entry;
        tx.putRow('tasks', rid, { data: { ...r.data, task: base }, sync: without(r.sync!, 'deleted', 'attempts', 'refused'), origin: r.origin });
      }
      return;
  }
}
