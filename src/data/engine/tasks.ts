import { applyTaskChoices, defaultNewUid, sameFields, type FieldConflict, type Task, type TaskRecord } from '../../model';
import { outcomeOf } from '../backends/outcome';
import type { ListsBackend, Outcome, RemoteList, RemoteTask, TaskAddress, TaskRef } from '../backends/types';
import { errorCategory, errorText } from '../errorText';
import type { Row, Tables, Tx } from '../store/types';
import { conflictId } from '../sync/conflicts';
import { cloudFields, MERGE_ROUNDS, planMerge, serverAncestors, skippedNotice, type MergePlan, type StructureHold } from '../taskConflicts';
import { FALLBACK_MESSAGE } from './containers';
import { addCopy } from './copies';
import { checkStructure, holdStructure, liftBeforeSend, listBefore, sameConflict, taskConflict } from './holds';
import { reviewReadOnly } from './lists';
import { awaitsClash, fold, landed, leaveBackend, movesTouch, settleFolded, syncMoves } from './moves';
import {
  countAttempt, depthOf, endsPass, mine, passError, refuse, sameTask, StorageFailure, syncsAt, taskDirty, without, withParent,
  type EngineContext, type ListSync, type Pass, type StoredTaskSync, type TaskSync,
} from './types';
import { inTableOrder, rowsFrom, rowsIn, rowsMovingTo, strays } from './rows';

/** What one pass of the tasks step keeps; Tasks 6 and 7 read and extend it. */
export interface TaskRun {
  /** Lists read in full this pass (local id -> href): a row of one that the read lacks is gone. */
  readonly read: Map<string, string>;
  /** Lists whose read failed: nothing of theirs is sent this pass, and the next pass reads them again. */
  readonly unread: Set<string>;
  /**
   * Rows a hold couldn't be stored for (or no longer applied to once its conflict was): not sent
   * this pass, so the next pass meets the case again.
   */
  readonly waiting: Set<string>;
  /**
   * Cloud copies a read found of tasks moving between other lists (by uid; not added as rows): a
   * move whose source lacks the task looks here for where the cloud put it (#22).
   */
  readonly elsewhere: Map<string, { listId: string; cloud: RemoteTask }>;
  /** Rows moving out of a list whose read this pass still had their server copy (by row id). */
  readonly atSource: Set<string>;
  /**
   * Copies a merge made after the reads (decision 13), and the siblings renumbered for them (by row
   * id): sent by their list's push this pass.
   */
  readonly copies: string[];
}

/** A synced list the step works on. */
export interface SyncedList {
  id: string;
  href: string;
  listed: RemoteList;
}

/** What `reconcileTask` needs besides the transaction. */
export interface ReconcileContext {
  readonly backendId: string;
  /** The list the cloud copy was read from: a new row goes there. */
  readonly listId: string;
  /** Called inside the transaction: shown only once it committed (`reconcileContext`). */
  notice(listId: string, message: string): void;
  /** The fields a recorded `fields` conflict asks about (none: not recorded). */
  heldFields(conflictId: string): readonly FieldConflict[];
}

/**
 * What `reconcileTask` did to the row:
 * - `unchanged`: nothing (the cloud didn't change, or there was nothing to do);
 * - `added`: a new row for a cloud task;
 * - `taken`: a clean row took the cloud copy as data and base;
 * - `adopted`: the cloud copy is one of the row's lost writes (`uncertain`): it became the base;
 * - `merged`: a dirty row was merged onto the cloud copy (now its base); it stays dirty. A complex
 *   clash took the cloud's values and made my version a new row, `copy` (decision 13; with the
 *   siblings renumbered for it);
 * - `settled`: a merge ended the row's pending change (taken, restored or purged; see `notice`);
 * - `purged`: the row left the device (deleted on both sides, or a clean row gone in the cloud);
 * - `recreate`: an unconfirmed create isn't on the server: its candidates went, it is sent again;
 * - `hold`: the merge holds the row on `plan.conflict`; nothing was changed (record it first);
 * - `held`: the same, applied for the conflict `holdOn` names (the cloud copy as base, the merge
 *   as data; the caller sets `held`).
 */
export type ReconcileResult =
  | { kind: 'unchanged' | 'taken' | 'adopted' | 'settled' | 'purged' | 'recreate' }
  | { kind: 'merged'; copy?: { id: string; renumbered: string[] } }
  | { kind: 'added'; id: string }
  | { kind: 'hold' | 'held'; plan: MergePlan };

type Next = 'next' | 'stop';

const tasksOf = (ctx: EngineContext) => ctx.store.getState().tables.tasks;
const syncOf = (row: Row<TaskRecord>) => row.sync as TaskSync | undefined;
const originOf = (row: Row<TaskRecord>) => row.origin as { ics: string } | undefined;
const hrefOf = (tables: Tables, listId: string) => (tables.lists.get(listId)?.sync as ListSync | undefined)?.remote?.href;
const refOf = (remote: NonNullable<TaskSync['remote']>): TaskRef => ({ list: remote.list, href: remote.href, etag: remote.etag ?? '' });

// -- reconciling one row with the cloud ------------------------------------------------------------

