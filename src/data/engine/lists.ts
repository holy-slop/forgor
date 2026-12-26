import { mergeListFields, sameColor, type FieldConflict, type ListFields, type TaskList, type TaskRecord } from '../../model';
import { failure, outcomeOf } from '../backends/outcome';
import type { ListRef, ListsBackend, Outcome, RemoteList, RemoteTask } from '../backends/types';
import { keptList, listRelinks, relinkList, settleRelinked, unlinkList } from '../account/formerRemote';
import { errorCategory } from '../errorText';
import { placeOn } from '../store/location';
import type { Row, Tables, Tx } from '../store/types';
import { conflictId, type Conflict, type ConflictOption, type ConflictReason, type Resolution } from '../sync/conflicts';
import { leaveSource, movesOut } from './moves';
import {
  countAttempt, endsPass, listConfirmed, listFields, passError, refuse, taskDirty, without, withParent,
  type EngineContext, type ListSync, type Pass, type TaskSync,
} from './types';
import { inTableOrder, rowsFrom, rowsIn, type TaskEntry } from './rows';

/** The owner of every list-level conflict (docs/conflicts.md #26–#30). */
export const COLLECTIONS = { kind: 'collections' } as const;

const WHERE = 'Lists';
const DEVICE: ConflictOption = { id: 'device', label: 'Keep on This iPhone' };
const RECREATE: ConflictOption = { id: 'recreate', label: 'Recreate List' };
const DISCARD: ConflictOption = { id: 'discard', label: 'Discard' };
const DISCARD_MINE: ConflictOption = { id: 'discard', label: 'Discard My Change' };
const RETRY: ConflictOption = { id: 'retry', label: 'Try Again' };
const KEEP: ConflictOption = { id: 'keep', label: 'Keep List' };
const DELETE: ConflictOption = { id: 'delete', label: 'Delete Anyway' };
const FALLBACK_MESSAGE = 'Something went wrong.';

type ListKind = 'fields' | 'containerGone' | 'containerDeleteChanged' | 'readOnly';
type Wanted = Omit<Conflict, 'detectedAt'>;
type Field = keyof ListFields;

const KINDS: readonly ListKind[] = ['fields', 'containerGone', 'containerDeleteChanged', 'readOnly'];
const idOf = (listId: string, kind: ListKind) => conflictId(COLLECTIONS, listId, kind);
const syncOf = (row: Row<TaskList>) => row.sync as ListSync;
const objectOf = (listId: string, name: string): Conflict['object'] => ({ type: 'list', key: listId, title: name, where: WHERE });

// -- rows ----------------------------------------------------------------------------------------

/** This backend's list rows (tombstones included), in list order. */
function ownLists(ctx: EngineContext): [string, Row<TaskList>][] {
  return [...ctx.store.getState().tables.lists]
    .filter(([, row]) => row.sync?.backend === ctx.backendId)
    .sort(([a, ra], [b, rb]) => ra.data.order - rb.data.order || (a < b ? -1 : a > b ? 1 : 0));
}

const listRow = (ctx: EngineContext, id: string) => ctx.store.getState().tables.lists.get(id);

/** The task rows of a list, tombstones included. */
function taskRows(ctx: EngineContext, tables: Tables, listId: string): readonly TaskEntry[] {
  return rowsIn(ctx.store, tables, listId);
}

/** A list's fields with `fields` over them (no icon: the key goes). */
function withFields(list: TaskList, fields: ListFields): TaskList {
  const next: TaskList = { ...list, name: fields.name, color: fields.color };
  if (fields.order !== undefined) next.order = fields.order;
  if (fields.icon !== undefined) next.icon = fields.icon;
  else delete next.icon;
  return next;
}

/** The listed fields; a missing order is `order` (the list keeps its own). */
function cloudFields(cloud: RemoteList, order: number | undefined): ListFields {
  const fields: ListFields = { name: cloud.fields.name, color: cloud.fields.color };
  if (cloud.fields.icon !== undefined) fields.icon = cloud.fields.icon;
  const value = cloud.fields.order ?? order;
  if (value !== undefined) fields.order = value;
  return fields;
}

const baseOf = (cloud: RemoteList, order: number | undefined): NonNullable<ListSync['base']> => ({ ...cloudFields(cloud, order), readOnly: cloud.readOnly });
const remoteOf = (cloud: RemoteList): NonNullable<ListSync['remote']> => (cloud.token === undefined ? { href: cloud.ref.href } : { href: cloud.ref.href, token: cloud.token });

const sameList = (a: TaskList, b: TaskList) =>
  a.name === b.name && a.color === b.color && a.icon === b.icon && a.order === b.order && a.readOnly === b.readOnly;
const sameBase = (a: ListSync['base'], b: ListSync['base']) =>
  !!a && !!b && a.name === b.name && a.color === b.color && a.icon === b.icon && a.order === b.order && a.readOnly === b.readOnly;

/** Two values of a field are the same (colours by `sameColor`, no icon as `''`). */
function sameField(field: Field, a: unknown, b: unknown): boolean {
  if (field === 'color') return sameColor(a as string | undefined, b as string | undefined);
  if (field === 'icon') return (a ?? '') === (b ?? '');
  return a === b;
}

function setField(list: TaskList, field: Field, value: unknown): void {
  if (field === 'icon') {
    if (value === undefined || value === '') delete list.icon;
    else list.icon = String(value);
  } else if (field === 'order') {
    if (typeof value === 'number') list.order = value;
  } else {
    list[field] = String(value ?? '');
  }
}

