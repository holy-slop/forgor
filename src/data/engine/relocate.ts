import { sameColor } from '../../model';
import { outcomeOf } from '../backends/outcome';
import type { BoardsBackend, ListsBackend, Outcome, RemoteBoard, RemoteList, WriteResult } from '../backends/types';
import { errorCategory } from '../errorText';
import { moveEnded } from '../store/location';
import type { Relocating, Row, SyncMeta, Tables } from '../store/types';
import type { Conflict, ConflictOption, Resolution } from '../sync/conflicts';
import {
  createAgain as createBoardAgain, forgetBoard, keepOnDevice as keepBoardOnDevice, reviewReadOnly as reviewBoardsReadOnly,
} from './boardConflicts';
import { containerId, containerObject, OWNERS } from './containers';
import { contentsOf } from './contentRows';
import {
  createAgain as createListAgain, forgetList, keepOnDevice as keepListOnDevice, reviewReadOnly as reviewListsReadOnly,
} from './lists';
import { movesOut } from './moves';
import { rowsIn } from './rows';
import {
  endsPass, listConfirmed, MAX_ATTEMPTS, passError, without,
  type BoardSync, type CardSync, type ConflictRecord, type EngineContext, type ListSync, type Pass, type TaskSync,
} from './types';

/**
 * Moving a list or board from this backend to the device (Location: On This iPhone; docs/conflicts.md
 * #55). The user's choice sets `sync.relocating` (`store/location.ts`); the item stays synced and
 * fully usable until this step finishes, but sends none of its changes (they stay with it here).
 * It runs after the part's contents step, which reads a moving item every pass (a board, until its
 * first pull and after Delete Anyway, with every card's comments: they don't move its token), and
 * goes only in a pass whose read went through (`Pass.pulled`): unseen cloud edits come in first,
 * and their conflicts are asked as usual (the move waits while a row of it is held, or a task moves
 * out of a list to another of this backend). The token and fields of the first pull are kept
 * (`pulled`). Right before the delete the containers are listed again: when the item's token or
 * fields moved since that pull, the cloud changed it after the pull, so #55 asks (Delete Anyway / Keep
 * It on <backend>) and the item stays synced until it is answered. Otherwise it is deleted on the
 * server, then kept on the device as Keep on This iPhone keeps it (`keepListOnDevice`,
 * `keepBoardOnDevice`: its sync goes, `origin` stays, other people's comments stay read-only).
 * A board takes along what isn't here: its archived cards, and attachments, assigned people and start
 * dates. Directly before its delete, Delete Anyway or not, the server is asked for them; any the user
 * wasn't told about (`relocating.told`) ask #55 too, and a check that fails counts like the delete.
 * The delete is stamped (`relocating.sent`) and stored before it goes out (decision 8): after a
 * lost answer the item may be gone on the server, so it is never forgotten as deleted on both
 * sides, and moving it back keeps a marker (`relocating.back`, `store/location.ts`) until a
 * listing shows whether it must be created there again (the lists and boards steps).
 *
 * An item the server doesn't have (never created, or deleted in the cloud meanwhile) just becomes a
 * device item. An item deleted here while its delete was out goes; one moved back to the backend
 * meanwhile is created there again. A refused delete (or the fifth transient failure, or the fifth
 * failed listing of a board's comments in a row) waits on the item's `readOnly` conflict (reason
 * `relocating`): Keep on This iPhone (a device copy; the server's stays) / Try Again / Discard My
 * Change (the move ends; what waited is sent). Offline, the pass
 * ends before this step: the move waits like any change. A comment added in the cloud after the
 * first pull isn't asked about (comments don't move a board's token).
 */

type Kind = 'lists' | 'boards';
type Next = 'next' | 'stop';

const DELETE: ConflictOption = { id: 'delete', label: 'Delete Anyway' };
const keepOn = (label: string): ConflictOption => ({ id: 'keep', label: `Keep It on ${label}` });

/** The #55 conflict of a list or board. */
export const relocateConflictId = (kind: Kind, id: string): string => containerId(kind, id, 'containerDeleteChanged');

/**
 * A conflict this step owns: the #55 `containerDeleteChanged` it recorded (not a delete's, #29,
 * #47), or the `readOnly` of an item whose move was refused. Both say so in their reason, so a
 * choice answers what the conflict asked even when the row changed since (moved back, say).
 */
export function isRelocation(conflict: Conflict): boolean {
  return (conflict.kind === 'containerDeleteChanged' || conflict.kind === 'readOnly') && conflict.detail?.reason === 'relocating';
}

