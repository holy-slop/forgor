import type { Board, FieldConflict, TaskList } from '../../model';
import type { Outcome } from '../backends/types';
import { DEVICE_NAME } from '../deviceName';
import { errorCategory } from '../errorText';
import { placeOn } from '../store/location';
import type { Row, SyncMeta, TableName, Tx } from '../store/types';
import { conflictId, type Conflict, type ConflictOption, type ConflictOwner } from '../sync/conflicts';
import { countAttempt, endsPass, passError, refuse, without, type ConflictRecord, type EngineContext } from './types';

/**
 * What the lists step (`lists.ts`) and the boards step (`boards.ts`, `boardConflicts.ts`) share
 * about their containers: the owners and options of their conflicts, how a container conflict is
 * brought in line or dropped, how a `fields` conflict holds a row, and how a failed write counts
 * (decision 10). Each helper takes the container table (`lists` or `boards`) and, where the two
 * differ, the difference as a named parameter. Task and board content rows use some of it too:
 * the plain options (`DISCARD`), `releaseHold` (any held row) and the device forms of a container.
 */

/** The owner of every list-level conflict (docs/conflicts.md #26–#30). */
export const COLLECTIONS = { kind: 'collections' } as const;
/** The owner of every board-level conflict (docs/conflicts.md #47, #48). */
export const BOARDS = { kind: 'boards' } as const;

/** The tables of containers: task lists and Deck boards. */
export type ContainerTable = 'lists' | 'boards';

export const OWNERS = { lists: COLLECTIONS, boards: BOARDS } as const;
export const WHERE = { lists: 'Lists', boards: 'Boards' } as const;
const NOUNS = { lists: 'list', boards: 'board' } as const;

/** What a refusal says when the server gave no safe message. */
export const FALLBACK_MESSAGE = 'Something went wrong.';

export const DEVICE: ConflictOption = { id: 'device', label: `Keep on This ${DEVICE_NAME}` };
export const DISCARD: ConflictOption = { id: 'discard', label: 'Discard' };
export const DISCARD_MINE: ConflictOption = { id: 'discard', label: 'Discard My Change' };
export const RETRY: ConflictOption = { id: 'retry', label: 'Try Again' };
/** Keep List / Keep Board (#29, #47): nothing is deleted. */
export const KEEP: Record<ContainerTable, ConflictOption> = {
  lists: { id: 'keep', label: 'Keep List' },
  boards: { id: 'keep', label: 'Keep Board' },
};

/** The kinds of a container's own conflicts. */
export type ContainerKind = 'fields' | 'containerGone' | 'containerDeleteChanged' | 'readOnly';
const KINDS: readonly ContainerKind[] = ['fields', 'containerGone', 'containerDeleteChanged', 'readOnly'];

/** The id of a container's own conflict. */
export const containerId = (table: ContainerTable, id: string, kind: ContainerKind) => conflictId(OWNERS[table], id, kind);

/** A container as a conflict's object. */
export const containerObject = (table: ContainerTable, id: string, title: string): Conflict['object'] =>
  ({ type: NOUNS[table], key: id, title, where: WHERE[table] });

/** The fields held on a `fields` conflict (`cid`) when the row's `held` is it (its conflict decides them). */
export function heldFields(ctx: EngineContext, cid: string, held: string | undefined): Set<string> {
  if (held !== cid) return new Set();
  const conflict = ctx.center.getSnapshot().conflicts.find((c) => c.id === held);
  return new Set(conflict?.fields?.map((f) => f.field) ?? []);
}

/** Brings one conflict in line: recorded (a new cause: recorded again), updated in place, or dropped. */
export async function reconcile(ctx: EngineContext, table: ContainerTable, cid: string, want: ConflictRecord | undefined): Promise<void> {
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
    ctx.log(`sync: ${NOUNS[table]} conflict not stored: ${errorCategory(error)}`);
  }
}

/** Every conflict of the container: its own (owner `collections` or `boards`) and its contents' (owner `list:<id>` or `board:<id>`). */
export async function dropConflicts(ctx: EngineContext, table: ContainerTable, id: string): Promise<void> {
  try {
    for (const kind of KINDS) await ctx.center.drop(containerId(table, id, kind));
    await ctx.center.dropOwner(table === 'lists' ? { kind: 'list', id } : { kind: 'board', id });
  } catch (error) {
    ctx.log(`sync: ${NOUNS[table]} conflicts not dropped: ${errorCategory(error)}`);
  }
}

/**
 * A held row's conflict went away: dropped, then the hold ends (the merged row syncs normally).
 * `noun` names the row in the log. Never throws.
 */
export async function releaseHold(ctx: EngineContext, table: TableName, id: string, cid: string, noun: string): Promise<void> {
  try {
    await ctx.center.drop(cid);
  } catch (error) {
    ctx.log(`sync: ${noun} conflict not dropped: ${errorCategory(error)}`);
    return;
  }
  ctx.write((tx) => {
    const sync = tx.raw(table, id)?.sync;
    if (sync?.held === cid) tx.setSync(table, id, without(sync, 'held'));
  });
}