/**
 * Brings one row in line with its cloud copy (catalogue §2–3), against the row as it is in `tx`
 * (never a copy taken before a request). `row` undefined: a cloud task the device doesn't have.
 * `cloud` 'gone': missing from a full read of its list, or from its address.
 *
 * The etag unchanged: nothing. A copy that is one of the row's lost writes (`uncertain`, by
 * `sameTask`) is adopted as the base. A clean row takes the cloud; a dirty one is merged three ways
 * (`planMerge`: base, the row, the cloud), the merge becoming its data and the cloud its base. A
 * row whose merge waits for a moveClash choice (`awaitsClash`) is folded instead (`fold`, #22).
 * Gone: a tombstone (#16) and a clean row are purged, an unconfirmed create is sent again, a
 * dirty row is planned as edited here and deleted there (#14: a hold).
 *
 * A hold changes nothing, unless `holdOn` is the id of the conflict it holds on (recorded by now):
 * then the plan is applied for the hold (`held`).
 */
export function reconcileTask(
  tx: Tx, row: Row<TaskRecord> | undefined, cloud: RemoteTask | 'gone', context: ReconcileContext, holdOn?: string,
): ReconcileResult {
  if (!row) {
    if (cloud === 'gone') return { kind: 'unchanged' };
    const id = tx.newId();
    const sync: TaskSync = { backend: context.backendId, remote: cloud.ref, base: cloud.task };
    tx.putRow('tasks', id, { data: { id, listId: context.listId, task: cloud.task }, sync, origin: cloud.origin });
    return { kind: 'added', id };
  }
  const id = row.data.id;
  const sync: TaskSync = syncOf(row) ?? { backend: context.backendId };
  const listHref = hrefOf(tx.state().tables, row.data.listId);
  if (cloud === 'gone') return reconcileGone(tx, row, sync, listHref, context, holdOn);
  if (sync.remote?.etag === cloud.ref.etag && sync.remote.href === cloud.ref.href) return { kind: 'unchanged' };

  const candidate = sync.uncertain?.find((sent) => sameTask(sent, cloud.task));
  if (candidate) {
    // A write whose answer was lost made this copy: it is the base now, no merge.
    const data = !sync.deleted && sameFields(row.data.task, candidate) ? { ...row.data, task: cloud.task } : row.data;
    tx.putRow('tasks', id, { data, sync: confirmed(sync, cloud), origin: cloud.origin });
    return { kind: 'adopted' };
  }
  if (!taskDirty(row, listHref)) {
    tx.putRow('tasks', id, { data: { ...row.data, task: cloud.task }, sync: confirmed(sync, cloud), origin: cloud.origin });
    return { kind: 'taken' };
  }
  if (awaitsClash(tx.state().tables, tx.state().index, row)) {
    fold(tx, id, cloud); // decided once the move is chosen (#22)
    return { kind: 'merged' };
  }
  const plan = planMerge({
    base: sync.base ?? sync.uncertain?.at(-1),
    local: sync.deleted ? undefined : row.data.task,
    fresh: { url: cloud.ref.href, etag: cloud.ref.etag, ics: cloud.origin.ics, task: cloud.task },
    reason: sync.deleted?.reason,
    named: (sync.base ?? cloud.task).title,
    recordable: true,
    editDuringWrite: false,
    newUid: defaultNewUid,
  });
  return applyPlan(tx, row, sync, cloud, plan, context, holdOn);
}

/** The row's sync confirmed at the cloud copy: its address, etag and task as base; lost writes gone. */
function confirmed(sync: TaskSync, cloud: RemoteTask): TaskSync {
  return { ...without(sync, 'uncertain', 'attempts'), remote: cloud.ref, base: cloud.task };
}

function reconcileGone(
  tx: Tx, row: Row<TaskRecord>, sync: TaskSync, listHref: string | undefined, context: ReconcileContext, holdOn: string | undefined,
): ReconcileResult {
  const id = row.data.id;
  if (sync.deleted) {
    // A create that may have landed is read at its address before its delete (`pushDelete`).
    if (!sync.remote?.etag && sync.uncertain?.length) return { kind: 'unchanged' };
    tx.purge('tasks', id); // #16: deleted on both sides
    return { kind: 'purged' };
  }
  if (!sync.remote?.etag) {
    if (!sync.uncertain?.length) return { kind: 'unchanged' }; // not sent yet
    tx.setSync('tasks', id, without(sync, 'uncertain')); // the lost create never landed: sent again
    return { kind: 'recreate' };
  }
  if (!taskDirty(row, listHref)) {
    tx.purge('tasks', id);
    return { kind: 'purged' };
  }
  const plan = planMerge({
    base: sync.base,
    local: row.data.task,
    fresh: null,
    reason: undefined,
    named: (sync.base ?? row.data.task).title,
    recordable: true,
    editDuringWrite: false,
    newUid: defaultNewUid,
  });
  return applyPlan(tx, row, sync, undefined, plan, context, holdOn);
}

/**
 * A merge plan applied to the row. A `hold` changes nothing unless `holdOn` names its conflict:
 * then the fresh copy is the base (gone: none, the address stays claimed for a restore) and the
 * merge the data, conflicted fields showing the local value. A plan's `copy` (decision 13) is
 * created in the same transaction as the merged row; its notice shows once that committed.
 */