/**
 * Unsent work of a list: its own fields, and its tasks with something to send (`taskDirty`).
 * `deletes`: unsent task deletes count (not for a list gone in the cloud: they are done there).
 * `order`: a changed order counts (not for a read-only list: it never sends it).
 * `texts`: what the conflict offers to Copy (the list's name, the tasks' titles).
 */
function pendingWork(
  ctx: EngineContext, tables: Tables, listId: string, options: { deletes: boolean; order?: boolean },
): { count: number; texts: string[] } {
  const row = tables.lists.get(listId);
  if (!row) return { count: 0, texts: [] };
  const sync = syncOf(row);
  let count = sync.base && listFieldsChanged(row, options.order ?? true) ? 1 : 0;
  const texts = row.data.name.trim() ? [row.data.name] : [];
  for (const [, task] of taskRows(ctx, tables, listId)) {
    if (!taskDirty(task, sync.remote?.href) || (task.sync?.deleted && !options.deletes)) continue;
    count++;
    if (task.data.task.title.trim()) texts.push(task.data.task.title);
  }
  return { count, texts };
}

/** A synced field of the list differs from its base (its order only with `order`). */
function listFieldsChanged(row: Row<TaskList>, order = true): boolean {
  const base = syncOf(row).base;
  if (!base) return false;
  const mine = listFields(row.data);
  const fields: readonly Field[] = order ? ['name', 'color', 'icon', 'order'] : ['name', 'color', 'icon'];
  return fields.some((field) => !sameField(field, mine[field], base[field]));
}

/** The fields held on the list's `fields` conflict (its conflict decides them). */
function heldFields(ctx: EngineContext, listId: string, sync: ListSync): Set<string> {
  if (sync.held !== idOf(listId, 'fields')) return new Set();
  const conflict = ctx.center.getSnapshot().conflicts.find((c) => c.id === sync.held);
  return new Set(conflict?.fields?.map((f) => f.field) ?? []);
}

// -- the step ------------------------------------------------------------------------------------

/**
 * The lists step of a pass (docs/conflicts.md #26–#31): the listing, then the lists' own creates,
 * field changes and deletes, then the list conflicts brought up to date. A listing that fails ends
 * the step (it throws): nothing is created without one, as a new address needs it.
 */
export async function syncLists(ctx: EngineContext, backend: ListsBackend, pass: Pass): Promise<void> {
  const listing = await backend.listContainers();
  await applyListing(ctx, listing, pass);
  try {
    await pushLists(ctx, backend, pass);
  } finally {
    await reviewConflicts(ctx, pass);
  }
}

/**
 * Matches the listed containers to rows by `remote.href`: a list kept on this iPhone at sign-out
 * from this account re-links (#54: its remembered sync is back, so it merges like any list), new
 * ones become rows, a create whose
 * MKCALENDAR may have landed is adopted at its claimed address, the others merge their fields
 * three ways (#26, #27; read-only always taken). Lists of this backend missing from the listing
 * are gone: removed without pending work (#28), kept for it (`pass.gone`).
 */
async function applyListing(ctx: EngineContext, listing: RemoteList[], pass: Pass): Promise<void> {
  const listed = new Map<string, RemoteList>();
  const holds: { id: string; cloud: RemoteList }[] = [];
  const missing: string[] = [];
  ctx.write((tx) => {
    const tables = tx.state().tables;
    const own = [...tables.lists].filter(([, row]) => row.sync?.backend === ctx.backendId);
    const byHref = new Map<string, string>();
    // Creates that may have landed first, so a confirmed list at the same address wins.
    for (const [id, row] of own) {
      const sync = syncOf(row);
      if (sync.remote?.attempted && !listConfirmed(sync)) byHref.set(sync.remote.href, id);
    }
    for (const [id, row] of own) {
      const sync = syncOf(row);
      if (sync.remote && listConfirmed(sync)) byHref.set(sync.remote.href, id);
    }
    // Kept lists of this account (#54) re-link instead of coming in again.
    const relinked = new Map<string, string>();
    let maxOrder = Math.max(-1, ...[...tables.lists.values()].map((row) => row.data.order));
    // Lists without an order go after every other, at the next local order.
    const ordered = [...listing.filter((c) => c.fields.order !== undefined), ...listing.filter((c) => c.fields.order === undefined)];
    for (const cloud of ordered) {
      let id = byHref.get(cloud.ref.href);
      let kept = id ? undefined : keptList(tx.state().tables, ctx.backendId, ctx.account, cloud.ref.href);
      // A kept list whose changes the server would refuse stays on the device beside its server copy (#54).
      if (kept && !listRelinks(ctx.store, tx.state().tables, kept, ctx.backendId, ctx.account!, cloud.readOnly)) {
        unlinkList(tx, ctx.store, kept);
        kept = undefined;
      }
      if (kept) {
        relinkList(tx, ctx.store, kept, ctx.backendId, ctx.account!);
        relinked.set(cloud.ref.href, kept);
        id = kept;
      }
      if (!id) {
        const newId = tx.newId();
        const order = cloud.fields.order ?? maxOrder + 1;
        maxOrder = Math.max(maxOrder, order);
        const data = withFields({ id: newId, name: '', color: '', order, readOnly: cloud.readOnly }, cloudFields(cloud, order));
        const sync: ListSync = { backend: ctx.backendId, remote: remoteOf(cloud), base: baseOf(cloud, order) };
        tx.putRow('lists', newId, { data, sync });
        listed.set(newId, cloud);
        continue;
      }
      listed.set(id, cloud);
      const before = syncOf(tx.raw('lists', id)!);
      // Moved back to this backend after its move's delete was sent, and still here: the move just ends.
      if (before.relocating?.back) tx.setSync('lists', id, without(before, 'relocating'));
      const row = tx.raw('lists', id)!;
      const sync = syncOf(row);
      if (!listConfirmed(sync)) {
        adopt(tx, id, row, cloud);
        continue;
      }
      if (sync.deleted) continue; // a queued delete keeps the base it was made against (#29)
      const plan = mergePlan(ctx, id, row, cloud);
      if (plan.fresh.length) holds.push({ id, cloud });
      else applyMerge(tx, id, row, cloud, plan);
    }
    for (const [id, row] of own) if (listConfirmed(row.sync) && !listed.has(id)) missing.push(id);
    if (relinked.size) settleRelinked(tx, ctx.store, ctx.backendId, ctx.account!, relinked, new Set(listing.map((c) => c.ref.href)));
  });
  pass.listed = listed;
  for (const id of missing) {
    const row = listRow(ctx, id);
    if (!row) continue;
    // Moving to the device and gone from the server (its delete may have landed): it stays here,
    // or is created again when it was moved back meanwhile (`relocate.ts`).
    const relocating = syncOf(row).deleted ? undefined : syncOf(row).relocating;
    if (relocating?.back) await createAgain(ctx, id);
    else if (relocating) await keepOnDevice(ctx, id);
    else if (!syncOf(row).deleted && pendingWork(ctx, ctx.store.getState().tables, id, { deletes: false }).count > 0) pass.gone.add(id);
    else await forgetList(ctx, id); // deleted on both sides, or nothing to lose
  }
  for (const { id, cloud } of holds) await holdFields(ctx, id, cloud, pass);
}

