import { sameColor } from '../../model';
import { outcomeOf } from '../backends/outcome';
import type { BoardsBackend, ListsBackend, Outcome } from '../backends/types';
import { errorCategory } from '../errorText';
import type { Relocating, Row, SyncMeta } from '../store/types';
import { conflictId, type Conflict, type ConflictOption, type Resolution } from '../sync/conflicts';
import { BOARDS, contentsOf, keepOnDevice as keepBoardOnDevice } from './boards';
import { COLLECTIONS, keepOnDevice as keepListOnDevice } from './lists';
import { movesOut } from './moves';
import { rowsIn } from './rows';
import {
  endsPass, listConfirmed, MAX_ATTEMPTS, passError, without,
  type BoardSync, type CardSync, type ConflictRecord, type EngineContext, type ListSync, type Pass, type TaskSync,
} from './types';

/**
 * Moving a list or board from this backend to the device (Location: On This Device; docs/conflicts.md
 * #55). The user's choice sets `sync.relocating` (`store/location.ts`); the item stays synced and
 * fully usable until this step finishes, but sends none of its changes (they stay with it here).
 * It runs after the part's contents step, so the item was pulled and merged in this pass (its
 * contents read at the listed token, or unchanged since their last read): unseen cloud edits come
 * in first, and their conflicts are asked as usual (the move waits while a row of it is held, or a
 * task moves out of a list to another of this backend). The token and fields of that first pull are
 * kept (`pulled`). Right before the delete the containers are listed again: when the item's token or
 * fields moved since that pull, the cloud changed it after the pull, so #55 asks (Delete Anyway / Keep
 * It on <backend>) and the item stays synced until it is answered. Otherwise it is deleted on the
 * server, then kept on the device as Keep on This iPhone keeps it (`keepListOnDevice`,
 * `keepBoardOnDevice`: its sync goes, `origin` stays, other people's comments stay read-only).
 *
 * An item the server doesn't have (never created, or deleted in the cloud meanwhile) just becomes a
 * device item. A refused delete (or the fifth transient failure) ends the move: the item stays on the
 * backend, with a notice. Offline, the pass ends before this step: the move waits like any change.
 * Comments don't move a board's token, so a comment added in the cloud after the pull isn't asked about.
 */

type Kind = 'lists' | 'boards';
type Next = 'next' | 'stop';

const DELETE: ConflictOption = { id: 'delete', label: 'Delete Anyway' };
const keepOn = (label: string): ConflictOption => ({ id: 'keep', label: `Keep It on ${label}` });
const OWNERS = { lists: COLLECTIONS, boards: BOARDS } as const;
const WHERE = { lists: 'Lists', boards: 'Boards' } as const;

/** The #55 conflict of a list or board. */
export const relocateConflictId = (kind: Kind, id: string): string => conflictId(OWNERS[kind], id, 'containerDeleteChanged');

/** A `containerDeleteChanged` conflict this step recorded (#55), not a delete's (#29, #47). */
export const isRelocation = (conflict: Conflict): boolean => conflict.kind === 'containerDeleteChanged' && conflict.detail?.reason === 'relocating';

/** The row's move to the device, while it is a live row of this backend. */
function movingOf(ctx: EngineContext, row: Row<unknown> | undefined): Relocating | undefined {
  return row?.sync && row.sync.backend === ctx.backendId && !row.sync.deleted ? row.sync.relocating : undefined;
}

const rowOf = (ctx: EngineContext, kind: Kind, id: string): Row<unknown> | undefined => ctx.store.getState().tables[kind].get(id);
const nameOf = (row: Row<unknown>) => ((row.data as { name?: string; title?: string }).name ?? (row.data as { title?: string }).title ?? '');

function setRelocating(ctx: EngineContext, kind: Kind, id: string, next: (relocating: Relocating, sync: SyncMeta) => SyncMeta): void {
  ctx.write((tx) => {
    const sync = tx.raw(kind, id)?.sync;
    if (sync?.relocating && !sync.deleted) tx.setSync(kind, id, next(sync.relocating, sync));
  });
}

// -- at the start of a pass ------------------------------------------------------------------------

/**
 * Lists and boards deleted here while they were moving to the device: the delete wins (it goes as
 * any delete, with its own check), so the move and its #55 conflict end. Returns the ones that may
 * move this pass (`Pass.relocations`): a list a task moves out of waits for a later pass.
 */
export async function settleRelocations(ctx: EngineContext): Promise<Set<string>> {
  const ended: string[] = [];
  const due = new Set<string>();
  for (const kind of ['lists', 'boards'] as const) {
    for (const [id, row] of ctx.store.getState().tables[kind]) {
      if (row.sync?.backend !== ctx.backendId || !row.sync.relocating) continue;
      if (!row.sync.deleted) {
        const href = (row.sync as ListSync).remote?.href;
        if (kind === 'boards' || href === undefined || !movesOut(ctx, id, href)) due.add(id);
        continue;
      }
      const cid = relocateConflictId(kind, id);
      ctx.write((tx) => {
        const sync = tx.raw(kind, id)?.sync;
        if (sync?.relocating) tx.setSync(kind, id, sync.held === cid ? without(sync, 'relocating', 'held') : without(sync, 'relocating'));
      });
      ended.push(cid);
    }
  }
  for (const cid of ended) {
    await ctx.center.drop(cid).catch((error) => ctx.log(`sync: relocation conflict not dropped: ${errorCategory(error)}`));
  }
  return due;
}