function applyPlan(
  tx: Tx, row: Row<TaskRecord>, sync: TaskSync, cloud: RemoteTask | undefined, plan: MergePlan, context: ReconcileContext,
  holdOn: string | undefined,
): ReconcileResult {
  const id = row.data.id;
  if (plan.next === 'hold') {
    const cid = conflictId({ kind: 'list', id: row.data.listId }, row.data.task.uid, plan.conflict!.kind);
    if (holdOn !== cid) return { kind: 'hold', plan };
    const data = plan.local ? { ...row.data, task: plan.local } : row.data;
    const kept = without(sync, 'uncertain');
    if (plan.base) {
      tx.putRow('tasks', id, { data, sync: { ...kept, remote: cloud?.ref ?? sync.remote, base: plan.base.task }, origin: { ics: plan.base.ics } });
    } else {
      const rest: TaskSync = without(kept, 'base', 'remote');
      if (sync.remote) rest.remote = { list: sync.remote.list, href: sync.remote.href };
      tx.putRow('tasks', id, { data, sync: rest, origin: row.origin });
    }
    return { kind: 'held', plan };
  }
  const remote = cloud?.ref ?? sync.remote;
  if (plan.next === 'write') {
    // The merge becomes the row (still dirty, sent by the push), the fresh copy its base.
    const base = plan.base!;
    let data = plan.local ? { ...row.data, task: plan.local } : row.data;
    let next: TaskSync = { ...without(sync, 'uncertain'), remote, base: base.task };
    const held = conflictId({ kind: 'list', id: row.data.listId }, row.data.task.uid, 'fields');
    if (plan.copy && sync.held === held) {
      // Decision 13 on a row held on its own `fields` conflict: the held fields clash too, so the
      // original takes the cloud's value for them as well (mine is in the copy) and the hold ends.
      // The conflict, held by no row now, goes at the end of the pass (`reviewHolds`).
      // Which fields it holds is unknown when its conflict is gone: then the original takes the
      // cloud's copy whole (its place and parent stay), so mine is never sent over the cloud's value.
      const recorded = context.heldFields(held);
      const fields = cloudFields(recorded, base.task);
      const task = recorded.length
        ? applyTaskChoices(data.task, fields, Object.fromEntries(fields.map((f) => [f.field, 'cloud' as const])))
        : withParent({ ...base.task, uid: data.task.uid, sortOrder: data.task.sortOrder }, data.task.parentUid);
      data = { ...data, task };
      next = without(next, 'held');
    }
    tx.putRow('tasks', id, { data, sync: next, origin: { ics: base.ics } });
    if (!plan.copy) return { kind: 'merged' };
    const copy = addCopy(tx, row.data.listId, data.task.uid, plan.copy);
    if (plan.notice) context.notice(row.data.listId, plan.notice);
    return { kind: 'merged', copy };
  }
  if (plan.notice) context.notice(row.data.listId, plan.notice);
  if (!plan.base || !plan.local) {
    tx.purge('tasks', id);
    return { kind: 'settled' };
  }
  // The pending change ends: the row is the cloud's copy (a skipped Clear comes back, #24).
  const next: TaskSync = { ...without(sync, 'uncertain', 'deleted', 'attempts', 'refused'), remote, base: plan.base.task };
  tx.putRow('tasks', id, { data: { ...row.data, task: plan.local }, sync: next, origin: { ics: plan.base.ics } });
  return { kind: 'settled' };
}

// -- the step --------------------------------------------------------------------------------------

/**
 * The tasks step of a pass, after the lists step: rows moved across locations leave this backend
 * (`leaveBackend`), then every listed list due a read is read and its rows reconciled
 * (`reconcileTask`), then each list's changes are pushed (`pushList`). Lists the listing didn't
 * confirm, gone or deleted lists (Task 4 deletes those) are left alone.
 */
export async function syncTasks(ctx: EngineContext, backend: ListsBackend, pass: Pass): Promise<void> {
  if (!pass.listed) return; // no listing this pass: nothing is known about the lists
  const run: TaskRun = { read: new Map(), unread: new Set(), waiting: new Set(), elsewhere: new Map(), atSource: new Set(), copies: [] };
  leaveBackend(ctx); // rows moved across locations: a create there, a delete here
  const lists = syncedLists(ctx, pass);
  try {
    await settleFolded(ctx, lists.map((list) => list.id)); // a moveClash's fields still undecided (decision 13)
    for (const list of lists) {
      if (dueRead(ctx, pass, list)) await pullList(ctx, backend, run, list);
    }
    if (backend.moveTask) {
      await syncMoves(ctx, backend, run, lists, {
        pull: (list) => pullList(ctx, backend, run, list),
        reconcile: (list, id, cloud) => reconcileNow(ctx, run, list, id, cloud),
        failed: (id, outcome, message) => failed(ctx, id, outcome, message),
      });
    }
    for (const list of lists) if (run.read.has(list.id) && !run.unread.has(list.id)) pass.pulled?.add(list.id); // `relocate.ts`
    for (const list of lists) await pushList(ctx, backend, pass, run, list);
  } finally {
    await reviewReadOnly(ctx, pass); // refused rows (#30)
  }
}