/** A create whose MKCALENDAR may have landed, found at its claimed address: confirmed there. */
function adopt(tx: Tx, id: string, row: Row<TaskList>, cloud: RemoteList): void {
  const sync = without(syncOf(row), 'attempts', 'refused');
  const data = { ...row.data, readOnly: cloud.readOnly };
  tx.putRow('lists', id, { data, sync: { ...sync, remote: remoteOf(cloud), base: baseOf(cloud, row.data.order) }, origin: row.origin });
}

interface MergePlan {
  value: ListFields;
  cloud: ListFields;
  conflicts: FieldConflict[];
  /** Conflicts in fields not held yet: a conflict to record (or extend). */
  fresh: FieldConflict[];
}

/** The listing's fields merged into the row's (`held`: fields kept as mine, decided by their conflict). */
function mergePlan(ctx: EngineContext, id: string, row: Row<TaskList>, cloud: RemoteList, held = heldFields(ctx, id, syncOf(row))): MergePlan {
  const base = syncOf(row).base!;
  const theirs = cloudFields(cloud, base.order);
  const mine = listFields(row.data);
  const { value, conflicts } = mergeListFields(base, mine, theirs);
  for (const field of held) {
    const key = field as Field;
    if (mine[key] === undefined) delete value[key];
    else (value as unknown as Record<string, unknown>)[key] = mine[key];
  }
  return { value, cloud: theirs, conflicts, fresh: conflicts.filter((c) => !held.has(c.field)) };
}

/** The merged fields become the row's, the listing its base (written only when something changed). */
function applyMerge(tx: Tx, id: string, row: Row<TaskList>, cloud: RemoteList, plan: MergePlan, held?: string): void {
  const sync = syncOf(row);
  const data = { ...withFields(row.data, plan.value), readOnly: cloud.readOnly };
  const base = { ...plan.cloud, readOnly: cloud.readOnly };
  if (sameList(data, row.data) && sameBase(base, sync.base) && (held === undefined || sync.held === held)) return;
  tx.putRow('lists', id, { data, sync: { ...sync, base, ...(held ? { held } : {}) }, origin: row.origin });
}

/**
 * #26: a field changed on both sides to different values. The conflict is recorded first, then
 * the row is held on it (merged fields applied, conflicted ones mine, the listing as base). If it
 * can't be recorded, nothing of the list is sent this pass and the next pass meets it again.
 */
async function holdFields(ctx: EngineContext, id: string, cloud: RemoteList, pass: Pass): Promise<void> {
  const row = listRow(ctx, id);
  if (!row || syncOf(row).deleted || !listConfirmed(row.sync)) return;
  const plan = mergePlan(ctx, id, row, cloud);
  if (!plan.fresh.length) {
    ctx.write((tx) => applyMerge(tx, id, row, cloud, plan));
    return;
  }
  const cid = idOf(id, 'fields');
  const existing = ctx.center.getSnapshot().conflicts.find((c) => c.id === cid && syncOf(row).held === cid);
  const conflict: Wanted = { id: cid, owner: COLLECTIONS, object: objectOf(id, row.data.name), kind: 'fields', fields: [...(existing?.fields ?? []), ...plan.fresh] };
  const held = await ctx.hold('lists', id, conflict, (tx) => {
    const now = tx.raw('lists', id);
    if (!now?.sync || now.sync.deleted || !listConfirmed(now.sync)) return false;
    const kept = new Set([...heldFields(ctx, id, syncOf(now)), ...conflict.fields!.map((f) => f.field)]);
    const next = mergePlan(ctx, id, now, cloud, kept);
    applyMerge(tx, id, now, cloud, next, cid);
    // Conflicts an edit made while recording brought up join the conflict.
    return next.fresh.length ? { ...conflict, fields: [...conflict.fields!, ...next.fresh] } : true;
  });
  if (!held) pass.unheld.add(id);
}

// -- pushing ---------------------------------------------------------------------------------------

/**
 * The lists' own changes, after a listing: creates, then field changes, then deletes. A list moving
 * to the device sends none (`relocate.ts`). A transient failure stops the rest until the next pass;
 * refusals wait for the user.
 */
