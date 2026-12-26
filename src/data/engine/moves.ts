import {
  applyTaskChoices, defaultNewUid, descendantsOf, mergeTask, needsCopy, sameFields, type FieldConflict, type Task, type TaskRecord,
} from '../../model';
import { outcomeOf } from '../backends/outcome';
import type { ListsBackend, Outcome, RemoteTask, TaskAddress, TaskRef } from '../backends/types';
import { errorCategory, errorText } from '../errorText';
import type { Row, StoreState, Tables, Tx } from '../store/types';
import { conflictId, type Conflict, type Resolution } from '../sync/conflicts';
import { copyNotice, copyOf } from '../taskConflicts';
import { addCopy } from './copies';
import { liftBeforeSend, liftOrphans } from './holds';
import type { SyncedList, TaskRun } from './tasks';
import {
  depthOf, endsPass, listConfirmed, mine, passError, sameTask, StorageFailure, syncsAt, without, withParent,
  type ConflictRecord, type EngineContext, type ListSync, type StoredTaskSync, type TaskSync,
} from './types';
import { allTasks, rowsFrom, rowsIn, rowsMovingTo } from './rows';

/**
 * Moves between lists of one backend (docs/conflicts.md #21–#23), the `moves` stage of the tasks
 * step: after every list was read, before the creates, updates and deletes. A row is moving when
 * its list is a confirmed list of this backend whose href differs from its server copy's list
 * (`remote.list`). Rows are never locked: edits made meanwhile go out after the move (decision 9
 * withdrawn).
 *
 * - Parents first. The MOVE's address in the target is stored (`remote.moving`) before it goes
 *   out; its answer is reconciled like a read copy (another client's edit is merged), and the field
 *   changes then go out as a normal update (#21: a cloud edit was merged by the read before).
 * - A lost answer: the target's read finds the task (`tasks.ts` matches rows moved there by uid)
 *   and adopts it; a source that still has it gets the MOVE again.
 * - A reminted uid (the target had it), or a taken file name: a create in the target from the
 *   row's text (`withUid`), then the source object is deleted (a tombstone in its list).
 * - Gone from the source: found in a third list, `moveClash` (#22); nowhere, `editedDeleted` (a
 *   subtask that only came along is gone quietly, #23).
 * - Subtasks the cloud added under a moving task in its source move with it (#23).
 * - Creates claimed in their first list and moved before they were confirmed are claimed again in
 *   their list once a lost create can't be there.
 */

type Next = 'next' | 'stop';

/** What the stage needs from the tasks step (passed in: no import cycle). */
export interface MoveOps {
  /** Reads the list's tasks and reconciles its rows, as the step's reads do. */
  pull(list: SyncedList): Promise<void>;
  /** Reconciles the row with a copy read now; a hold is recorded first. */
  reconcile(list: SyncedList, id: string, cloud: RemoteTask | 'gone'): Promise<void>;
  /** A failed request on the row: refused, or an attempt counted (`stop`: the stage ends). */
  failed(id: string, outcome: Outcome, message: string | undefined): Next;
}

const syncOf = (row: Row<TaskRecord>) => row.sync as TaskSync | undefined;
const originOf = (row: Row<TaskRecord>) => row.origin as { ics: string } | undefined;
const withSlash = (href: string) => (href.endsWith('/') ? href : `${href}/`);
const refOf = (remote: NonNullable<TaskSync['remote']>): TaskRef => ({ list: remote.list, href: remote.href, etag: remote.etag ?? '' });

/** The href of a confirmed list of this backend that takes moves in (not moving to the device). */
function confirmedHref(ctx: EngineContext, tables: Tables, listId: string): string | undefined {
  const sync = tables.lists.get(listId)?.sync as ListSync | undefined;
  if (!sync || sync.backend !== ctx.backendId || sync.deleted || sync.relocating || !listConfirmed(sync)) return undefined;
  return sync.remote!.href;
}

/** The local id of this backend's list at `href`. */
function listAt(ctx: EngineContext, tables: Tables, href: string | undefined): string | undefined {
  if (href === undefined) return undefined;
  for (const [id, row] of tables.lists) {
    if (row.sync?.backend === ctx.backendId && (row.sync as ListSync).remote?.href === href) return id;
  }
  return undefined;
}

/**
 * Where the row moves to (its list's href), when it is a move to send now: a row of this backend,
 * not held, refused or with folded fields still undecided (`settleFolded`), whose list is
 * confirmed and is not where its server copy (or claim) is.
 */
export function moveTarget(ctx: EngineContext, tables: Tables, row: Row<TaskRecord>): string | undefined {
  const sync = syncOf(row);
  if (!sync?.remote || !mine(ctx, row) || sync.held || sync.refused || sync.folded) return undefined;
  const href = confirmedHref(ctx, tables, row.data.listId);
  return href !== undefined && href !== sync.remote.list ? href : undefined;
}

/** The list is the source or the target of a move to send, or a MOVE may have landed in it: it is read first. */
export function movesTouch(ctx: EngineContext, listId: string, href: string): boolean {
  const { store } = ctx;
  const tables = store.getState().tables;
  if (rowsMovingTo(store, tables, href).some(([, row]) => mine(ctx, row))) return true; // a MOVE that may have landed there
  if (rowsIn(store, tables, listId).some(([, row]) => moveTarget(ctx, tables, row) === href)) return true;
  return rowsFrom(store, tables, href).some(([, row]) => moveTarget(ctx, tables, row) !== undefined);
}

/**
 * A task moves out of the list (its server copy is there, the row is in another list): the list's
 * delete waits for it, because the server deletes a list's objects with it and the move would then
 * find nothing to move. That is a move into another list of this backend (whose create may still
 * be pending), held or refused included: the user sees those on the task's own conflict (held) or
 * on the target list's `readOnly` (refused), and resolving it lets the move, then the delete, go.
 * A subtask waiting on such a parent (`parentWaits`) waits with it, on the same conflict. A move
 * to the device, to another backend or into a list moving to the device is a create there plus
 * this delete (`leaveBackend`): it never holds the delete.
 */