/** The listed lists of this backend whose tasks sync this pass, in listing order. */
function syncedLists(ctx: EngineContext, pass: Pass): SyncedList[] {
  const out: SyncedList[] = [];
  const lists = ctx.store.getState().tables.lists;
  for (const [id, listed] of pass.listed ?? []) {
    const sync = lists.get(id)?.sync as ListSync | undefined;
    if (!sync?.remote || sync.backend !== ctx.backendId || sync.deleted || pass.gone.has(id)) continue;
    out.push({ id, href: sync.remote.href, listed });
  }
  return out;
}

/**
 * A list is read when its listing token differs from the one its tasks were last read at (or
 * either is missing: never read, or a server without tokens), when it has rows to send or a move
 * in or out of it, while it moves to the device, or on a full pass.
 */
function dueRead(ctx: EngineContext, pass: Pass, list: SyncedList): boolean {
  const sync = ctx.store.getState().tables.lists.get(list.id)?.sync as ListSync | undefined;
  if (pass.full || sync?.relocating) return true; // moving to the device: it goes only after a pass that read it
  const read = sync?.remote?.contentToken;
  if (list.listed.token === undefined || read === undefined || read !== list.listed.token) return true;
  const tables = ctx.store.getState().tables;
  return rowsIn(ctx.store, tables, list.id).some(([, row]) => pushable(ctx, row, list)) || movesTouch(ctx, list.id, list.href);
}

/**
 * Reads the list's tasks and reconciles every row with them, in one transaction against the rows
 * as they are then, with the structural checks (#17, #18, #20). Then the holds that found are
 * recorded and applied, each against the row as it is once its conflict is stored. A failed read
 * changes nothing (the list is read again next pass); offline and sign-in failures end the pass.
 */
async function pullList(ctx: EngineContext, backend: ListsBackend, run: TaskRun, list: SyncedList): Promise<void> {
  let contents: RemoteTask[];
  try {
    contents = await backend.readContents({ href: list.href });
  } catch (error) {
    const outcome = outcomeOf(error);
    ctx.log(`sync: task read failed: ${errorCategory(error)}`);
    if (endsPass(outcome)) throw error;
    run.unread.add(list.id);
    if (outcome !== 'gone') ctx.stall(); // gone: the next listing finds the list gone (#28)
    return;
  }
  const context = reconcileContext(ctx, list.id);
  const holds: { id: string; cloud: RemoteTask | 'gone'; plan: MergePlan }[] = [];
  const note = (id: string | undefined, cloud: RemoteTask | 'gone', result: ReconcileResult) => {
    if (id && result.kind === 'hold') holds.push({ id, cloud, plan: result.plan });
  };
  let found: StructureHold[] = [];
  ctx.write((tx) => {
    const tables = tx.state().tables;
    const before = listBefore(ctx, tables, list.id);
    const byHref = new Map<string, string>();
    const byUid = new Map<string, string>();
    const movedHere = new Map<string, string>();
    const away = new Set<string>();
    const listRows = rowsIn(ctx.store, tables, list.id);
    const added: string[] = [];
    // The rows the read can be about: in the list, claimed or copied there, or elsewhere moving.
    const candidates = inTableOrder(
      ctx.store, tables, listRows, rowsFrom(ctx.store, tables, list.href), rowsMovingTo(ctx.store, tables, list.href), strays(ctx.store, tables, ctx.backendId),
    );
    for (const [id, row] of candidates) {
      if (!mine(ctx, row, tables)) continue;
      const remote = syncOf(row)?.remote;
      const here = row.data.listId === list.id;
      if (remote?.etag) {
        if (remote.list === list.href) byHref.set(remote.href, id);
        // Moved here (the cloud moved it here too), or a MOVE to here may have landed (`moving`,
        // whatever list the row is in now): matched by uid, adopted where it is.
        else if (here || remote.moving?.list === list.href) movedHere.set(row.data.task.uid, id);
        // (By its server copy's uid: a reminted row's differs from the row's.)
        else if (!row.sync?.deleted && remote.list !== hrefOf(tables, row.data.listId)) away.add(syncOf(row)?.base?.uid ?? row.data.task.uid);
      } else if (here || remote?.list === list.href) {
        byUid.set(row.data.task.uid, id); // a create not confirmed yet (claimed here, or here now)
      }
    }
    const seen = new Set<string>();
    for (const cloud of contents) {
      const matched = byHref.get(cloud.ref.href) ?? byUid.get(cloud.task.uid);
      const moved = matched ? undefined : movedHere.get(cloud.task.uid);
      const id = matched ?? moved;
      if (!id && away.has(cloud.task.uid)) {
        run.elsewhere.set(cloud.task.uid, { listId: list.id, cloud }); // where the cloud put a moving task (#22)
        continue;
      }
      if (id) seen.add(id);
      if (matched && byHref.get(cloud.ref.href) === matched && tables.tasks.get(matched)?.data.listId !== list.id) run.atSource.add(matched);
      const before = moved ? tx.raw('tasks', moved) : undefined;
      const result = reconcileTask(tx, id ? tx.raw('tasks', id) : undefined, cloud, context);
      if (result.kind === 'added') added.push(result.id);
      note(id, cloud, result);
      if (before) landed(ctx, tx, before);
    }
    for (const [id] of listRows) {
      const row = seen.has(id) ? undefined : tx.raw('tasks', id);
      // Rows in another list now are moves (moves.ts), and a row whose MOVE may have landed
      // elsewhere (`moving`) is found there: the read says nothing about them.
      const remote = row && syncOf(row)?.remote;
      if (!row || !mine(ctx, row) || row.data.listId !== list.id || remote?.list !== list.href || remote.moving) continue;
      note(id, 'gone', reconcileTask(tx, row, 'gone', context));
    }
    const row = tx.raw('lists', list.id);
    const sync = row?.sync as ListSync | undefined;
    const token = list.listed.token;
    if (sync?.remote && (sync.remote.token !== token || sync.remote.contentToken !== token)) {
      const remote = without(sync.remote, 'token', 'contentToken');
      tx.setSync('lists', list.id, { ...sync, remote: token === undefined ? remote : { ...remote, token, contentToken: token } } as ListSync);
    }
    found = checkStructure(ctx, tx, list.id, list.href, before, contents, [...listRows.map(([id]) => id), ...added]);
  });
  context.flush();
  run.read.set(list.id, list.href);
  for (const hold of holds) await holdMerge(ctx, run, list, hold.id, hold.cloud, hold.plan);
  await holdStructure(ctx, list.id, list.href, found, run.waiting);
}