async function pushLists(ctx: EngineContext, backend: ListsBackend, pass: Pass): Promise<void> {
  for (const [id] of ownLists(ctx)) {
    const row = listRow(ctx, id);
    if (!row || listConfirmed(row.sync)) continue;
    const sync = syncOf(row);
    if (sync.deleted) {
      await forgetList(ctx, id); // never made: the listing shows it isn't there
      continue;
    }
    if (sync.refused || sync.relocating) continue; // moving to the device: never created (`relocate.ts`)
    if (!(await sendCreate(ctx, backend, id, pass))) return;
  }
  for (const [id] of ownLists(ctx)) {
    const row = listRow(ctx, id);
    if (!row || !listConfirmed(row.sync)) continue;
    const sync = syncOf(row);
    if (sync.deleted || sync.refused || sync.relocating || sync.base?.readOnly || !pass.listed?.has(id) || pass.gone.has(id) || pass.unheld.has(id)) continue;
    const patch = patchOf(ctx, id, row);
    if (patch && !(await sendUpdate(ctx, backend, id, patch))) return;
  }
  for (const [id] of ownLists(ctx)) {
    const row = listRow(ctx, id);
    if (!row || !listConfirmed(row.sync)) continue;
    const sync = syncOf(row);
    if (!sync.deleted || sync.refused || sync.held === idOf(id, 'containerDeleteChanged') || !pass.listed?.has(id)) continue;
    if (movesOut(ctx, id, sync.remote!.href)) continue; // the tasks moved out of it go first (moves.ts)
    if (!(await sendDelete(ctx, backend, id, pass))) return;
  }
}

/**
 * MKCALENDAR at the claimed address. The claim is stored with `attempted` before the request (and
 * every new address the adapter claims after a taken one, before its request), so after a lost
 * answer or a crash the next listing adopts the list there.
 */
async function sendCreate(ctx: EngineContext, backend: ListsBackend, id: string, pass: Pass): Promise<boolean> {
  const row = listRow(ctx, id)!;
  const sync = syncOf(row);
  const earlier = sync.remote?.attempted === true;
  const ref: ListRef = sync.remote ? { href: sync.remote.href } : backend.claimList(row.data.name);
  const claim = (href: string) =>
    ctx.write((tx) => {
      const now = tx.raw('lists', id);
      if (now?.sync) tx.setSync('lists', id, { ...now.sync, remote: { href, attempted: true } } as ListSync);
    });
  claim(ref.href);
  await ctx.stored();
  const current = listRow(ctx, id);
  if (!current?.sync || current.sync.deleted) return true; // deleted meanwhile: the next listing settles it
  const fields = listFields(current.data);
  let storeFailure: unknown;
  const result = await backend.createList(ref, fields, {
    attempted: earlier,
    claim: async (next) => {
      claim(next.href);
      try {
        await ctx.stored();
      } catch (error) {
        storeFailure = error;
        throw error;
      }
    },
  });
  if (storeFailure) throw storeFailure;
  if (!result.ok) return failed(ctx, id, result, 'create');
  const created = result.value;
  ctx.write((tx) => {
    const now = tx.raw('lists', id);
    if (!now?.sync) return;
    const data = { ...now.data, readOnly: created.readOnly };
    // A colour the server can't keep as sent (a cleared one): taken as local too, so nothing stays dirty.
    if (!sameColor(created.fields.color, fields.color) && sameColor(now.data.color, fields.color)) data.color = created.fields.color;
    const next: ListSync = { ...without(syncOf(now), 'attempts', 'refused'), remote: remoteOf(created), base: baseOf(created, fields.order) };
    tx.putRow('lists', id, { data, sync: next, origin: now.origin });
  });
  pass.listed?.set(id, created);
  return true;
}

/** The fields that differ from the base, held ones aside. */
function patchOf(ctx: EngineContext, id: string, row: Row<TaskList>): Partial<ListFields> | undefined {
  const sync = syncOf(row);
  const base = sync.base!;
  const mine = listFields(row.data);
  const held = heldFields(ctx, id, sync);
  const patch: Partial<ListFields> = {};
  for (const field of ['name', 'color', 'icon', 'order'] as const) {
    if (held.has(field) || sameField(field, mine[field], base[field])) continue;
    (patch as Record<string, unknown>)[field] = mine[field];
  }
  return Object.keys(patch).length ? patch : undefined;
}

/** One PROPPATCH of the changed fields (the adapter sends the icon on its own). */
async function sendUpdate(ctx: EngineContext, backend: ListsBackend, id: string, patch: Partial<ListFields>): Promise<boolean> {
  await ctx.stored();
  const href = syncOf(listRow(ctx, id)!).remote!.href;
  const result = await backend.updateList({ href }, patch);
  if (!result.ok) return failed(ctx, id, result, 'update');
  const value = result.value;
  ctx.write((tx) => {
    const now = tx.raw('lists', id);
    const sync = now?.sync as ListSync | undefined;
    if (!now || !sync?.base) return;
    // Only the sent fields: another client's change of the others is merged at the next listing.
    const base = { ...sync.base };
    const data = { ...now.data };
    if ('name' in patch) base.name = value.fields.name;
    if ('color' in patch) {
      base.color = value.fields.color;
      // A colour the server can't keep as sent (a cleared one): taken as local too.
      if (!sameColor(value.fields.color, patch.color) && sameColor(data.color, patch.color)) data.color = value.fields.color;
    }
    if ('icon' in patch) {
      // A refused icon stays on the device: as base too, so it isn't sent again.
      const icon = value.iconRefused ? patch.icon : value.fields.icon;
      if (icon === undefined) delete base.icon;
      else base.icon = icon;
    }
    if ('order' in patch) base.order = value.fields.order ?? patch.order;
    tx.putRow('lists', id, { data, sync: { ...without(sync, 'attempts'), base }, origin: now.origin });
  });
  return true;
}