// -- the steps -------------------------------------------------------------------------------------

/** The lists of this backend moving to the device, after the tasks step. */
export async function relocateLists(ctx: EngineContext, backend: ListsBackend, pass: Pass): Promise<void> {
  if (!pass.listed) return; // no listing this pass: nothing is known about the lists
  for (const [id, row] of [...ctx.store.getState().tables.lists]) {
    if (!movingOf(ctx, row)) continue;
    if (!pass.relocations?.has(id)) {
      // A task moved out of it in this pass: the next pass pulls it again, then it moves.
      if (!movesOut(ctx, id, (row.sync as ListSync).remote?.href ?? '')) ctx.stall();
      continue;
    }
    if ((await relocateList(ctx, backend, pass, id)) === 'stop') return;
  }
}

/** The boards of this backend moving to the device, after the cards step. */
export async function relocateBoards(ctx: EngineContext, backend: BoardsBackend, pass: Pass): Promise<void> {
  if (!pass.boards) return;
  for (const [id, row] of [...ctx.store.getState().tables.boards]) {
    if (movingOf(ctx, row) && pass.relocations?.has(id) && (await relocateBoard(ctx, backend, pass, id)) === 'stop') return;
  }
}

async function relocateList(ctx: EngineContext, backend: ListsBackend, pass: Pass, id: string): Promise<Next> {
  const tables = ctx.store.getState().tables;
  const row = tables.lists.get(id)!;
  const sync = row.sync as ListSync;
  if (!listConfirmed(sync)) {
    await keepListOnDevice(ctx, id); // not on the server: the listing would have adopted a create that landed
    return 'next';
  }
  const listed = pass.listed!.get(id);
  const href = sync.remote!.href;
  if (!listed || pass.gone.has(id) || sync.held) return 'next'; // missing: the listing kept it here; held: its conflict first
  const held = rowsIn(ctx.store, tables, id).some(([, task]) => !!task.sync?.held || !!(task.sync as TaskSync | undefined)?.folded);
  if (held || movesOut(ctx, id, href)) return 'next';
  const relocating = sync.relocating!;
  if (!relocating.force) {
    if (listed.token !== undefined && sync.remote!.contentToken !== listed.token) return 'next'; // not pulled yet (its read failed)
    const base = sync.base!;
    const pulled = relocating.pulled ?? { token: listed.token, fields: { name: base.name, color: base.color, icon: base.icon ?? '' } };
    if (!relocating.pulled) setRelocating(ctx, 'lists', id, (r, s) => ({ ...s, relocating: { ...r, pulled } }));
    let listing;
    try {
      listing = await backend.listContainers();
    } catch (error) {
      return failedCheck(ctx, 'lists', id, error);
    }
    const now = listing.find((cloud) => cloud.ref.href === href);
    if (!now) {
      await keepListOnDevice(ctx, id); // deleted in the cloud meanwhile
      return 'next';
    }
    const same = now.fields.name === pulled.fields.name && sameColor(now.fields.color, pulled.fields.color)
      && (now.fields.icon ?? '') === pulled.fields.icon && (pulled.token === undefined || now.token === pulled.token);
    if (!same) {
      await ask(ctx, 'lists', id);
      return 'next';
    }
  }
  await ctx.stored();
  if (!movingOf(ctx, rowOf(ctx, 'lists', id)) || rowOf(ctx, 'lists', id)?.sync?.held) return 'next'; // answered or changed meanwhile
  const result = await backend.removeList({ href });
  if (!result.ok && result.outcome !== 'gone') return failed(ctx, 'lists', id, result);
  await keepListOnDevice(ctx, id);
  return 'next';
}