/**
 * A merge that holds the row (#3–#11 overlaps, #14, #15): its conflict is recorded, then the row
 * as it is by then is merged again and held (an edit meanwhile is kept; if it ended the conflict,
 * the merge applies and the conflict goes). Not held: the row waits this pass.
 */
async function holdMerge(ctx: EngineContext, run: TaskRun, list: SyncedList, id: string, cloud: RemoteTask | 'gone', plan: MergePlan): Promise<void> {
  const row = tasksOf(ctx).get(id);
  if (!row) return;
  const conflict = taskConflict(ctx.store.getState().tables, row.data.listId, row.data.task.uid, plan.conflict!);
  const context = reconcileContext(ctx, list.id);
  const held = await ctx.hold('tasks', id, conflict, (tx) => {
    const now = tx.raw('tasks', id);
    const result = now && reconcileTask(tx, now, cloud, context, conflict.id);
    // Changed meanwhile into a complex clash: its copy goes out this pass too.
    if (result?.kind === 'merged' && result.copy) run.copies.push(result.copy.id, ...result.copy.renumbered);
    if (!now || result?.kind !== 'held') return false;
    const wanted = taskConflict(tx.state().tables, now.data.listId, now.data.task.uid, result.plan.conflict!);
    return sameConflict(wanted, conflict) || wanted;
  });
  context.flush();
  if (!held) run.waiting.add(id);
}

/**
 * The context `reconcileTask` runs with inside a transaction. Its notices wait until `flush`, called
 * once the transaction committed: one that throws drops them (its copy was never stored).
 */
function reconcileContext(ctx: EngineContext, listId: string): ReconcileContext & { flush(): void } {
  const pending: { listId: string; message: string }[] = [];
  return {
    backendId: ctx.backendId,
    listId,
    notice: (id, message) => void pending.push({ listId: id, message }),
    heldFields: (id) => ctx.center.getSnapshot().conflicts.find((c) => c.id === id && c.kind === 'fields')?.fields ?? [],
    flush: () => {
      for (const { listId: id, message } of pending.splice(0)) ctx.notice(id, message);
    },
  };
}

/**
 * The row has something to send to `list` now: it is dirty and not held, refused, waiting or with
 * a moveClash's folded fields undecided (`settleFolded`), it is not a move (moves.ts sends those),
 * and it is not a create with a blank title (never written).
 */
function pushable(ctx: EngineContext, row: Row<TaskRecord>, list: SyncedList, run?: TaskRun): boolean {
  const sync = syncOf(row);
  if (row.data.listId !== list.id || !mine(ctx, row) || !syncsAt(ctx, list.id, list.href)) return false;
  if (sync?.held || sync?.refused || sync?.folded || run?.waiting.has(row.data.id)) return false;
  if (sync?.remote && (sync.remote.list !== list.href || sync.remote.moving)) return false; // a move (or one that may have landed)
  if (!taskDirty(row, list.href)) return false;
  return !!sync?.remote?.etag || !!sync?.deleted || row.data.task.title.trim() !== '';
}

// -- pushing ---------------------------------------------------------------------------------------

/**
 * The list's changes: creates and updates by tree depth (parents first), then deletes by their
 * number of server ancestors (parents first). Read-only lists, lists whose read failed, lists
 * whose fields conflict couldn't be stored and lists moving to the device send nothing. A
 * transient failure (or the device store failing) stops the list until the next pass; a refusal
 * lets the other rows go.
 */