/**
 * #29: before the DELETE, a list whose tasks were never read, or whose token changed since they
 * were (`contentToken`), is read; tasks the device doesn't know (new, or another etag) hold the
 * delete on `containerDeleteChanged`. Delete Anyway (`force`) skips the check. A failed check
 * counts an attempt like a failed DELETE (`failed`: the fifth refuses it).
 */
async function sendDelete(ctx: EngineContext, backend: ListsBackend, id: string, pass: Pass): Promise<boolean> {
  const sync = syncOf(listRow(ctx, id)!);
  const href = sync.remote!.href;
  const token = pass.listed!.get(id)!.token;
  const read = sync.remote!.contentToken;
  if (!sync.force && (read === undefined || read !== token)) {
    let contents: RemoteTask[];
    try {
      contents = await backend.readContents({ href });
    } catch (error) {
      const outcome = outcomeOf(error);
      ctx.log(`sync: list check failed: ${errorCategory(error)}`);
      if (endsPass(outcome)) throw error;
      if (outcome === 'gone') {
        await forgetList(ctx, id); // deleted in the cloud meanwhile
        return true;
      }
      return failed(ctx, id, failure(error, outcome), 'delete'); // counts like the DELETE it is for (decision 10)
    }
    const row = listRow(ctx, id);
    if (!row?.sync?.deleted) return true; // kept meanwhile
    if (cloudChanged(ctx, ctx.store.getState().tables, id, href, contents)) {
      const conflict: Wanted = {
        id: idOf(id, 'containerDeleteChanged'), owner: COLLECTIONS, object: objectOf(id, row.data.name),
        kind: 'containerDeleteChanged', options: [DELETE, KEEP],
      };
      await ctx.hold('lists', id, conflict, (tx) => !!tx.raw('lists', id)?.sync?.deleted);
      return true;
    }
  }
  await ctx.stored();
  if (!listRow(ctx, id)?.sync?.deleted) return true;
  const result = await backend.removeList({ href });
  if (!result.ok) return failed(ctx, id, result, 'delete');
  await forgetList(ctx, id);
  return true;
}

/** The cloud has tasks the device doesn't know as they are: an address no row has, or another etag. */
function cloudChanged(ctx: EngineContext, tables: Tables, listId: string, href: string, contents: RemoteTask[]): boolean {
  const known = new Map<string, string>();
  for (const [, row] of inTableOrder(ctx.store, tables, rowsIn(ctx.store, tables, listId), rowsFrom(ctx.store, tables, href))) {
    const remote = (row.sync as TaskSync | undefined)?.remote;
    if (remote?.etag && (row.data.listId === listId || remote.list === href)) known.set(remote.href, remote.etag);
  }
  return contents.some((task) => known.get(task.ref.href) !== task.ref.etag);
}

/**
 * A failed list write. Offline and sign-in end the pass; a refusal (or the fifth transient
 * failure) marks the list `refused` (its conflict follows in `reviewConflicts`): a refused field
 * change stays as typed (Try Again sends it, Discard My Change rolls it back), a refused delete
 * brings the list back. Otherwise the attempt counts and the push stops (false) until the
 * backoff's next pass.
 */
function failed(ctx: EngineContext, id: string, result: { outcome: Outcome; message?: string }, op: 'create' | 'update' | 'delete'): boolean {
  const { outcome } = result;
  ctx.log(`sync: list ${op} failed: ${outcome}`);
  if (endsPass(outcome)) throw passError(outcome);
  // The next listing finds the list gone (#28). A create has no list to lose: its 404 (the home
  // collection missing) counts an attempt, so it ends refused instead of retrying forever.
  if (outcome === 'gone' && op !== 'create') return true;
  const message = result.message ?? FALLBACK_MESSAGE;
  let refused = false;
  ctx.write((tx) => {
    const row = tx.raw('lists', id);
    if (!row?.sync) return;
    const sync = syncOf(row);
    const next = outcome === 'refused' ? refuse(sync, message) : countAttempt(sync, message);
    refused = next.refused !== undefined;
    if (refused && op === 'delete') {
      // The delete stays, on the list's readOnly conflict: Try Again sends it again (checked again:
      // no Delete Anyway, nothing holds it), Discard My Change brings the list back.
      delete next.force;
      delete next.held;
    }
    tx.putRow('lists', id, { data: row.data, sync: next, origin: row.origin });
  });
  if (refused) return true;
  ctx.stall();
  return false;
}

// -- conflicts -------------------------------------------------------------------------------------

/**
 * The list conflicts that follow from the rows and this pass's listing: `containerGone` (#28),
 * `readOnly` (#30: a refused create, a list turned read-only with pending work, or a refused
 * change), recorded, updated in place, or dropped. A held `fields` conflict follows its list's
 * current name and values (decision 12), and goes once the list is gone. Never throws.
 */
async function reviewConflicts(ctx: EngineContext, pass: Pass): Promise<void> {
  for (const [id, row] of ownLists(ctx)) {
    const sync = syncOf(row);
    const gone = pass.gone.has(id) && !sync.deleted;
    const tables = ctx.store.getState().tables;
    const goneConflict: Wanted | undefined = gone
      ? { id: idOf(id, 'containerGone'), owner: COLLECTIONS, object: objectOf(id, row.data.name), kind: 'containerGone', options: [DEVICE, RECREATE, DISCARD], detail: { texts: pendingWork(ctx, tables, id, { deletes: false }).texts } }
      : undefined;
    await reconcile(ctx, idOf(id, 'containerGone'), goneConflict);
    await reconcile(ctx, idOf(id, 'readOnly'), gone ? undefined : readOnlyConflict(ctx, tables, id, row));
    if (sync.held === idOf(id, 'fields')) await reviewFields(ctx, id, row, gone);
    if (!sync.deleted && !sync.relocating) await reviewUndeleted(ctx, id, sync); // a move to the device owns its #55
  }
}