/** How `holdFields` reads, merges and writes one kind of row. */
export interface FieldsHold<R extends Row<unknown>, P extends { fresh: FieldConflict[] }> {
  table: TableName;
  id: string;
  /** The `fields` conflict's id and owner. */
  cid: string;
  owner: ConflictOwner;
  /** The row as stored now, and as it is in a transaction. */
  read(): R | undefined;
  readIn(tx: Tx): R | undefined;
  /** The row can be held: it has a confirmed server copy and isn't deleted. */
  holdable(row: R | undefined): row is R;
  object(row: R): Conflict['object'];
  /** The cloud's fields merged into the row's (`held`: fields kept as mine, decided by their conflict). */
  plan(row: R, held?: Set<string>): P;
  /** The merged fields become the row's, the cloud's its base (with `held`, the row is held on it). */
  apply(tx: Tx, row: R, plan: P, held?: string): void;
}

/**
 * #26, #43, #46, #47: a field changed on both sides to different values. The conflict is recorded
 * first, then the row is held on it (merged fields applied, conflicted ones mine, the cloud's as
 * base). True when merged without a conflict or held; false when the conflict couldn't be stored
 * (the row waits this pass and the next pass meets it again); undefined when the row can't be
 * held (gone, deleted, or without a server copy).
 */
export async function holdFields<R extends Row<unknown>, P extends { fresh: FieldConflict[] }>(
  ctx: EngineContext, spec: FieldsHold<R, P>,
): Promise<boolean | undefined> {
  const row = spec.read();
  if (!spec.holdable(row)) return undefined;
  const plan = spec.plan(row);
  if (!plan.fresh.length) {
    ctx.write((tx) => spec.apply(tx, row, plan));
    return true;
  }
  const { cid } = spec;
  const existing = row.sync?.held === cid ? ctx.center.getSnapshot().conflicts.find((c) => c.id === cid) : undefined;
  const conflict: ConflictRecord = { id: cid, owner: spec.owner, object: spec.object(row), kind: 'fields', fields: [...(existing?.fields ?? []), ...plan.fresh] };
  return ctx.hold(spec.table, spec.id, conflict, (tx) => {
    const now = spec.readIn(tx);
    if (!spec.holdable(now)) return false;
    const kept = new Set([...heldFields(ctx, cid, now.sync?.held), ...conflict.fields!.map((f) => f.field)]);
    const next = spec.plan(now, kept);
    spec.apply(tx, now, next, cid);
    // Conflicts an edit made while recording brought up join the conflict.
    return next.fresh.length ? { ...conflict, fields: [...conflict.fields!, ...next.fresh] } : true;
  });
}

/**
 * The held fields conflict with mine and cloud as they are now (`mine`, the row's synced fields;
 * `base`, the cloud as last listed); dropped (and the hold released) once the container is gone.
 */
export async function reviewFields(
  ctx: EngineContext, table: ContainerTable, id: string, gone: boolean,
  view: { object: Conflict['object']; mine: object; base: object | undefined },
): Promise<void> {
  const cid = containerId(table, id, 'fields');
  const current = ctx.center.getSnapshot().conflicts.find((c) => c.id === cid);
  if (!current) return; // released at the next pass start
  try {
    if (gone) {
      await ctx.center.drop(cid);
      ctx.write((tx) => {
        const now = tx.raw(table, id);
        if (now?.sync?.held === cid) tx.setSync(table, id, without(now.sync, 'held'));
      });
      return;
    }
    const mine = view.mine as Record<string, unknown>;
    const base = view.base as Record<string, unknown> | undefined;
    const fields = (current.fields ?? []).map((f) => ({ ...f, mine: mine[f.field], cloud: base ? base[f.field] : f.cloud }));
    const { object } = view;
    if (JSON.stringify([current.object, current.fields]) !== JSON.stringify([object, fields])) await ctx.center.update(cid, { object, fields });
  } catch (error) {
    ctx.log(`sync: ${NOUNS[table]} conflict not stored: ${errorCategory(error)}`);
  }
}

/**
 * A container no longer removed here (Keep List or Board, a refusal, an undo; `removing`: deleted,
 * or for a board archived too): its #29 or #47 conflict, hold and Delete (or Archive) Anyway go.
 */
export async function reviewKept(
  ctx: EngineContext, table: ContainerTable, id: string, sync: SyncMeta & { force?: true }, removing: (row: Row<unknown>) => boolean,
): Promise<void> {
  const cid = containerId(table, id, 'containerDeleteChanged');
  await reconcile(ctx, table, cid, undefined);
  if (sync.held !== cid && !sync.force) return;
  ctx.write((tx) => {
    const now = tx.raw(table, id);
    if (!now?.sync || removing(now)) return;
    const current = now.sync as SyncMeta & { force?: true };
    tx.setSync(table, id, current.held === cid ? without(current, 'held', 'force') : without(current, 'force'));
  });
}