async function pushList(ctx: EngineContext, backend: ListsBackend, pass: Pass, run: TaskRun, list: SyncedList): Promise<void> {
  const row = ctx.store.getState().tables.lists.get(list.id);
  if (!row || row.data.readOnly || list.listed.readOnly || run.unread.has(list.id) || pass.unheld.has(list.id)) return;
  if (!syncsAt(ctx, list.id, list.href)) return; // kept on this iPhone (or recreated) since the pass began
  if (row.sync?.relocating) return; // moving to the device: pulled, never pushed (`relocate.ts`)
  try {
    for (const id of writeOrder(ctx, run, list)) {
      if ((await pushWrite(ctx, backend, run, list, id)) === 'stop') return;
    }
    // Copies a 412's merge made meanwhile (decision 13), and the siblings renumbered for them, go
    // out in this pass too.
    for (let id = nextCopy(ctx, run, list); id !== undefined; id = nextCopy(ctx, run, list)) {
      if ((await pushWrite(ctx, backend, run, list, id)) === 'stop') return;
    }
    const { ids, server } = deleteOrder(ctx, list);
    const blocked = new Set<string>();
    for (const id of ids) {
      if ((await pushDelete(ctx, backend, run, list, id, server, blocked)) === 'stop') return;
    }
  } catch (error) {
    if (!(error instanceof StorageFailure)) throw error;
    ctx.log('sync: task changes not stored');
    ctx.stall();
  }
}

/** The next of `run.copies` in the list, taken off it (those of other lists stay for theirs). */
function nextCopy(ctx: EngineContext, run: TaskRun, list: SyncedList): string | undefined {
  const tasks = tasksOf(ctx);
  const at = run.copies.findIndex((id) => tasks.get(id)?.data.listId === list.id);
  return at < 0 ? undefined : run.copies.splice(at, 1)[0];
}

/** The list's creates and updates, parents first. */
function writeOrder(ctx: EngineContext, run: TaskRun, list: SyncedList): string[] {
  const { tables, index } = ctx.store.getState();
  const map = index.tasksByList.get(list.id) ?? {};
  return rowsIn(ctx.store, tables, list.id)
    .filter(([, row]) => !row.sync?.deleted && pushable(ctx, row, list, run))
    .map(([id, row]) => ({ id, depth: depthOf(map, row.data.task.uid) }))
    .sort((a, b) => a.depth - b.depth)
    .map(({ id }) => id);
}

/** The list's deletes, parents first by the server's parents (the bases). */
function deleteOrder(ctx: EngineContext, list: SyncedList): { ids: string[]; server: Map<string, { task: Task }> } {
  const rows = rowsIn(ctx.store, ctx.store.getState().tables, list.id).filter(([, row]) => mine(ctx, row));
  const server = new Map<string, { task: Task }>();
  for (const [, row] of rows) {
    const base = syncOf(row)?.base;
    if (base) server.set(base.uid, { task: base });
  }
  const ids = rows
    .filter(([, row]) => row.sync?.deleted)
    .map(([id, row]) => ({ id, depth: serverAncestors(server, row.data.task.uid).length }))
    .sort((a, b) => a.depth - b.depth)
    .map(({ id }) => id);
  return { ids, server };
}

/** A parent the row needs on the server is a create not confirmed (waiting, held or refused): the row waits. */
function parentWaits(ctx: EngineContext, list: SyncedList, row: Row<TaskRecord>): boolean {
  const parentUid = row.data.task.parentUid;
  if (!parentUid) return false;
  const { tables, index } = ctx.store.getState();
  const parentId = index.taskIdByUid.get(list.id)?.get(parentUid);
  const parent = parentId ? tables.tasks.get(parentId) : undefined;
  return !!parent && !syncOf(parent)?.remote?.etag;
}

/**
 * After awaiting the store, right before a request: the row is still this backend's (it has its
 * sync) and its list still syncs at the href the pass works on (a resolution such as Keep on This
 * iPhone may have run meanwhile).
 */
function stillSent(ctx: EngineContext, list: SyncedList, id: string): boolean {
  const row = tasksOf(ctx).get(id);
  return !!row?.sync && row.sync.backend === ctx.backendId && syncsAt(ctx, list.id, list.href);
}

/**
 * One create or update. The payload is stored as a candidate (`uncertain`; a create's claimed
 * address with it) before the request. A 412 reads the fresh copy and reconciles with it (a lost
 * write is adopted, else merged) and writes again, at most `MERGE_ROUNDS` times; a taken file name
 * gets one fresh name per pass.
 */
async function pushWrite(ctx: EngineContext, backend: ListsBackend, run: TaskRun, list: SyncedList, id: string): Promise<Next> {
  let rounds = 0;
  let renamed = false;
  for (;;) {
    liftBeforeSend(ctx, list.id, id); // #17
    const row = tasksOf(ctx).get(id);
    if (!row || row.sync?.deleted || !pushable(ctx, row, list, run) || parentWaits(ctx, list, row)) return 'next';
    const sync = syncOf(row);
    const next = row.data.task;
    const create = !sync?.remote?.etag;
    if (!create && sameTask(sync!.base!, next)) return 'next'; // nothing of the fields to send
    const address = storeCandidate(ctx, backend, list, id, next);
    await ctx.stored();
    if (!stillSent(ctx, list, id)) return 'next';
    const result = create
      ? await backend.createTask(address, next, originOf(row))
      : await backend.updateTask(refOf(sync!.remote!), originOf(row)!, sync!.base!, next);
    if (result.ok) {
      written(ctx, id, next, result.value);
      return 'next';
    }
    const { outcome } = result;
    ctx.log(`sync: task ${create ? 'create' : 'update'} failed: ${outcome}`);
    if (endsPass(outcome)) throw passError(outcome); // the candidate stays: the write may have landed
    if (outcome === 'transient') return failed(ctx, id, outcome, result.message); // so may a 5xx's (a 502 or 504): it stays too
    dropCandidate(ctx, id, next);
    if (outcome === 'stale' || outcome === 'gone') {
      if (rounds++ >= MERGE_ROUNDS) return 'next'; // the server keeps changing it: the edit waits
      if (outcome === 'gone') await reconcileNow(ctx, run, list, id, 'gone');
      else if ((await refetch(ctx, backend, run, list, id, address)) === 'stop') return 'stop';
      continue;
    }
    if (outcome === 'taken') {
      // Another task has this file name: a fresh one, stored with the next candidate.
      ctx.write((tx) => {
        const now = tx.raw('tasks', id);
        const s = now && syncOf(now);
        if (s) tx.setSync('tasks', id, { ...s, remote: backend.claimTask({ href: list.href }, next.uid, true) });
      });
      if (renamed) return 'next'; // the next pass tries the new name
      renamed = true;
      continue;
    }
    return failed(ctx, id, outcome, result.message);
  }
}