/** A list no longer deleted (Keep List, a refused delete, an undo): its #29 conflict, hold and Delete Anyway go. */
async function reviewUndeleted(ctx: EngineContext, id: string, sync: ListSync): Promise<void> {
  const cid = idOf(id, 'containerDeleteChanged');
  await reconcile(ctx, cid, undefined);
  if (sync.held !== cid && !sync.force) return;
  ctx.write((tx) => {
    const now = tx.raw('lists', id)?.sync as ListSync | undefined;
    if (!now || now.deleted) return;
    tx.setSync('lists', id, now.held === cid ? without(now, 'held', 'force') : without(now, 'force'));
  });
}

function readOnlyConflict(ctx: EngineContext, tables: Tables, id: string, row: Row<TaskList>): Wanted | undefined {
  const sync = syncOf(row);
  const make = (reason: ConflictReason, options: ConflictOption[]): Wanted => ({
    id: idOf(id, 'readOnly'), owner: COLLECTIONS, object: objectOf(id, row.data.name), kind: 'readOnly', options,
    detail: { texts: pendingWork(ctx, tables, id, { deletes: false }).texts, reason },
  });
  // A refused delete: keeping a list the user deleted on this iPhone answers nothing, so no device.
  if (sync.deleted) return sync.refused && listConfirmed(sync) ? make('refused', [RETRY, DISCARD_MINE]) : undefined;
  // A refused move to the device (`relocate.ts`): Discard My Change ends the move.
  if (sync.relocating?.refused) return make('refused', [DEVICE, RETRY, DISCARD_MINE]);
  if (!listConfirmed(sync)) return sync.refused ? make('createRefused', [DEVICE, RETRY, DISCARD]) : undefined;
  // A read-only list never sends its order (#27): a reorder alone asks nothing.
  if (sync.base?.readOnly && pendingWork(ctx, tables, id, { deletes: true, order: false }).count > 0) return make('becameReadOnly', [DEVICE, DISCARD]);
  if (sync.refused || refusedTasks(ctx, tables, id).length) return make('refused', [DEVICE, RETRY, DISCARD_MINE]);
  return undefined;
}

/** The list's task rows whose change the server refused (decision 10). */
function refusedTasks(ctx: EngineContext, tables: Tables, listId: string): TaskEntry[] {
  return taskRows(ctx, tables, listId).filter(([, task]) => task.sync?.refused);
}

/**
 * The `readOnly` conflict of each list of this backend, brought in line after the tasks step
 * (rows it refused, #30). Never throws.
 */
export async function reviewReadOnly(ctx: EngineContext, pass: Pass): Promise<void> {
  for (const [id, row] of ownLists(ctx)) {
    const gone = pass.gone.has(id) && !syncOf(row).deleted;
    await reconcile(ctx, idOf(id, 'readOnly'), gone ? undefined : readOnlyConflict(ctx, ctx.store.getState().tables, id, row));
  }
}

/** The held fields conflict with mine and cloud as they are now; dropped (and the hold released) once the list is gone. */
async function reviewFields(ctx: EngineContext, id: string, row: Row<TaskList>, gone: boolean): Promise<void> {
  const cid = idOf(id, 'fields');
  const current = ctx.center.getSnapshot().conflicts.find((c) => c.id === cid);
  if (!current) return; // released at the next pass start
  try {
    if (gone) {
      await ctx.center.drop(cid);
      ctx.write((tx) => {
        const now = tx.raw('lists', id);
        if (now?.sync?.held === cid) tx.setSync('lists', id, without(now.sync, 'held'));
      });
      return;
    }
    const base = syncOf(row).base;
    const mine = listFields(row.data);
    const fields = (current.fields ?? []).map((f) => ({ ...f, mine: mine[f.field as Field], cloud: base ? base[f.field as Field] : f.cloud }));
    const object = objectOf(id, row.data.name);
    if (JSON.stringify([current.object, current.fields]) !== JSON.stringify([object, fields])) await ctx.center.update(cid, { object, fields });
  } catch (error) {
    ctx.log(`sync: list conflict not stored: ${errorCategory(error)}`);
  }
}

/** Brings one conflict in line: recorded (a new cause: recorded again), updated in place, or dropped. */
async function reconcile(ctx: EngineContext, cid: string, want: Wanted | undefined): Promise<void> {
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
    ctx.log(`sync: list conflict not stored: ${errorCategory(error)}`);
  }
}

/**
 * A row of the list whose server copy (or claim) is in another list: moved in, the move not sent.
 * Leaving the list, it can't stay where it is on the server as if never moved.
 */
function movedIn(row: Row<TaskList>, task: Row<TaskRecord>): boolean {
  const remote = (task.sync as TaskSync | undefined)?.remote;
  return !!remote && remote.list !== syncOf(row).remote?.href;
}

/**
 * A row moved into a list whose changes are discarded goes back to its source list as the server
 * has it there (a delete comes back too). False when it can't (no server copy, or no source list).
 */