export function movesOut(ctx: EngineContext, listId: string, href: string): boolean {
  const tables = ctx.store.getState().tables;
  return rowsFrom(ctx.store, tables, href).some(([, row]) => {
    if (!mine(ctx, row) || row.sync?.deleted || row.data.listId === listId) return false;
    const target = tables.lists.get(row.data.listId)?.sync;
    return target?.backend === ctx.backendId && !target.deleted && !target.relocating;
  });
}

/**
 * The tombstone that deletes a task's source object (its server copy in another list), in the
 * source's list: the list's deletes send it (a cloud edit of it meanwhile asks, #15). For a copy
 * that landed, and for a task moved into a list that leaves this backend (`lists.ts`). A create
 * that may have landed in its first list (`uncertain`) leaves a tombstone at its claimed address:
 * that list's read adopts it, or its delete finds it isn't there.
 */
export function leaveSource(ctx: EngineContext, tx: Tx, before: Row<TaskRecord>): void {
  const sync = syncOf(before);
  const remote = sync?.remote;
  const listId = listAt(ctx, tx.state().tables, remote?.list);
  if (!remote || !listId || listId === before.data.listId) return; // its list left the device: nothing to delete it from
  const id = tx.newId();
  if (remote.etag && sync.base) {
    tx.putRow('tasks', id, {
      data: { id, listId, task: sync.base },
      sync: { backend: ctx.backendId, remote: { list: remote.list, href: remote.href, etag: remote.etag }, base: sync.base, deleted: { reason: 'user' } },
      origin: before.origin,
    } as Row<TaskRecord>);
    return;
  }
  const sent = sync.uncertain?.at(-1);
  if (remote.etag || !sent) return;
  tx.putRow('tasks', id, {
    data: { id, listId, task: sent },
    sync: { backend: ctx.backendId, remote: { list: remote.list, href: remote.href }, uncertain: sync.uncertain, deleted: { reason: 'user' } },
    origin: before.origin,
  } as Row<TaskRecord>);
}

/**
 * Rows of this backend that leave it, before the tasks step reads (Location: a move across
 * locations is a create on the target and a delete at the source, without asking):
 * - moved into a list on the device or of another backend, or into a list of this backend that is
 *   moving to the device (`relocating`): `moveTarget` has none for them;
 * - restored into a list whose server copy's list is gone from the device (deleted, or no longer
 *   synced here: Keep List #29, Discard of a refused delete): that list's objects went with it, so
 *   a MOVE would find nothing and #23 would purge an unchanged subtask that came along.
 * Each leaves its server copy behind as a delete (`leaveSource`; none when its list is gone) and
 * loses its sync: a device row, or a create in its list (its `origin` kept). Held, folded and
 * moving rows wait for their conflict or MOVE.
 */
export function leaveBackend(ctx: EngineContext): void {
  const leaves = (tables: Tables, row: Row<TaskRecord>): boolean => {
    const sync = syncOf(row);
    if (!sync || sync.backend !== ctx.backendId || sync.deleted || sync.held || sync.folded || sync.remote?.moving) return false;
    const list = tables.lists.get(row.data.listId)?.sync as ListSync | undefined;
    if (list?.backend !== ctx.backendId) return true; // on the device, or another backend's
    if (!sync.remote || sync.remote.list === list.remote?.href) return false; // in its own list (or a create)
    if (list.relocating) return true;
    return !!sync.remote.etag && listAt(ctx, tables, sync.remote.list) === undefined;
  };
  const tables = ctx.store.getState().tables;
  if (!allTasks(tables).some(([, row]) => leaves(tables, row))) return;
  ctx.write((tx) => {
    for (const [id, row] of allTasks(tx.state().tables)) {
      if (!leaves(tx.state().tables, row)) continue;
      leaveSource(ctx, tx, row);
      tx.putRow('tasks', id, row.origin === undefined ? { data: row.data } : { data: row.data, origin: row.origin });
    }
  });
}

/**
 * A row moved to the read list was matched there and reconciled (`tasks.ts`): when it was a copy
 * whose answer was lost (`moving.copy`), its source is deleted now.
 */
export function landed(ctx: EngineContext, tx: Tx, before: Row<TaskRecord>): void {
  const moving = syncOf(before)?.remote?.moving;
  const now = tx.raw('tasks', before.data.id);
  if (moving?.copy && now && syncOf(now)?.remote?.list === moving.list) leaveSource(ctx, tx, before);
}

// -- the stage ---------------------------------------------------------------------------------------

/** The moves of this backend's rows (`lists`: the lists synced this pass, every read done). */
export async function syncMoves(ctx: EngineContext, backend: ListsBackend, run: TaskRun, lists: readonly SyncedList[], ops: MoveOps): Promise<void> {
  follow(ctx, lists);
  unclaim(ctx, run, lists);
  reclaim(ctx, backend, run, lists);
  try {
    for (const id of moveOrder(ctx, run, lists)) {
      if ((await moveOne(ctx, backend, run, lists, ops, id)) === 'stop') return;
    }
  } catch (error) {
    if (!(error instanceof StorageFailure)) throw error;
    ctx.log('sync: task changes not stored');
    ctx.stall();
  }
}

/** A live row of this backend moving out of the list at `href` with that uid. */
function movingOut(ctx: EngineContext, tables: Tables, listId: string, href: string, uid: string): Row<TaskRecord> | undefined {
  for (const [, row] of rowsFrom(ctx.store, tables, href)) {
    if (row.data.task.uid !== uid || row.data.listId === listId || row.sync?.deleted || !mine(ctx, row)) continue;
    if (syncOf(row)?.remote?.list === href) return row;
  }
  return undefined;
}