/** Stores the write's payload as a candidate (and a create's claimed address) before it is sent. */
function storeCandidate(ctx: EngineContext, backend: ListsBackend, list: SyncedList, id: string, next: Task): TaskAddress {
  let address: TaskAddress | undefined;
  ctx.write((tx) => {
    const row = tx.raw('tasks', id)!;
    const sync: TaskSync = syncOf(row) ?? { backend: ctx.backendId };
    const remote = sync.remote ?? backend.claimTask({ href: list.href }, next.uid);
    address = { list: remote.list, href: remote.href };
    tx.setSync('tasks', id, { ...sync, remote, uncertain: [...(sync.uncertain ?? []), next] });
  });
  return address!;
}

/** The write landed: the result is the base; the local copy takes it only if unchanged meanwhile. */
function written(ctx: EngineContext, id: string, sent: Task, value: RemoteTask): void {
  ctx.write((tx) => {
    const row = tx.raw('tasks', id);
    // Unlinked meanwhile (its list kept on this iPhone): the device copy stays as it is.
    if (!row?.sync || row.sync.backend !== ctx.backendId) return;
    // A parent kept despite a cycle (#20) ends once sent.
    const rest = without(syncOf(row)! as StoredTaskSync, 'uncertain', 'attempts', 'refused', 'acceptedParent', 'folded', 'seed');
    const sync: TaskSync = { ...rest, remote: value.ref, base: value.task };
    // Unchanged since it was sent: the server's stamps land locally. An edit made meanwhile stays dirty.
    const data = !sync.deleted && sameFields(row.data.task, sent) ? { ...row.data, task: value.task } : row.data;
    tx.putRow('tasks', id, { data, sync, origin: value.origin });
  });
}

/** This write's candidate goes: the server answered, so it didn't land as sent. */
function dropCandidate(ctx: EngineContext, id: string, sent: Task): void {
  ctx.write((tx) => {
    const row = tx.raw('tasks', id);
    const sync = row && syncOf(row);
    if (!sync?.uncertain) return;
    const rest = [...sync.uncertain];
    let at = rest.lastIndexOf(sent);
    if (at < 0) at = rest.map((task) => sameFields(task, sent)).lastIndexOf(true);
    if (at < 0) return;
    rest.splice(at, 1);
    tx.setSync('tasks', id, rest.length ? { ...sync, uncertain: rest } : without(sync, 'uncertain'));
  });
}

/**
 * After a 412: reads the row's copy at `address` and reconciles with it. A failed read counts an
 * attempt on the row (offline and sign-in end the pass), like the write it follows.
 */
async function refetch(ctx: EngineContext, backend: ListsBackend, run: TaskRun, list: SyncedList, id: string, address: TaskAddress): Promise<Next> {
  let fresh: RemoteTask | 'gone';
  try {
    fresh = await backend.readTask({ list: address.list, href: address.href });
  } catch (error) {
    const outcome = outcomeOf(error);
    ctx.log(`sync: task read failed: ${errorCategory(error)}`);
    if (endsPass(outcome)) throw error;
    return failed(ctx, id, 'transient', errorText(error));
  }
  const row = tasksOf(ctx).get(id);
  // Another task at the address: this one isn't there.
  if (fresh !== 'gone' && row && fresh.task.uid !== row.data.task.uid) fresh = 'gone';
  await reconcileNow(ctx, run, list, id, fresh);
  return 'next';
}

/** Reconciles the row with a copy read now; a hold is recorded and applied before this returns. */
async function reconcileNow(ctx: EngineContext, run: TaskRun, list: SyncedList, id: string, cloud: RemoteTask | 'gone'): Promise<void> {
  const context = reconcileContext(ctx, list.id);
  const result = ctx.write((tx) => {
    const row = tx.raw('tasks', id);
    return row && mine(ctx, row) ? reconcileTask(tx, row, cloud, context) : undefined;
  });
  context.flush();
  if (result?.kind === 'merged' && result.copy) run.copies.push(result.copy.id, ...result.copy.renumbered);
  if (result?.kind === 'hold') await holdMerge(ctx, run, list, id, cloud, result.plan);
}

/**
 * One delete, with the base etag. A held, refused or waiting delete holds the deletes of its
 * subtree (`blocked`, by server uid). A tombstone never confirmed is purged without a request,
 * unless a create of it may have landed (`uncertain`): its address is read first.
 */