function returnHome(ctx: EngineContext, tx: Tx, taskId: string, task: Row<TaskRecord>): boolean {
  const sync = task.sync as TaskSync;
  const remote = sync.remote!;
  const home = [...tx.state().tables.lists].find(([lid, list]) => lid !== task.data.listId && list.sync?.backend === ctx.backendId && (list.sync as ListSync).remote?.href === remote.list)?.[0];
  if (!remote.etag || !sync.base || !home) return false;
  const rest = without(sync, 'deleted', 'refused', 'attempts', 'uncertain', 'held');
  tx.putRow('tasks', taskId, { data: { ...task.data, listId: home, task: sync.base }, sync: { ...rest, remote: without(remote, 'moving') }, origin: task.origin });
  return true;
}

/**
 * The list and its rows leave the device: purged, their conflicts dropped, the workspace told.
 * Rows moved in whose server copy is in another list: their source object is deleted (the user
 * moved, or deleted, them; `leaveSource`), or with `discard` they go back there.
 */
export async function forgetList(ctx: EngineContext, id: string, options: { discard?: boolean } = {}): Promise<void> {
  ctx.write((tx) => {
    const list = tx.raw('lists', id);
    for (const [taskId, task] of taskRows(ctx, tx.state().tables, id)) {
      if (list && movedIn(list, task)) {
        if (options.discard && returnHome(ctx, tx, taskId, task)) continue;
        if (!options.discard) leaveSource(ctx, tx, task);
      }
      tx.purge('tasks', taskId);
    }
    tx.purge('lists', id);
  });
  await dropConflicts(ctx, id);
  ctx.listRemoved(id);
}

/** Every conflict of the list: its own (owner `collections`) and its tasks' (owner `list:<id>`). */
async function dropConflicts(ctx: EngineContext, id: string): Promise<void> {
  try {
    for (const kind of KINDS) await ctx.center.drop(idOf(id, kind));
    await ctx.center.dropOwner({ kind: 'list', id });
  } catch (error) {
    ctx.log(`sync: list conflicts not dropped: ${errorCategory(error)}`);
  }
}

// -- resolutions -----------------------------------------------------------------------------------

/** The `collections` resolver: applies a choice on a list conflict to the rows (sent by a later pass). */
export async function resolveList(ctx: EngineContext, conflict: Conflict, resolution: Resolution): Promise<void> {
  const id = conflict.object.key;
  const row = listRow(ctx, id);
  if (!row?.sync || row.sync.backend !== ctx.backendId) return; // the list is gone: nothing left to decide
  const unsupported = () => new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
  const chosen = resolution.kind === 'option' ? resolution.option : undefined;
  if (chosen !== undefined && !conflict.options?.some((o) => o.id === chosen)) throw unsupported();
  switch (conflict.kind) {
    case 'fields':
      if (resolution.kind !== 'fields') throw unsupported();
      chooseFields(ctx, id, conflict, resolution.choices);
      return;
    case 'containerDeleteChanged':
      if (chosen === 'delete') {
        ctx.write((tx) => {
          const now = tx.raw('lists', id);
          if (!now?.sync) return;
          const next: ListSync = { ...without(now.sync as ListSync, 'held'), force: true };
          tx.setSync('lists', id, next);
        });
        return;
      }
      if (chosen === 'keep') return restore(ctx, id);
      throw unsupported();
    case 'containerGone':
      if (chosen === 'device') return keepOnDevice(ctx, id);
      if (chosen === 'recreate') return recreate(ctx, id);
      if (chosen === 'discard') return forgetList(ctx, id, { discard: true });
      throw unsupported();
    case 'readOnly':
      if (chosen === 'device') return keepOnDevice(ctx, id);
      if (chosen === 'retry') return retry(ctx, id);
      if (chosen === 'discard') return conflict.detail?.reason === 'createRefused' ? forgetList(ctx, id, { discard: true }) : discardWork(ctx, id, conflict.detail?.reason);
      throw unsupported();
    default:
      throw unsupported();
  }
}

/** Mine stays; cloud takes the base (the cloud as last listed). The hold ends. */
function chooseFields(ctx: EngineContext, id: string, conflict: Conflict, choices: Record<string, 'mine' | 'cloud'>): void {
  ctx.write((tx) => {
    const row = tx.raw('lists', id);
    if (!row?.sync) return;
    const sync = syncOf(row);
    const data = { ...row.data };
    for (const f of conflict.fields ?? []) {
      const field = f.field as Field;
      const choice = choices[f.field];
      if (choice === 'cloud') setField(data, field, sync.base ? sync.base[field] : f.cloud);
    }
    tx.putRow('lists', id, { data, sync: sync.held === conflict.id ? without(sync, 'held') : sync, origin: row.origin });
  });
}

/** Keep List (#29): the list and its tasks are back, nothing is deleted. */
function restore(ctx: EngineContext, id: string): void {
  ctx.write((tx) => {
    const row = tx.raw('lists', id);
    if (!row?.sync) return;
    tx.putRow('lists', id, { data: row.data, sync: without(syncOf(row), 'deleted', 'held', 'force'), origin: row.origin });
    for (const [taskId, task] of taskRows(ctx, tx.state().tables, id)) {
      if (task.sync?.deleted) tx.setSync('tasks', taskId, without(task.sync, 'deleted'));
    }
  });
}

/**
 * Keep on This iPhone: the list and its tasks become device rows. Every local edit stays, each
 * row keeps its origin (moving it back later loses nothing), unsent deletes are done. A task
 * moved in whose server copy is still in its source list leaves it (`leaveSource`): the user
 * moved it here, so the source's next read doesn't bring it back as a second copy. Also the end of
 * a move to the device (`relocate.ts`).
 */