/** #23: subtasks the cloud added under a task that is moving out of their list go along with it. */
function follow(ctx: EngineContext, lists: readonly SyncedList[]): void {
  ctx.write((tx) => {
    for (let changed = true; changed; ) {
      changed = false;
      const { tables, index } = tx.state();
      for (const list of lists) {
        const map = index.tasksByList.get(list.id) ?? {};
        for (const task of Object.values(map)) {
          if (!task.parentUid || map[task.parentUid]) continue;
          const parent = movingOut(ctx, tables, list.id, list.href, task.parentUid);
          const to = parent?.data.listId;
          const id = index.taskIdByUid.get(list.id)?.get(task.uid);
          const row = id ? tables.tasks.get(id) : undefined;
          if (!to || !id || !row || !mine(ctx, row) || index.tasksByList.get(to)?.[task.uid]) continue;
          tx.put('tasks', id, { ...row.data, listId: to });
          changed = true;
        }
      }
    }
  });
}

/**
 * A MOVE or copy the target's read didn't find never landed there (that read adopts one that did):
 * its `moving` goes, so the row is sent from where it is (moved again, or written as it is).
 */
function unclaim(ctx: EngineContext, run: TaskRun, lists: readonly SyncedList[]): void {
  ctx.write((tx) => {
    for (const [id, row] of allTasks(tx.state().tables)) {
      const remote = syncOf(row)?.remote;
      const target = remote?.moving && lists.find((list) => list.href === remote.moving!.list);
      if (!remote?.moving || !mine(ctx, row) || (target && !run.read.has(target.id))) continue;
      // A copy keeps its candidate: a later read of the target can still adopt it.
      tx.setSync('tasks', id, { ...row.sync!, remote: without(remote, 'moving') });
    }
  });
}

/**
 * Creates claimed in another list than their own (moved before they were confirmed, or restored
 * after a move whose task the cloud deleted) are claimed in their list. A lost create is adopted
 * by its first list's read; one that list's read lacks never landed, so its candidates go.
 */
function reclaim(ctx: EngineContext, backend: ListsBackend, run: TaskRun, lists: readonly SyncedList[]): void {
  ctx.write((tx) => {
    const tables = tx.state().tables;
    for (const [id, row] of allTasks(tables)) {
      const sync = syncOf(row);
      if (!sync?.remote || sync.remote.etag || sync.deleted || run.waiting.has(id)) continue;
      const to = moveTarget(ctx, tables, row);
      if (to === undefined) continue;
      const source = lists.find((list) => list.href === sync.remote!.list);
      if (source && !run.read.has(source.id)) continue; // a create (or a restored subtask) may be there: read it first
      tx.setSync('tasks', id, { ...without(sync, 'uncertain'), remote: backend.claimTask({ href: to }, row.data.task.uid) });
    }
  });
}

/** The moves to send, parents first (by depth in the target). */
function moveOrder(ctx: EngineContext, run: TaskRun, lists: readonly SyncedList[]): string[] {
  const { tables, index } = ctx.store.getState();
  const out: { id: string; depth: number }[] = [];
  for (const [id, row] of allTasks(tables)) {
    const target = movable(ctx, run, lists, tables, id, row);
    if (target) out.push({ id, depth: depthOf(index.tasksByList.get(target.id) ?? {}, row.data.task.uid) });
  }
  return out.sort((a, b) => a.depth - b.depth).map(({ id }) => id);
}

/** The row's target when it is a move to send now: both lists read, the target writable. */
function movable(ctx: EngineContext, run: TaskRun, lists: readonly SyncedList[], tables: Tables, id: string, row: Row<TaskRecord>): SyncedList | undefined {
  const sync = syncOf(row);
  if (row.sync?.deleted || !sync?.remote?.etag || run.waiting.has(id) || moveTarget(ctx, tables, row) === undefined) return undefined;
  const target = lists.find((list) => list.id === row.data.listId);
  const source = lists.find((list) => list.href === sync.remote!.list);
  if (!target || run.unread.has(target.id) || (source && run.unread.has(source.id))) return undefined;
  if (target.listed.readOnly || tables.lists.get(target.id)?.data.readOnly) return undefined;
  return target;
}

/** The row's parent in the target isn't there on the server yet (moving, unconfirmed, held): it waits. */
function parentWaits(ctx: EngineContext, target: SyncedList, row: Row<TaskRecord>): boolean {
  const parentUid = row.data.task.parentUid;
  if (!parentUid) return false;
  const { tables, index } = ctx.store.getState();
  const parentId = index.taskIdByUid.get(target.id)?.get(parentUid);
  const parent = parentId ? tables.tasks.get(parentId) : undefined;
  const remote = parent && syncOf(parent)?.remote;
  return !!parent && (!remote?.etag || remote.list !== target.href);
}

/**
 * After awaiting the store, right before a MOVE or copy: the row still has its server copy and
 * its target still syncs at the href the pass works on (a resolution may have run meanwhile).
 */
function stillMoving(ctx: EngineContext, target: SyncedList, id: string): boolean {
  const row = ctx.store.getState().tables.tasks.get(id);
  const sync = row && syncOf(row);
  return !!sync?.remote?.etag && sync.backend === ctx.backendId && syncsAt(ctx, target.id, target.href);
}

/** Stores (or clears) the address a MOVE or copy may land at. */
function setMoving(ctx: EngineContext, id: string, moving: (TaskAddress & { copy?: true }) | undefined): void {
  ctx.write((tx) => {
    const row = tx.raw('tasks', id);
    const sync = row && syncOf(row);
    if (!sync?.remote || (!moving && !sync.remote.moving)) return;
    tx.setSync('tasks', id, { ...sync, remote: moving ? { ...sync.remote, moving } : without(sync.remote, 'moving') });
  });
}