/** Mine stays; cloud takes the base (the cloud as last listed), each field written by `set`. The hold ends. */
export function chooseFields<T extends object>(
  ctx: EngineContext, table: ContainerTable, id: string, conflict: Conflict, choices: Record<string, 'mine' | 'cloud'>,
  set: (data: T, field: string, value: unknown) => void,
): void {
  ctx.write((tx) => {
    const row = tx.raw(table, id);
    if (!row?.sync) return;
    const sync = row.sync as SyncMeta & { base?: Record<string, unknown> };
    const data = { ...row.data } as unknown as T;
    for (const f of conflict.fields ?? []) {
      if (choices[f.field] === 'cloud') set(data, f.field, sync.base ? sync.base[f.field] : f.cloud);
    }
    tx.putRow(table, id, { data: data as unknown as typeof row.data, sync: sync.held === conflict.id ? without(sync, 'held') : sync, origin: row.origin });
  });
}

/** Delete (or Archive) Anyway (#29, #47): the removal goes out unchecked, the hold ends. */
export function removeAnyway(ctx: EngineContext, table: ContainerTable, id: string): void {
  ctx.write((tx) => {
    const now = tx.raw(table, id);
    if (now?.sync) tx.setSync(table, id, { ...without(now.sync as SyncMeta & { force?: true }, 'held'), force: true } as SyncMeta);
  });
}

/**
 * A container moved back to this backend after its server copy went (its move's delete landed):
 * kept on the device as the move would end (`keep`, Keep on This iPhone), then created on this
 * backend again with its contents (`relocate.ts`).
 */
export async function createAgain(
  ctx: EngineContext, table: ContainerTable, id: string, keep: (ctx: EngineContext, id: string) => Promise<void>,
): Promise<void> {
  await keep(ctx, id);
  ctx.write((tx) => {
    if (tx.raw(table, id) && !tx.raw(table, id)!.sync) placeOn(tx, table, id, ctx.backendId);
  });
}

/** A list as Keep on This iPhone keeps it (the engine's and sign-out's, `account/leave.ts`): writable. */
export const deviceList = (list: TaskList): TaskList => ({ ...list, readOnly: false });

/** A board as Keep on This iPhone keeps it (the engine's and sign-out's): unarchived, editable and manageable. */
export const deviceBoard = (board: Board): Board => ({ ...board, archived: false, canEdit: true, canManage: true });

/** The writes a failed container write may have been. */
export type ContainerOp = 'create' | 'update' | 'archive' | 'delete';

/** The `readOnly` conflict of a removal or move that was never sent, as the check before it kept failing (`what`: which). */
export function unchecked(conflict: ConflictRecord, what: 'delete' | 'archive' | 'move' | undefined): ConflictRecord {
  return what ? { ...conflict, detail: { ...conflict.detail, unchecked: what } } : conflict;
}

/**
 * A failed list or board write. Offline and sign-in end the pass; a refusal (or the fifth
 * transient failure) marks the container `refused` (its conflict follows in its step's
 * `reviewConflicts`): a refused field change stays as typed (Try Again sends it, Discard My Change
 * rolls it back), a refused archive or delete brings the container back. Otherwise the attempt
 * counts and the push stops (false) until the backoff's next pass.
 */
export function failed(
  ctx: EngineContext, table: ContainerTable, id: string, result: { outcome: Outcome; message?: string; unchecked?: true }, op: ContainerOp,
): boolean {
  const { outcome } = result;
  ctx.log(`sync: ${NOUNS[table]} ${op} failed: ${outcome}`);
  if (endsPass(outcome)) throw passError(outcome);
  // The next listing finds the container gone (#28, #47). A create has no container to lose: its
  // 404 (a list's home collection missing) counts an attempt, so it ends refused instead of
  // retrying forever.
  if (outcome === 'gone' && op !== 'create') return true;
  const message = result.message ?? FALLBACK_MESSAGE;
  let refused = false;
  ctx.write((tx) => {
    const row = tx.raw(table, id);
    if (!row?.sync) return;
    const sync = row.sync as SyncMeta & { force?: true };
    const next = outcome === 'refused' ? refuse(sync, message) : countAttempt(sync, message);
    refused = next.refused !== undefined;
    if (refused && (op === 'archive' || op === 'delete')) {
      // The removal stays, on the container's readOnly conflict: Try Again sends it again (checked
      // again: no Delete Anyway, nothing holds it), Discard My Change brings the container back.
      delete next.force;
      delete next.held;
      if (result.unchecked) next.refused = { ...next.refused!, unchecked: true };
    }
    tx.putRow(table, id, { data: row.data, sync: next, origin: row.origin });
  });
  if (refused) return true;
  ctx.stall();
  return false;
}