/** The row's move to the device, while it is a live row of this backend (not moved back). */
function movingOf(ctx: EngineContext, row: Row<unknown> | undefined): Relocating | undefined {
  const relocating = row?.sync && row.sync.backend === ctx.backendId && !row.sync.deleted ? row.sync.relocating : undefined;
  return relocating?.back ? undefined : relocating;
}

const rowOf = (ctx: EngineContext, kind: Kind, id: string): Row<unknown> | undefined => ctx.store.getState().tables[kind].get(id);
const nameOf = (row: Row<unknown>) => ((row.data as { name?: string; title?: string }).name ?? (row.data as { title?: string }).title ?? '');

function setRelocating(ctx: EngineContext, kind: Kind, id: string, next: (relocating: Relocating, sync: SyncMeta) => SyncMeta): void {
  ctx.write((tx) => {
    const sync = tx.raw(kind, id)?.sync;
    // Moved back meanwhile (`back`): nothing of the move is recorded any more; its listing settles it.
    if (sync?.relocating && !sync.deleted && !sync.relocating.back) tx.setSync(kind, id, next(sync.relocating, sync));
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
    const moving = movingOf(ctx, row);
    if (!moving || moving.refused) continue; // refused: its readOnly conflict first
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
    const moving = movingOf(ctx, row);
    if (!moving || moving.refused) continue;
    if (!pass.relocations?.has(id)) {
      ctx.stall(); // moving since the pass started (re-linked by its listing, #54): the next pass moves it
      continue;
    }
    if ((await relocateBoard(ctx, backend, pass, id)) === 'stop') return;
  }
}

type Pulled = NonNullable<Relocating['pulled']>;

/** How the move of one kind of container reads its state, lists it again and deletes it on the server. */
interface Mover<L extends { token?: string }> {
  kind: Kind;
  /** The server has it: the listing would have adopted a create that landed. */
  onServer(sync: SyncMeta): boolean;
  /** As listed in this pass. */
  listed(pass: Pass, id: string): L | undefined;
  /** It waits: a row of it is held (or a merge folded), or a task moves out of a list. */
  waits(tables: Tables, id: string, sync: SyncMeta): boolean;
  /** The fields its first pull keeps (with the listed token). */
  pulledFields(sync: SyncMeta): Pulled['fields'];
  /** It in a fresh listing (none: deleted, or a board archived, in the cloud meanwhile). Throws when the listing fails. */
  listAgain(sync: SyncMeta): Promise<L | undefined>;
  /** The fresh listing has its fields as pulled. */
  sameFields(now: L, pulled: Pulled): boolean;
  /** What the delete would delete that the user doesn't see here (a board's; a list's `remove` checks itself, #56). Throws when it can't be told. */
  losses?(listed: L): Promise<string[]>;
  /** `wanted`: asked again after a check of its own (a list's), directly before the DELETE. */
  remove(sync: SyncMeta, listed: L, wanted: () => boolean): Promise<WriteResult<void>>;
}

const listMover = (ctx: EngineContext, backend: ListsBackend): Mover<RemoteList> => ({
  kind: 'lists',
  onServer: (sync) => listConfirmed(sync),
  listed: (pass, id) => pass.listed!.get(id),
  waits: (tables, id, sync) => {
    const held = rowsIn(ctx.store, tables, id).some(([, task]) => !!task.sync?.held || !!(task.sync as TaskSync | undefined)?.folded);
    return held || movesOut(ctx, id, (sync as ListSync).remote!.href);
  },
  pulledFields: (sync) => {
    const base = (sync as ListSync).base!;
    return { name: base.name, color: base.color, icon: base.icon ?? '' };
  },
  listAgain: async (sync) => (await backend.listContainers()).find((cloud) => cloud.ref.href === (sync as ListSync).remote!.href),
  sameFields: (now, pulled) => now.fields.name === pulled.fields.name && sameColor(now.fields.color, pulled.fields.color)
    && (now.fields.icon ?? '') === pulled.fields.icon,
  remove: (sync, _listed, wanted) => backend.removeList({ href: (sync as ListSync).remote!.href }, wanted),
});

const boardMover = (backend: BoardsBackend): Mover<RemoteBoard> => ({
  kind: 'boards',
  onServer: (sync) => !!(sync as BoardSync).remote,
  listed: (pass, id) => pass.boards!.get(id),
  waits: (tables, id) => {
    const contents = contentsOf(tables, id);
    return [...contents.columns, ...contents.labels, ...contents.cards, ...contents.comments]
      .some(([, item]) => !!item.sync?.held || !!(item.sync as CardSync | undefined)?.folded);
  },
  pulledFields: (sync) => {
    const base = (sync as BoardSync).base!;
    return { title: base.title, color: base.color };
  },
  listAgain: async (sync) => (await backend.listContainers()).find((cloud) => cloud.ref.id === (sync as BoardSync).remote!.id),
  sameFields: (now, pulled) => now.fields.title === pulled.fields.title && sameColor(now.fields.color, pulled.fields.color),
  losses: (listed) => backend.readLosses(listed.ref),
  remove: (_sync, listed) => backend.removeBoard(listed.ref),
});

const relocateList = (ctx: EngineContext, backend: ListsBackend, pass: Pass, id: string) => relocate(ctx, listMover(ctx, backend), pass, id);
const relocateBoard = (ctx: EngineContext, backend: BoardsBackend, pass: Pass, id: string) => relocate(ctx, boardMover(backend), pass, id);

/**
 * One list or board moving to the device: kept on the device when the server never had it; waits
 * while it is missing from this pass's listing, held, a row of it waits, or its read failed;
 * otherwise (unless Delete Anyway) its first pull is kept and the containers are listed again
 * (#55 asks when the cloud changed it since), then the delete is stamped, stored and sent.
 */
async function relocate<L extends { token?: string }>(ctx: EngineContext, mover: Mover<L>, pass: Pass, id: string): Promise<Next> {
  const { kind } = mover;
  const tables = ctx.store.getState().tables;
  const sync = tables[kind].get(id)!.sync!;
  if (!mover.onServer(sync)) {
    await KEEP[kind](ctx, id); // not on the server: the listing would have adopted a create that landed
    return 'next';
  }
  const listed = mover.listed(pass, id);
  if (!listed || pass.gone.has(id) || sync.held) return 'next'; // missing: the listing kept it here; held: its conflict first
  if (mover.waits(tables, id, sync)) return 'next';
  if (!pass.pulled?.has(id)) return 'next'; // its read (or a card's comments) failed this pass: a later pass pulls it, Delete Anyway too
  const relocating = sync.relocating!;
  if (!relocating.force) {
    const pulled = relocating.pulled ?? { token: listed.token, fields: mover.pulledFields(sync) };
    if (!relocating.pulled) setRelocating(ctx, kind, id, (r, s) => ({ ...s, relocating: { ...r, pulled } }));
    let now: L | undefined;
    try {
      now = await mover.listAgain(sync);
    } catch (error) {
      return failedCheck(ctx, pass, kind, id, error);
    }
    if (!now) {
      await KEEP[kind](ctx, id); // deleted (or a board archived) in the cloud meanwhile
      return 'next';
    }
    if (!mover.sameFields(now, pulled) || (pulled.token !== undefined && now.token !== pulled.token)) {
      // What would go besides, in the same question; not known now, the check before the delete asks about it.
      let losses: string[] | undefined;
      try {
        losses = await untold(ctx, mover, id, listed);
      } catch (error) {
        if (endsPass(outcomeOf(error))) throw error;
      }
      await ask(ctx, kind, id, losses, true);
      return 'next';
    }
  }
  stampSent(ctx, kind, id);
  await ctx.stored();
  let losses: string[];
  try {
    losses = await untold(ctx, mover, id, listed);
  } catch (error) {
    return failedCheck(ctx, pass, kind, id, error);
  }
  const wanted = () => !!movingOf(ctx, rowOf(ctx, kind, id)) && !rowOf(ctx, kind, id)?.sync?.held;
  if (!wanted()) return 'next'; // answered or changed meanwhile
  if (losses.length) {
    await ask(ctx, kind, id, losses);
    return 'next';
  }
  const result = await mover.remove(sync, listed, wanted);
  if (!result.ok && result.unwanted) return 'next'; // moved back or deleted here while the check was out: nothing was sent
  if (!result.ok && result.holdsOther) {
    // It holds more than reminders (#56): the server has it, so the move is over and what waited is sent.
    ctx.log('sync: relocation refused: the list holds more than tasks');
    setRelocating(ctx, kind, id, (_r, s) => ({ ...without(s, 'relocating'), stays: 'move', ...(result.shared ? { staysShared: true } : {}) }));
    await reviewListsReadOnly(ctx, pass);
    ctx.stall();
    return 'next';
  }
  if (!result.ok && result.outcome !== 'gone') return failed(ctx, pass, kind, id, result);
  await settle(ctx, kind, id);
  return 'next';
}

/** What the delete would delete that the user wasn't told, asked of the server now. When it is shared with more by now: with everyone, as they are counted. */
async function untold<L extends { token?: string }>(ctx: EngineContext, mover: Mover<L>, id: string, listed: L): Promise<string[]> {
  const losses = (await mover.losses?.(listed)) ?? [];
  const told = new Set(rowOf(ctx, mover.kind, id)?.sync?.relocating?.told);
  const isShare = (key: string) => key.startsWith('share:');
  const more = losses.some((key) => isShare(key) && !told.has(key));
  return losses.filter((key) => !told.has(key) || (more && isShare(key)));
}

/** Decision 8: the delete is marked sent, stored with `ctx.stored()` before the request. */
function stampSent(ctx: EngineContext, kind: Kind, id: string): void {
  if (!rowOf(ctx, kind, id)?.sync?.relocating?.sent) setRelocating(ctx, kind, id, (r, s) => ({ ...s, relocating: { ...r, sent: true } }));
}

const KEEP = { lists: keepListOnDevice, boards: keepBoardOnDevice } as const;
const AGAIN = { lists: createListAgain, boards: createBoardAgain } as const;
const FORGET = { lists: (ctx: EngineContext, id: string) => forgetList(ctx, id), boards: forgetBoard } as const;

/**
 * The server copy is gone: the item ends as the user wants it now. Deleted here meanwhile, it goes
 * with its contents; moved back to the backend meanwhile, it is created there again (its rows as
 * creates); otherwise it stays on the device.
 */
async function settle(ctx: EngineContext, kind: Kind, id: string): Promise<void> {
  const now = rowOf(ctx, kind, id);
  if (!now) return;
  if (now.sync?.deleted) return FORGET[kind](ctx, id);
  const back = !!now.sync && now.sync.backend === ctx.backendId && (!now.sync.relocating || !!now.sync.relocating.back);
  await (back ? AGAIN[kind](ctx, id) : KEEP[kind](ctx, id));
}

/** #55: the cloud changed the item after its pull, or `losses` would go with it unsaid. Recorded first, then the item is held on it. */
async function ask(ctx: EngineContext, kind: Kind, id: string, losses: string[] = [], changed = false): Promise<void> {
  const row = rowOf(ctx, kind, id)!;
  const conflict: ConflictRecord = {
    id: relocateConflictId(kind, id), owner: OWNERS[kind],
    object: containerObject(kind, id, nameOf(row)),
    kind: 'containerDeleteChanged', options: [DELETE, keepOn(ctx.backendLabel)], detail: { reason: 'relocating', ...(losses.length ? { losses, ...(changed ? { changed } : {}) } : {}) },
  };
  await ctx.hold(kind, id, conflict, (tx) => !!movingOf(ctx, tx.raw(kind, id)));
}

/** The listing before the delete failed: offline and sign-in end the pass; anything else counts like the delete it is for. */
function failedCheck(ctx: EngineContext, pass: Pass, kind: Kind, id: string, error: unknown): Promise<Next> | Next {
  ctx.log(`sync: relocation check failed: ${errorCategory(error)}`);
  const outcome = outcomeOf(error);
  if (endsPass(outcome)) throw error;
  return failed(ctx, pass, kind, id, { outcome: outcome === 'refused' ? 'transient' : outcome, unchecked: true });
}

/**
 * A failed delete. Offline and sign-in end the pass. An item moved back meanwhile records nothing
 * (the next listing shows whether the server still has it). A refusal (or the fifth transient failure)
 * marks the move `refused`: it waits on the item's `readOnly` conflict, recorded now (Keep on This
 * iPhone / Try Again / Discard My Change). Otherwise the attempt counts and the step stops until
 * the backoff's next pass.
 */
async function failed(ctx: EngineContext, pass: Pass, kind: Kind, id: string, result: { outcome: Outcome; unchecked?: true }): Promise<Next> {
  const { outcome } = result;
  ctx.log(`sync: relocation delete failed: ${outcome}`);
  if (endsPass(outcome)) throw passError(outcome);
  const relocating = rowOf(ctx, kind, id)?.sync?.relocating;
  if (relocating?.back) return 'next'; // moved back while it was out: no refusal to ask about, its listing settles it
  const attempts = (relocating?.attempts ?? 0) + 1;
  if (outcome !== 'refused' && attempts < MAX_ATTEMPTS) {
    setRelocating(ctx, kind, id, (r, s) => ({ ...s, relocating: { ...r, attempts } }));
    ctx.stall();
    return 'stop';
  }
  // A refusal answers that the delete didn't happen; a fifth transient failure may have landed (`sent` stays).
  const done = outcome === 'refused' ? (['attempts', 'force', 'sent'] as const) : (['attempts', 'force'] as const);
  setRelocating(ctx, kind, id, (r, s) => ({ ...s, relocating: { ...without(r, ...done), refused: true, ...(result.unchecked ? { unchecked: true } : {}) } }));
  await (kind === 'lists' ? reviewListsReadOnly : reviewBoardsReadOnly)(ctx, pass);
  return 'next';
}

/**
 * A read the move waits for failed: a board's comments, listed in full before its first pull
 * (`contents.ts`). Failed reads in a row (`failedReads`, apart from the delete's attempts) refuse
 * the move on the fifth, on the item's refused-move conflict like a delete that keeps failing
 * (decision 10); until then the step waits for the backoff's next pass.
 */
export function failedRead(ctx: EngineContext, kind: Kind, id: string): void {
  const relocating = movingOf(ctx, rowOf(ctx, kind, id));
  if (!relocating || relocating.refused) return;
  const failedReads = (relocating.failedReads ?? 0) + 1;
  if (failedReads < MAX_ATTEMPTS) {
    setRelocating(ctx, kind, id, (r, s) => ({ ...s, relocating: { ...r, failedReads } }));
    ctx.stall();
    return;
  }
  setRelocating(ctx, kind, id, (r, s) => ({ ...s, relocating: { ...without(r, 'failedReads', 'attempts', 'force'), refused: true, unchecked: true } }));
}

/** The reads the move waits for went through: the count of failed ones starts over. */
export function readWent(ctx: EngineContext, kind: Kind, id: string): void {
  if (movingOf(ctx, rowOf(ctx, kind, id))?.failedReads !== undefined) {
    setRelocating(ctx, kind, id, (r, s) => ({ ...s, relocating: without(r, 'failedReads') }));
  }
}

// -- resolving -------------------------------------------------------------------------------------

/**
 * A choice on a conflict of this step (`isRelocation`). #55: Delete Anyway sends the delete with
 * the next pass whose read goes through, unchecked (that read merges what changed first); Keep It
 * on <backend> ends the move: the item stays synced and its changes go out again. The hold ends
 * either way. A refused move (`readOnly`): Keep on This iPhone keeps a device copy (the server's
 * stays, and comes back as its own item); Try Again sends the delete again; Discard My Change ends
 * the move as Keep It does.
 */
export async function resolveRelocation(ctx: EngineContext, kind: Kind, conflict: Conflict, resolution: Resolution): Promise<void> {
  const id = conflict.object.key;
  const row = rowOf(ctx, kind, id);
  if (!row?.sync || row.sync.backend !== ctx.backendId) return; // gone, or on the device already: nothing left to decide
  if (row.sync.relocating?.back) return; // moved back: its listing settles it
  const chosen = resolution.kind === 'option' ? resolution.option : undefined;
  if (conflict.kind === 'readOnly') {
    if (chosen === 'device') return KEEP[kind](ctx, id);
    if (chosen === 'retry') return setRelocating(ctx, kind, id, (r, s) => ({ ...s, relocating: without(r, 'refused', 'unchecked', 'attempts', 'failedReads') }));
    if (chosen === 'discard') return setRelocating(ctx, kind, id, (_r, s) => moveEnded(s));
    throw new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
  }
  if (chosen !== 'delete' && chosen !== 'keep') throw new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
  ctx.write((tx) => {
    const sync = tx.raw(kind, id)?.sync;
    if (!sync) return;
    const rest = sync.held === conflict.id ? without(sync, 'held') : sync;
    if (!rest.relocating) tx.setSync(kind, id, rest); // moved back meanwhile
    else if (chosen === 'keep') tx.setSync(kind, id, moveEnded(rest));
    else {
      const { told = [] } = rest.relocating;
      const { losses } = conflict.detail ?? {}; // told now: only these, so what comes since asks again
      tx.setSync(kind, id, { ...rest, relocating: { ...rest.relocating, force: true, ...(losses ? { told: [...new Set([...told, ...losses])] } : {}) } });
    }
  });
}