async function moveOne(
  ctx: EngineContext, backend: ListsBackend, run: TaskRun, lists: readonly SyncedList[], ops: MoveOps, id: string,
): Promise<Next> {
  const tables = ctx.store.getState().tables;
  const row = tables.tasks.get(id);
  const target = row && movable(ctx, run, lists, tables, id, row);
  if (!row || !target || parentWaits(ctx, target, row)) return 'next';
  const remote = syncOf(row)!.remote!;
  const base = syncOf(row)!.base;
  if (base && base.uid !== row.data.task.uid) {
    // Reminted (the target has the uid): the object can't keep its UID there. The copy goes only
    // while the source still has the object; one its read lacked (moved or deleted in the cloud)
    // is looked for first, as a MOVE answered "gone" is (#22). A source list not synced this pass
    // (deleted here, its delete waiting for this move) wasn't read: the object is read at its address.
    const source = lists.find((list) => list.href === remote.list);
    if (source && run.read.has(source.id) && !run.atSource.has(id)) return gone(ctx, run, lists, ops, target, id);
    if (!source) {
      const there = await atSource(ctx, backend, ops, id, remote, base.uid);
      if (there !== true) return there === false ? gone(ctx, run, lists, ops, target, id) : there;
    }
    return copy(ctx, backend, ops, target, id, backend.claimTask({ href: target.href }, row.data.task.uid));
  }
  const moving = { list: target.href, href: `${withSlash(target.href)}${remote.href.slice(remote.href.lastIndexOf('/') + 1)}` };
  setMoving(ctx, id, moving);
  await ctx.stored();
  if (!stillMoving(ctx, target, id)) return 'next';
  const result = await backend.moveTask!(refOf(remote), { href: target.href });
  if (result.ok) {
    // No ETag read back: a later write can't be conditional. The target's next read adopts it.
    if (!result.value.ref.etag) ctx.log('sync: task move read back without an etag');
    else await ops.reconcile(target, id, result.value);
    return 'next';
  }
  const { outcome } = result;
  ctx.log(`sync: task move failed: ${outcome}`);
  if (endsPass(outcome)) throw passError(outcome); // `moving` stays: the MOVE may have landed
  if (outcome === 'taken' || outcome === 'gone') return missed(ctx, backend, run, lists, ops, target, id, moving, outcome);
  if (outcome === 'refused') setMoving(ctx, id, undefined);
  return ops.failed(id, outcome, result.message);
}

/**
 * The row's server copy (`uid`) is still at its address (`remote`), read now: true, or false when
 * it's gone (moved or deleted in the cloud). A failed read is `ops.failed`'s answer (offline and
 * sign-in end the pass).
 */
async function atSource(
  ctx: EngineContext, backend: ListsBackend, ops: MoveOps, id: string, remote: TaskAddress, uid: string,
): Promise<boolean | Next> {
  let there: RemoteTask | 'gone';
  try {
    there = await backend.readTask({ list: remote.list, href: remote.href });
  } catch (error) {
    const outcome = outcomeOf(error);
    ctx.log(`sync: task read failed: ${errorCategory(error)}`);
    if (endsPass(outcome)) throw error;
    return ops.failed(id, 'transient', errorText(error));
  }
  return there !== 'gone' && there.task.uid === uid;
}

/**
 * The MOVE found its target file name taken, or its source gone. The task at the target address
 * first: our task there (an earlier MOVE that landed after the target was read) is adopted.
 * Otherwise a taken name means a copy under a fresh name, a gone source a look for the task.
 */
async function missed(
  ctx: EngineContext, backend: ListsBackend, run: TaskRun, lists: readonly SyncedList[], ops: MoveOps, target: SyncedList, id: string,
  moving: TaskAddress, outcome: 'taken' | 'gone',
): Promise<Next> {
  let there: RemoteTask | 'gone';
  try {
    there = await backend.readTask(moving);
  } catch (error) {
    const outcome = outcomeOf(error);
    ctx.log(`sync: task read failed: ${errorCategory(error)}`);
    if (endsPass(outcome)) throw error;
    return ops.failed(id, 'transient', errorText(error));
  }
  const row = ctx.store.getState().tables.tasks.get(id);
  if (!row) return 'next';
  if (there !== 'gone' && there.task.uid === row.data.task.uid) {
    await ops.reconcile(target, id, there);
    return 'next';
  }
  setMoving(ctx, id, undefined);
  if (outcome === 'gone') return gone(ctx, run, lists, ops, target, id);
  return copy(ctx, backend, ops, target, id, backend.claimTask({ href: target.href }, row.data.task.uid, true));
}

/**
 * The task as a create in the target from the row's text (unknown properties kept), stored first
 * (`moving` with `copy`, the payload as a candidate). Once it landed, the source is deleted.
 */
async function copy(ctx: EngineContext, backend: ListsBackend, ops: MoveOps, target: SyncedList, id: string, claimed: TaskAddress): Promise<Next> {
  let address = claimed;
  let renamed = false;
  for (;;) {
    liftBeforeSend(ctx, target.id, id); // #17: its `moving` is cleared by now
    const row = ctx.store.getState().tables.tasks.get(id);
    const sync = row && syncOf(row);
    if (!row || sync?.deleted || !sync?.remote?.etag || !sync.base) return 'next';
    const next = row.data.task;
    ctx.write((tx) => {
      const s = syncOf(tx.raw('tasks', id)!)!;
      tx.setSync('tasks', id, { ...s, remote: { ...s.remote!, moving: { ...address, copy: true } }, uncertain: [...(s.uncertain ?? []), next] });
    });
    await ctx.stored();
    if (!stillMoving(ctx, target, id)) return 'next';
    const result = await backend.createTask(address, next, originOf(row));
    if (result.ok) {
      copied(ctx, id, next, result.value);
      return 'next';
    }
    const { outcome } = result;
    ctx.log(`sync: task copy failed: ${outcome}`);
    if (endsPass(outcome)) throw passError(outcome);
    if (outcome === 'stale') return 'next'; // the same task is there (an earlier try): the target's next read adopts it
    if (outcome === 'transient') return ops.failed(id, outcome, result.message); // it may have landed: claim and candidate stay
    dropCopy(ctx, id, next);
    if (outcome !== 'taken') return ops.failed(id, outcome, result.message);
    if (renamed) return 'next';
    renamed = true;
    address = backend.claimTask({ href: target.href }, next.uid, true);
  }
}