async function pushDelete(
  ctx: EngineContext, backend: ListsBackend, run: TaskRun, list: SyncedList, id: string,
  server: ReadonlyMap<string, { task: Task }>, blocked: Set<string>,
): Promise<Next> {
  let rounds = 0;
  for (;;) {
    const row = tasksOf(ctx).get(id);
    const sync = row && syncOf(row);
    if (!row || !sync?.deleted || sync.backend !== ctx.backendId) return 'next';
    const uid = row.data.task.uid;
    // A moved row's delete goes to where it is; one whose MOVE may have landed waits to be found.
    const waits = sync.held || sync.refused || run.waiting.has(id) || sync.remote?.moving;
    if (waits || serverAncestors(server, uid).some((parent) => blocked.has(parent))) {
      blocked.add(uid);
      return 'next';
    }
    const remote = sync.remote;
    if (!remote?.etag) {
      if (!remote || !sync.uncertain?.length) {
        purge(ctx, id); // never made
        return 'next';
      }
      // A create that may have landed: the same task at its address is adopted, then deleted.
      let fresh: RemoteTask | 'gone';
      try {
        fresh = await backend.readTask({ list: remote.list, href: remote.href });
      } catch (error) {
        const outcome = outcomeOf(error);
        ctx.log(`sync: task read failed: ${errorCategory(error)}`);
        if (endsPass(outcome)) throw error;
        ctx.stall();
        return 'stop';
      }
      if (fresh === 'gone' || fresh.task.uid !== uid) {
        purge(ctx, id);
        return 'next';
      }
      await reconcileNow(ctx, run, list, id, fresh);
      continue;
    }
    if (sync.deleted.reason === 'clear' && sync.base && hasOpenChild(ctx, list.id, uid)) {
      skipClear(ctx, id);
      return 'next';
    }
    await ctx.stored();
    if (!stillSent(ctx, list, id)) return 'next';
    const result = await backend.removeTask(refOf(remote));
    if (result.ok) {
      deleted(ctx, id);
      return 'next';
    }
    const { outcome } = result;
    ctx.log(`sync: task delete failed: ${outcome}`);
    if (endsPass(outcome)) throw passError(outcome);
    if (outcome === 'gone') {
      purge(ctx, id);
      return 'next';
    }
    if (outcome === 'stale') {
      if (rounds++ >= MERGE_ROUNDS) {
        blocked.add(uid);
        return 'next';
      }
      if ((await refetch(ctx, backend, run, list, id, remote)) === 'stop') return 'stop';
      continue;
    }
    blocked.add(uid);
    return failed(ctx, id, outcome, result.message);
  }
}

/** The list has an open task under `uid` here (one the cloud added: a Clear deletes the subtree). */
function hasOpenChild(ctx: EngineContext, listId: string, uid: string): boolean {
  const tasks = ctx.store.getState().index.tasksByList.get(listId) ?? {};
  return Object.values(tasks).some((task) => task.parentUid === uid && !task.completed);
}

/** #24: a Clear never deletes a task with an open subtask: it comes back as the server has it, with a notice. */
function skipClear(ctx: EngineContext, id: string): void {
  let skipped: { listId: string; title: string } | undefined;
  ctx.write((tx) => {
    const row = tx.raw('tasks', id);
    const sync = row && syncOf(row);
    if (!row || !sync?.deleted || !sync.base) return;
    tx.putRow('tasks', id, { data: { ...row.data, task: sync.base }, sync: without(sync, 'deleted', 'attempts', 'refused'), origin: row.origin });
    skipped = { listId: row.data.listId, title: sync.base.title };
  });
  if (skipped) ctx.notice(skipped.listId, skippedNotice(skipped.title, 'has a new open subtask on the server'));
}

/** The tombstone leaves the device (still a tombstone: an undo meanwhile is kept). */
function purge(ctx: EngineContext, id: string): void {
  ctx.write((tx) => {
    if (tx.raw('tasks', id)?.sync?.deleted) tx.purge('tasks', id);
  });
}

/** The DELETE landed. A delete undone meanwhile makes the task a create again, on its last server text. */
function deleted(ctx: EngineContext, id: string): void {
  ctx.write((tx) => {
    const row = tx.raw('tasks', id);
    if (!row?.sync) return;
    if (row.sync.deleted) tx.purge('tasks', id);
    else tx.setSync('tasks', id, { backend: row.sync.backend });
  });
}

/**
 * A failed write, neither offline nor sign-in: a refusal (or the fifth transient failure) marks
 * the row `refused` and the push goes on; any other attempt counts, and the list stops until the
 * backoff's next pass.
 */
function failed(ctx: EngineContext, id: string, outcome: Outcome, message: string | undefined): Next {
  let refused = false;
  ctx.write((tx) => {
    const row = tx.raw('tasks', id);
    const sync = row && syncOf(row);
    if (!sync) return;
    const next = outcome === 'refused' ? refuse(sync, message ?? FALLBACK_MESSAGE) : countAttempt(sync, message ?? FALLBACK_MESSAGE);
    refused = next.refused !== undefined;
    tx.setSync('tasks', id, next);
  });
  if (refused) return 'next';
  ctx.stall();
  return 'stop';
}