async function relocateBoard(ctx: EngineContext, backend: BoardsBackend, pass: Pass, id: string): Promise<Next> {
  const tables = ctx.store.getState().tables;
  const row = tables.boards.get(id)!;
  const sync = row.sync as BoardSync;
  if (!sync.remote) {
    await keepBoardOnDevice(ctx, id); // not on the server: the listing would have adopted a create that landed
    return 'next';
  }
  const listed = pass.boards!.get(id);
  if (!listed || pass.gone.has(id) || sync.held) return 'next';
  const contents = contentsOf(tables, id);
  const held = [...contents.columns, ...contents.labels, ...contents.cards, ...contents.comments]
    .some(([, item]) => !!item.sync?.held || !!(item.sync as CardSync | undefined)?.folded);
  if (held) return 'next';
  const relocating = sync.relocating!;
  if (!relocating.force) {
    if (listed.token !== undefined && sync.remote.contentToken !== listed.token) return 'next'; // not pulled yet
    const base = sync.base!;
    const pulled = relocating.pulled ?? { token: listed.token, fields: { title: base.title, color: base.color } };
    if (!relocating.pulled) setRelocating(ctx, 'boards', id, (r, s) => ({ ...s, relocating: { ...r, pulled } }));
    let listing;
    try {
      listing = await backend.listContainers();
    } catch (error) {
      return failedCheck(ctx, 'boards', id, error);
    }
    const now = listing.find((cloud) => cloud.ref.id === sync.remote!.id);
    if (!now) {
      await keepBoardOnDevice(ctx, id); // deleted (or archived) in the cloud meanwhile
      return 'next';
    }
    const same = now.fields.title === pulled.fields.title && sameColor(now.fields.color, pulled.fields.color)
      && (pulled.token === undefined || now.token === pulled.token);
    if (!same) {
      await ask(ctx, 'boards', id);
      return 'next';
    }
  }
  await ctx.stored();
  if (!movingOf(ctx, rowOf(ctx, 'boards', id)) || rowOf(ctx, 'boards', id)?.sync?.held) return 'next';
  const result = await backend.removeBoard(listed.ref);
  if (!result.ok && result.outcome !== 'gone') return failed(ctx, 'boards', id, result);
  await keepBoardOnDevice(ctx, id);
  return 'next';
}

/** #55: the cloud changed the item after its pull. Recorded first, then the item is held on it. */
async function ask(ctx: EngineContext, kind: Kind, id: string): Promise<void> {
  const row = rowOf(ctx, kind, id)!;
  const conflict: ConflictRecord = {
    id: relocateConflictId(kind, id), owner: OWNERS[kind],
    object: { type: kind === 'lists' ? 'list' : 'board', key: id, title: nameOf(row), where: WHERE[kind] },
    kind: 'containerDeleteChanged', options: [DELETE, keepOn(ctx.backendLabel)], detail: { reason: 'relocating' },
  };
  await ctx.hold(kind, id, conflict, (tx) => !!movingOf(ctx, tx.raw(kind, id)));
}

/** The listing before the delete failed: offline and sign-in end the pass; anything else counts like the delete it is for. */
function failedCheck(ctx: EngineContext, kind: Kind, id: string, error: unknown): Next {
  ctx.log(`sync: relocation check failed: ${errorCategory(error)}`);
  const outcome = outcomeOf(error);
  if (endsPass(outcome)) throw error;
  return failed(ctx, kind, id, { outcome: outcome === 'refused' ? 'transient' : outcome });
}

/**
 * A failed delete. Offline and sign-in end the pass. A refusal (or the fifth transient failure)
 * ends the move: the item stays on the backend, and a notice says so. Otherwise the attempt counts
 * and the step stops until the backoff's next pass.
 */
function failed(ctx: EngineContext, kind: Kind, id: string, result: { outcome: Outcome }): Next {
  const { outcome } = result;
  ctx.log(`sync: relocation delete failed: ${outcome}`);
  if (endsPass(outcome)) throw passError(outcome);
  const relocating = rowOf(ctx, kind, id)?.sync?.relocating;
  const attempts = (relocating?.attempts ?? 0) + 1;
  if (outcome !== 'refused' && attempts < MAX_ATTEMPTS) {
    setRelocating(ctx, kind, id, (r, s) => ({ ...s, relocating: { ...r, attempts } }));
    ctx.stall();
    return 'stop';
  }
  setRelocating(ctx, kind, id, (_r, s) => without(s, 'relocating'));
  const row = rowOf(ctx, kind, id);
  if (row) ctx.notice(id, `"${nameOf(row)}" couldn't be removed from ${ctx.backendLabel}, so it stays there.`);
  return 'next';
}

// -- resolving -------------------------------------------------------------------------------------

/**
 * A #55 choice. Delete Anyway: the delete goes with the next pass, unchecked (that pass's pull
 * merges what changed first). Keep It on <backend>: the move ends; the item stays synced and its
 * changes go out again. The hold ends either way.
 */
export function resolveRelocation(ctx: EngineContext, kind: Kind, conflict: Conflict, resolution: Resolution): void {
  const id = conflict.object.key;
  const row = rowOf(ctx, kind, id);
  if (!row?.sync || row.sync.backend !== ctx.backendId) return; // gone, or on the device already: nothing left to decide
  const chosen = resolution.kind === 'option' ? resolution.option : undefined;
  if (chosen !== 'delete' && chosen !== 'keep') throw new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
  ctx.write((tx) => {
    const sync = tx.raw(kind, id)?.sync;
    if (!sync) return;
    const rest = sync.held === conflict.id ? without(sync, 'held') : sync;
    if (!rest.relocating) tx.setSync(kind, id, rest); // moved back meanwhile
    else if (chosen === 'keep') tx.setSync(kind, id, without(rest, 'relocating'));
    else tx.setSync(kind, id, { ...rest, relocating: { ...rest.relocating, force: true } });
  });
}