/** The copy landed: the row is the new object (its data takes the stamps if unchanged), the source goes. */
function copied(ctx: EngineContext, id: string, sent: Task, value: RemoteTask): void {
  ctx.write((tx) => {
    const row = tx.raw('tasks', id);
    const sync = row && syncOf(row);
    if (!row || !sync) return;
    leaveSource(ctx, tx, row);
    const rest = without(sync as StoredTaskSync, 'uncertain', 'attempts', 'refused', 'acceptedParent', 'folded', 'seed');
    const data = !sync.deleted && sameFields(row.data.task, sent) ? { ...row.data, task: value.task } : row.data;
    tx.putRow('tasks', id, { data, sync: { ...rest, remote: value.ref, base: value.task }, origin: value.origin });
  });
}

/** The copy was answered without landing: its claim and candidate go. */
function dropCopy(ctx: EngineContext, id: string, sent: Task): void {
  ctx.write((tx) => {
    const row = tx.raw('tasks', id);
    const sync = row && syncOf(row);
    if (!sync?.remote) return;
    const rest = [...(sync.uncertain ?? [])];
    let at = rest.lastIndexOf(sent);
    if (at < 0) at = rest.map((task) => sameFields(task, sent)).lastIndexOf(true);
    if (at >= 0) rest.splice(at, 1);
    const next: TaskSync = { ...sync, remote: without(sync.remote, 'moving') };
    tx.setSync('tasks', id, rest.length ? { ...next, uncertain: rest } : without(next, 'uncertain'));
  });
}

/**
 * The source object is gone. Found in a third list: `moveClash` (#22). Nowhere: the task the user
 * moved is `editedDeleted`; a subtask that only came along, unchanged here, is gone (#23). While a
 * list can't be read it can't be told: the row waits.
 */
async function gone(ctx: EngineContext, run: TaskRun, lists: readonly SyncedList[], ops: MoveOps, target: SyncedList, id: string): Promise<Next> {
  const row = ctx.store.getState().tables.tasks.get(id);
  if (!row) return 'next';
  const found = await locate(run, lists, ops, syncOf(row)?.base?.uid ?? row.data.task.uid);
  if (found === undefined) {
    run.waiting.add(id);
    return 'next';
  }
  if (found) return clash(ctx, run, target, id, found);
  const sync = syncOf(row)!;
  if (carried(ctx, target, row) && sync.base && sameTask(sync.base, row.data.task)) {
    ctx.write((tx) => {
      const now = tx.raw('tasks', id);
      if (now && !now.sync?.deleted && syncOf(now)?.base && sameTask(syncOf(now)!.base!, now.data.task)) tx.purge('tasks', id);
    });
    return 'next';
  }
  await ops.reconcile(target, id, 'gone');
  return 'next';
}

/** The row's parent is in the target too: it came along with a moved task. */
function carried(ctx: EngineContext, target: SyncedList, row: Row<TaskRecord>): boolean {
  const parentUid = row.data.task.parentUid;
  return !!parentUid && !!ctx.store.getState().index.tasksByList.get(target.id)?.[parentUid];
}

/**
 * Where the cloud has the task: a list whose read had its uid while the row moves (`run.elsewhere`).
 * Lists not read this pass are read first. `null`: nowhere; `undefined`: a list couldn't be read.
 */
async function locate(run: TaskRun, lists: readonly SyncedList[], ops: MoveOps, uid: string): Promise<{ list: SyncedList; cloud: RemoteTask } | null | undefined> {
  const look = () => {
    const seen = run.elsewhere.get(uid);
    const list = seen && lists.find((l) => l.id === seen.listId);
    return list ? { list, cloud: seen!.cloud } : undefined;
  };
  let found = look();
  for (const list of lists) {
    if (found) return found;
    if (run.read.has(list.id) || run.unread.has(list.id)) continue;
    await ops.pull(list);
    found = look();
  }
  if (found) return found;
  return lists.some((list) => run.unread.has(list.id)) ? undefined : null;
}

/**
 * #22: moved here, moved to another list in the cloud. The conflict (owner: the target) is
 * recorded first; then the row takes the cloud's copy as its server copy (merged with the local
 * fields), and so do its subtasks the cloud has there, and it is held: "mine" moves it from there.
 */
async function clash(ctx: EngineContext, run: TaskRun, target: SyncedList, id: string, found: { list: SyncedList; cloud: RemoteTask }): Promise<Next> {
  const tables = ctx.store.getState().tables;
  const row = tables.tasks.get(id)!;
  const uid = row.data.task.uid;
  const tried = syncOf(row)!.remote!.href;
  const name = (listId: string) => tables.lists.get(listId)?.data.name ?? '';
  const owner = { kind: 'list', id: target.id } as const;
  const conflict: ConflictRecord = {
    id: conflictId(owner, uid, 'moveClash'),
    owner,
    object: { type: 'task', key: uid, title: found.cloud.task.title || row.data.task.title, where: name(target.id) },
    kind: 'moveClash',
    options: [
      { id: 'mine', label: `Move to ${name(target.id)}` },
      { id: 'cloud', label: `Keep in ${name(found.list.id)}` },
    ],
  };
  const held = await ctx.hold('tasks', id, conflict, (tx) => {
    const now = tx.raw('tasks', id);
    const sync = now && syncOf(now);
    if (!now || !sync || sync.deleted || now.data.listId !== target.id || sync.remote?.href !== tried) return false;
    if (sync.held && sync.held !== conflict.id) return false;
    fold(tx, id, found.cloud);
    const map = tx.state().index.tasksByList.get(target.id) ?? {};
    const ids = tx.state().index.taskIdByUid.get(target.id);
    for (const child of descendantsOf(map, uid)) {
      const seen = run.elsewhere.get(child);
      const cid = ids?.get(child);
      const remote = cid ? syncOf(tx.raw('tasks', cid)!)?.remote : undefined;
      if (cid && seen?.listId === found.list.id && remote?.etag && remote.list !== target.href) fold(tx, cid, seen.cloud);
    }
    return true;
  });
  if (!held) run.waiting.add(id);
  return 'next';
}