export async function keepOnDevice(ctx: EngineContext, id: string): Promise<void> {
  ctx.write((tx) => {
    const row = tx.raw('lists', id);
    if (!row) return;
    const rows = taskRows(ctx, tx.state().tables, id);
    for (const [, task] of rows) if (movedIn(row, task)) leaveSource(ctx, tx, task);
    tx.putRow('lists', id, { data: { ...row.data, readOnly: false }, origin: row.origin });
    for (const [taskId, task] of rows) {
      if (task.sync?.deleted) tx.purge('tasks', taskId);
      else if (task.sync) tx.setSync('tasks', taskId, undefined);
    }
  });
  await dropConflicts(ctx, id);
}

/**
 * A list moved back to this backend after its server copy went (its move's delete landed): kept on
 * the device as the move would end, then created on this backend again with its tasks (`relocate.ts`).
 */
export async function createAgain(ctx: EngineContext, id: string): Promise<void> {
  await keepOnDevice(ctx, id);
  ctx.write((tx) => {
    if (tx.raw('lists', id) && !tx.raw('lists', id)!.sync) placeOn(tx, 'lists', id, ctx.backendId);
  });
}

/**
 * Recreate List (#28): made again at a new address, its tasks as creates (on their origin). A
 * task moved in leaves its source list (`leaveSource`), so it is on the server once, in the new list.
 */
async function recreate(ctx: EngineContext, id: string): Promise<void> {
  ctx.write((tx) => {
    const row = tx.raw('lists', id);
    if (!row) return;
    const rows = taskRows(ctx, tx.state().tables, id);
    for (const [, task] of rows) if (movedIn(row, task)) leaveSource(ctx, tx, task);
    tx.putRow('lists', id, { data: { ...row.data, readOnly: false }, sync: { backend: ctx.backendId }, origin: row.origin });
    for (const [taskId, task] of rows) {
      if (task.sync?.deleted) tx.purge('tasks', taskId);
      else if (task.sync) tx.setSync('tasks', taskId, { backend: ctx.backendId });
    }
  });
  await dropConflicts(ctx, id);
}

/** Try Again: the refused changes of the list and its tasks go out with the next pass. */
function retry(ctx: EngineContext, id: string): void {
  ctx.write((tx) => {
    const row = tx.raw('lists', id);
    if (row?.sync) tx.setSync('lists', id, without(row.sync, 'refused', 'attempts'));
    for (const [taskId, task] of refusedTasks(ctx, tx.state().tables, id)) tx.setSync('tasks', taskId, without(task.sync!, 'refused', 'attempts'));
  });
}

/**
 * Discard: the list's fields go back to the base (on a refusal, only a refused change of the list
 * itself). The tasks' unsent work goes too (#30), all of it on a list turned read-only, the
 * refused rows otherwise: each goes back to its base (a delete comes back, a move returns to its
 * list), and unsent creates go; a refused create's subtasks move up to its parent.
 */
function discardWork(ctx: EngineContext, id: string, reason: ConflictReason | undefined): void {
  ctx.write((tx) => {
    const row = tx.raw('lists', id);
    if (!row?.sync) return;
    const sync = syncOf(row);
    const readOnly = reason === 'becameReadOnly';
    const data = sync.base && (readOnly || sync.refused) ? { ...withFields(row.data, sync.base), readOnly: row.data.readOnly } : row.data;
    tx.putRow('lists', id, { data, sync: without(sync, 'refused', 'attempts'), origin: row.origin });
    if (sync.deleted && sync.refused) {
      // A refused delete: the list and its tasks come back.
      tx.setSync('lists', id, without(syncOf(tx.raw('lists', id)!), 'deleted', 'held', 'force'));
      for (const [taskId, task] of taskRows(ctx, tx.state().tables, id)) {
        if (task.sync?.deleted) tx.setSync('tasks', taskId, without(task.sync, 'deleted'));
      }
    }
    const tables = tx.state().tables;
    const href = sync.remote?.href;
    const rows = readOnly ? taskRows(ctx, tables, id).filter(([, task]) => taskDirty(task, href)) : refusedTasks(ctx, tables, id);
    for (const [taskId, task] of rows) {
      const taskSync = task.sync as TaskSync | undefined;
      if (!taskSync?.remote?.etag || !taskSync.base) {
        if (!readOnly) moveChildrenUp(tx, id, task.data.task);
        tx.purge('tasks', taskId);
        continue;
      }
      const [home, homeRow] = [...tables.lists].find(([, list]) => (list.sync as ListSync | undefined)?.remote?.href === taskSync.remote!.list) ?? [id];
      if (home !== id && homeRow?.sync?.deleted) {
        // A refused move out of a list being deleted can't go back: the task stays here, its edits
        // rolled back, and is created here; its server copy goes with its list.
        leaveSource(ctx, tx, task);
        const { uid, sortOrder, parentUid } = task.data.task;
        tx.putRow('tasks', taskId, {
          data: { ...task.data, task: withParent({ ...taskSync.base, uid, sortOrder }, parentUid) },
          sync: { backend: ctx.backendId },
          origin: task.origin,
        } as Row<TaskRecord>);
        continue;
      }
      tx.putRow('tasks', taskId, {
        data: { ...task.data, listId: home, task: taskSync.base },
        sync: without(taskSync, 'deleted', 'refused', 'attempts', 'uncertain'),
        origin: task.origin,
      });
    }
  });
}

/** The live subtasks of `task` in the list go under its parent (it is going). */
function moveChildrenUp(tx: Tx, listId: string, task: TaskRecord['task']): void {
  const ids = tx.state().index.taskIdByUid.get(listId);
  for (const child of Object.values(tx.state().index.tasksByList.get(listId) ?? {})) {
    const childId = child.parentUid === task.uid ? ids?.get(child.uid) : undefined;
    const row = childId ? tx.get('tasks', childId) : undefined;
    if (childId && row) tx.put('tasks', childId, { ...row.data, task: withParent(child, task.parentUid) });
  }
}