/**
 * The row's server copy is the cloud's copy elsewhere now: its base, and merged into its fields
 * (the move is merged like a field, decision 9 withdrawn). Fields both sides changed keep mine and
 * are kept in `folded`. Not `planMerge`: nothing is decided before the move is chosen, so a
 * complex clash makes no copy here (its copy would land in a list the choice may leave); the
 * choice decides them (`resolveMoveClash`), and the row isn't sent before.
 *
 * Folded again (a newer cloud copy read before the choice, `reconcileTask`): a field folded before
 * is merged from the value both sides changed from (its `base`), so the clash stays with the
 * cloud's newer value (or ends, if the cloud now agrees with mine); new clashes join it.
 */
export function fold(tx: Tx, id: string, cloud: RemoteTask): void {
  const row = tx.raw('tasks', id)!;
  const sync = syncOf(row)!;
  const base = foldedBase(sync.base ?? cloud.task, sync.folded ?? []);
  const { value: task, conflicts } = mergeTask(base, row.data.task, cloud.task);
  // Fields changed on both sides show mine; they ask once the move is chosen (`resolveMoveClash`).
  const folded = conflicts.length ? conflicts : undefined;
  const rest = without(sync, 'uncertain', 'folded');
  const next: TaskSync = folded?.length ? { ...rest, remote: cloud.ref, base: cloud.task, folded } : { ...rest, remote: cloud.ref, base: cloud.task };
  tx.putRow('tasks', id, { data: { ...row.data, task }, sync: next, origin: cloud.origin });
}

/** `task` with each folded field at its `base`: the value both sides changed from. */
function foldedBase(task: Task, folded: readonly FieldConflict[]): Task {
  const choices = Object.fromEntries(folded.map((f) => [f.field, 'cloud' as const]));
  return applyTaskChoices(task, folded.map((f) => ({ ...f, cloud: f.base })), choices);
}

/**
 * The row's merge waits for a `moveClash` choice (#22): it has folded fields, is held on its own
 * moveClash, or is under a task held on one. A newer cloud copy is folded in (`fold`), not merged
 * with `planMerge`: no copy, no hold and no notice before the move is chosen. A delete isn't: it
 * is merged as any (#15).
 */
export function awaitsClash(tables: Tables, index: StoreState['index'], row: Row<TaskRecord>): boolean {
  const sync = syncOf(row);
  if (!sync || sync.deleted) return false;
  if (sync.folded || sync.held === conflictId({ kind: 'list', id: row.data.listId }, row.data.task.uid, 'moveClash')) return true;
  return underClash(tables, index, row);
}

// -- resolving -------------------------------------------------------------------------------------

/** Where a `moveClash` choice puts the task and its subtasks (`home`: the list the cloud has it in). */
interface ClashPlan {
  id: string;
  /** The list the task ends in. */
  listId: string;
  /** The task's uid there (a reminted uid goes back to its server copy's in the cloud's list). */
  uid: string;
  /** Subtasks going along to `home` (by row id). */
  along: string[];
  home?: string;
  /** The rows whose folded fields the choice decides: the task, then the subtasks ending with it (by row id). */
  rows: string[];
}

function planClash(ctx: EngineContext, tables: Tables, index: StoreState['index'], listId: string, uid: string, option: 'mine' | 'cloud'): ClashPlan | undefined {
  const id = index.taskIdByUid.get(listId)?.get(uid);
  const row = id ? tables.tasks.get(id) : undefined;
  const sync = row && syncOf(row);
  if (!id || !row || !sync) return undefined;
  const ids = index.taskIdByUid.get(listId);
  const subtree: string[] = [];
  for (const child of descendantsOf(index.tasksByList.get(listId) ?? {}, uid)) {
    const cid = ids?.get(child);
    if (cid && tables.tasks.get(cid)) subtree.push(cid);
  }
  const home = option === 'cloud' ? listAt(ctx, tables, sync.remote?.list) : undefined;
  const homeUid = sync.base?.uid ?? uid;
  if (!home || home === listId || index.tasksByList.get(home)?.[homeUid]) return { id, listId, uid, along: [], rows: [id, ...subtree] };
  const along = subtree.filter((cid) => syncOf(tables.tasks.get(cid)!)?.remote?.list === sync.remote!.list);
  return { id, listId: home, uid: homeUid, along, home, rows: [id, ...along] };
}

type FoldedChoice = { kind: 'none' } | { kind: 'wait' } | { kind: 'copy'; fields: FieldConflict[] } | { kind: 'ask'; fields: FieldConflict[] };

/**
 * What a row's folded fields need, decided as a merge decides them (decision 13): a copy for a
 * complex clash, a `fields` conflict of its own for one scalar field, nothing when none is left
 * (the parent link is part of the location, chosen with it; a delete sends no fields). A row held
 * on another conflict than `ending` waits until that one is resolved.
 */
function foldedChoice(row: Row<TaskRecord>, ending?: string): FoldedChoice {
  const sync = syncOf(row);
  if (!sync?.folded) return { kind: 'none' };
  if (sync.held && sync.held !== ending) return { kind: 'wait' };
  const fields = sync.deleted ? [] : sync.folded.filter((f) => f.field !== 'parentUid');
  if (!fields.length) return { kind: 'none' };
  return needsCopy(fields) ? { kind: 'copy', fields } : { kind: 'ask', fields };
}

/** The `fields` conflict a folded row asks in, owned by the list it ends in (`key`: its uid there). */
function askRecord(tables: Tables, listId: string, key: string, row: Row<TaskRecord>, fields: FieldConflict[]): ConflictRecord {
  const owner = { kind: 'list', id: listId } as const;
  const title = row.data.task.title || (syncOf(row)?.base?.title ?? '');
  const where = tables.lists.get(listId)?.data.name ?? '';
  return { id: conflictId(owner, key, 'fields'), owner, object: { type: 'task', key, title, where }, kind: 'fields', fields };
}

/** What applying folded rows did: the notices to show and the conflicts rows were held on. */
interface Settled {
  notices: { listId: string; message: string }[];
  held: Set<string>;
}

/**
 * A folded row's choice applied in `tx`, where the row ends (its location settled first). A
 * complex clash: the row takes the cloud's value for each clashing field, and mine whole becomes a
 * new reminder right after it, in this transaction (`addCopy`). One scalar field: the row is held
 * on its `fields` conflict (`recorded` by now, and still in the center). `folded` goes then. A row
 * that waits, or whose conflict wasn't recorded (it changed meanwhile) or was dropped since, keeps
 * `folded`: it isn't sent, and asks later (`settleFolded`).
 */
function applyFolded(ctx: EngineContext, tx: Tx, id: string, recorded: ReadonlySet<string>, out: Settled): void {
  const row = tx.raw('tasks', id);
  const sync = row && syncOf(row);
  if (!row || !sync?.folded) return;
  const choice = foldedChoice(row);
  if (choice.kind === 'wait') return;
  if (choice.kind === 'none') {
    tx.setSync('tasks', id, without(sync, 'folded'));
    return;
  }
  if (choice.kind === 'ask') {
    const cid = conflictId({ kind: 'list', id: row.data.listId }, row.data.task.uid, 'fields');
    // Recorded by this call and still there: a pass may have dropped it meanwhile (`reviewOwners`), and
    // a hold on a missing conflict would be released and send mine over the cloud's value.
    if (!recorded.has(cid) || !ctx.center.has(cid)) return;
    tx.setSync('tasks', id, { ...without(sync, 'folded'), held: cid });
    out.held.add(cid);
    return;
  }
  const mine = row.data.task;
  const task = applyTaskChoices(mine, choice.fields, Object.fromEntries(choice.fields.map((f) => [f.field, 'cloud' as const])));
  tx.putRow('tasks', id, { data: { ...row.data, task }, sync: without(sync, 'folded'), origin: row.origin });
  const copy = copyOf(mine, defaultNewUid());
  // Its renumbered siblings need no `run.copies`: a choice runs outside a pass, and the pass's sweep runs before `writeOrder`.
  addCopy(tx, row.data.listId, task.uid, copy);
  const named = (choice.fields.find((f) => f.field === 'title')?.base as string | undefined) ?? sync.base?.title ?? mine.title;
  out.notices.push({ listId: row.data.listId, message: copyNotice(named, copy.title) });
}

/**
 * Records the `fields` conflicts folded rows ask in. Recorded afresh: one may share its id with the
 * conflict being resolved, which must not take it along. On a failure the ones recorded go again
 * (unless a row is held on one).
 */
async function recordAsks(ctx: EngineContext, records: readonly ConflictRecord[]): Promise<Set<string>> {
  const recorded = new Set<string>();
  try {
    for (const record of records) {
      await ctx.center.record(record);
      recorded.add(record.id);
    }
  } catch (error) {
    await dropUnheld(ctx, recorded);
    throw error;
  }
  return recorded;
}

/**
 * Drops recorded conflicts no row is held on, each checked right before its drop: another call
 * may have recorded the same id and held a row on it (a resolution and a pass meeting the same
 * released row), and that row must not be left held on a missing conflict.
 */
export async function dropUnheld(ctx: EngineContext, ids: Iterable<string>): Promise<void> {
  for (const id of ids) {
    const held = [...ctx.store.getState().tables.tasks.values()].some((row) => row.sync?.held === id);
    if (!held) await ctx.center.drop(id).catch(() => undefined);
  }
}

/** The notices of the copies made, and the recorded conflicts no row was held on dropped. */
async function finish(ctx: EngineContext, recorded: ReadonlySet<string>, out: Settled): Promise<void> {
  for (const { listId, message } of out.notices) ctx.notice(listId, message);
  await dropUnheld(ctx, [...recorded].filter((cid) => !out.held.has(cid)));
}

/**
 * A `moveClash` choice, applied in one transaction that ends the hold. Only the location is
 * chosen: the rows keep their merged fields (decision 9 withdrawn: the move merges like a field).
 * `mine`: the task stays in the target (the conflict's list), so the next pass moves it from where
 * the cloud has it. `cloud`: it goes to the list the cloud has it in, with the subtasks that are
 * there too; its edits are sent there. In the same transaction every folded row of the subtree,
 * where it ends, is decided as a merge (`applyFolded`): a copy, or a `fields` conflict recorded
 * first. A subtask held on another conflict keeps that hold; its folded fields wait for it. Rows
 * whose parent went meanwhile go to the top level in the same write (#17, `liftOrphans`).
 */
export async function resolveMoveClash(ctx: EngineContext, conflict: Conflict, resolution: Resolution): Promise<void> {
  const option = resolution.kind === 'option' ? resolution.option : undefined;
  if (conflict.owner.kind !== 'list' || (option !== 'mine' && option !== 'cloud')) {
    throw new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
  }
  const listId = conflict.owner.id;
  const uid = conflict.object.key;
  const asksOf = (tables: Tables, plan: ClashPlan) =>
    plan.rows.flatMap((rid) => {
      const row = tables.tasks.get(rid);
      const choice = row && foldedChoice(row, conflict.id);
      if (!row || choice?.kind !== 'ask') return [];
      return [askRecord(tables, plan.listId, rid === plan.id ? plan.uid : row.data.task.uid, row, choice.fields)];
    });
  const before = ctx.store.getState();
  const planned = planClash(ctx, before.tables, before.index, listId, uid, option);
  const recorded = await recordAsks(ctx, planned ? asksOf(before.tables, planned) : []);
  const out: Settled = { notices: [], held: new Set() };
  try {
    ctx.write((tx) => {
      const { tables, index } = tx.state();
      const plan = planClash(ctx, tables, index, listId, uid, option);
      if (!plan) return;
      // Only this conflict's hold ends: a subtask held on another keeps it.
      const settle = (sync: TaskSync): TaskSync => (sync.held === conflict.id ? without(sync, 'held') : sync);
      const row = tables.tasks.get(plan.id)!;
      const sync = syncOf(row)!;
      if (!plan.home) {
        tx.setSync('tasks', plan.id, settle(sync));
      } else {
        const oldUid = row.data.task.uid;
        for (const cid of plan.along) {
          const child = tables.tasks.get(cid)!;
          const task = child.data.task.parentUid === oldUid ? { ...child.data.task, parentUid: plan.uid } : child.data.task;
          tx.putRow('tasks', cid, { data: { ...child.data, listId: plan.home, task }, sync: settle(syncOf(child)!), origin: child.origin });
        }
        // The location is the cloud's: its parent link and place there; every other field stays merged.
        const task = withParent({ ...row.data.task, uid: plan.uid, sortOrder: sync.base?.sortOrder ?? row.data.task.sortOrder }, sync.base?.parentUid);
        tx.putRow('tasks', plan.id, { data: { ...row.data, listId: plan.home, task }, sync: settle(sync), origin: row.origin });
      }
      for (const rid of plan.rows) applyFolded(ctx, tx, rid, recorded, out);
      liftOrphans(ctx, tx, plan.listId); // released: a parent gone meanwhile lifts it as a read would (#17)
    });
  } catch (error) {
    await dropUnheld(ctx, recorded); // the choice wasn't applied: nothing of it stays
    throw error;
  }
  await finish(ctx, recorded, out);
}

/** A task above the row in its list is held on its `moveClash`: that choice decides the row. */
function underClash(tables: Tables, index: StoreState['index'], row: Row<TaskRecord>): boolean {
  const listId = row.data.listId;
  const map = index.tasksByList.get(listId) ?? {};
  const ids = index.taskIdByUid.get(listId);
  const seen = new Set<string>();
  for (let uid = map[row.data.task.uid]?.parentUid; uid && !seen.has(uid); uid = map[uid]?.parentUid) {
    seen.add(uid);
    const pid = ids?.get(uid);
    const held = pid ? tables.tasks.get(pid)?.sync?.held : undefined;
    if (held && held === conflictId({ kind: 'list', id: listId }, uid, 'moveClash')) return true;
  }
  return false;
}

/** Stores with a `settleFolded` running: one at a time, so two never record and drop the same conflict. */
const settling = new WeakSet<object>();

/**
 * Folded fields still undecided in these lists, decided now as `resolveMoveClash` decides them:
 * a row held on another conflict when its move was chosen, once that one is resolved (or its hold
 * released), and a row whose `fields` conflict couldn't be stored. Rows still held, or under a task
 * held on its `moveClash`, wait. Until it is decided a folded row isn't sent (`moveTarget`,
 * `pushable`). A conflict that can't be stored leaves the rows for the next pass, and so does a
 * call made while another runs (a pass meeting a resolution's: the running one decides them).
 */
export async function settleFolded(ctx: EngineContext, listIds: readonly string[]): Promise<void> {
  if (settling.has(ctx.store)) return;
  settling.add(ctx.store);
  try {
    await settleNow(ctx, listIds);
  } finally {
    settling.delete(ctx.store);
  }
}

async function settleNow(ctx: EngineContext, listIds: readonly string[]): Promise<void> {
  const due = (tables: Tables, index: StoreState['index']) =>
    allTasks(tables)
      .filter(([, row]) => syncOf(row)?.folded && !row.sync?.held && listIds.includes(row.data.listId) && mine(ctx, row, tables) && !underClash(tables, index, row))
      .map(([id]) => id);
  const before = ctx.store.getState();
  const ids = due(before.tables, before.index);
  if (!ids.length) return;
  const asks = ids.flatMap((id) => {
    const row = before.tables.tasks.get(id)!;
    const choice = foldedChoice(row);
    return choice.kind === 'ask' ? [askRecord(before.tables, row.data.listId, row.data.task.uid, row, choice.fields)] : [];
  });
  let recorded: Set<string>;
  try {
    recorded = await recordAsks(ctx, asks);
  } catch (error) {
    ctx.log(`sync: task conflict not stored: ${errorCategory(error)}`);
    return;
  }
  const out: Settled = { notices: [], held: new Set() };
  try {
    ctx.write((tx) => {
      const { tables, index } = tx.state();
      for (const id of due(tables, index)) applyFolded(ctx, tx, id, recorded, out);
    });
  } catch (error) {
    await dropUnheld(ctx, recorded);
    throw error;
  }
  await finish(ctx, recorded, out);
}

/**
 * The choice on an `editedDeleted` task that was moved here (its claim is still in its source
 * list): the subtasks still moving with it follow. Restored, they are claimed as creates (the
 * source's read adopts any the cloud still has; they wait for it); accepted, the unchanged ones
 * leave the device (the source's read brings back any the cloud still has, where it has them).
 */
export function settleMoved(ctx: EngineContext, tx: Tx, listId: string, uid: string, restore: boolean): void {
  const { tables, index } = tx.state();
  const href = confirmedHref(ctx, tables, listId);
  const ids = index.taskIdByUid.get(listId);
  const rootId = ids?.get(uid);
  const root = rootId ? tables.tasks.get(rootId) : undefined;
  const from = root && syncOf(root)?.remote;
  if (!href || !from || from.etag || from.list === href) return;
  for (const child of descendantsOf(index.tasksByList.get(listId) ?? {}, uid)) {
    const id = ids?.get(child);
    const row = id ? tables.tasks.get(id) : undefined;
    const sync = row && syncOf(row);
    if (!id || !row || !sync?.remote?.etag || sync.remote.list === href || !mine(ctx, row)) continue;
    if (!restore) {
      // Only an unchanged one goes; one edited since the move keeps moving on its own.
      if (sync.base && sameTask(sync.base, row.data.task)) tx.purge('tasks', id);
      continue;
    }
    tx.setSync('tasks', id, { ...without(sync, 'base', 'uncertain', 'attempts'), remote: { list: sync.remote.list, href: sync.remote.href } });
  }
}
