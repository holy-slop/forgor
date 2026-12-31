import { sameColor, type Board, type Card, type FieldConflict } from '../../model';
import { failure, outcomeOf } from '../backends/outcome';
import type { BoardContents, BoardsBackend, RemoteBoard } from '../backends/types';
import { mergeNamed } from '../deck/merge';
import { formerOf, keptBoard, placedKept, relinkBoard, relinked, settlePlaced, unlinkBoard } from '../account/formerRemote';
import { errorCategory } from '../errorText';
import type { Row, SyncMeta, Tables, Tx } from '../store/types';
import type { ConflictOption } from '../sync/conflicts';
import {
  boardFieldsChanged, boardRow, createAgain, discardLostRights, forgetBoard, idOf, keepOnDevice, noColumnNotice, objectOf, ownBoards,
  pendingWork, removing, reviewConflicts, syncOf,
} from './boardConflicts';
import { idsOf, shownChanged } from './cards';
import { BOARDS, failed, heldFields, holdFields as holdContainerFields, KEEP } from './containers';
import {
  adoptable, cardDirty, cardWorkPending, columnDirty, commentDirty, commentWorkPending, contentsOf, dropHeld, hasComments, labelDirty,
} from './contentRows';
import { endsPass, without, type BoardSync, type CardSync, type ConflictRecord, type EngineContext, type Pass } from './types';

/**
 * The boards step (docs/conflicts.md #47, #48, #54): the board listing, adoption of uncertain
 * creates, rights, the boards' fields merged three ways, and their own creates, field changes,
 * archives and deletes. Its conflicts are reviewed, resolved and rolled back in `boardConflicts.ts`.
 */

const anyway = (archive: boolean): ConflictOption => ({ id: 'delete', label: archive ? 'Archive Anyway' : 'Delete Anyway' });

type Fields = NonNullable<BoardSync['base']>;
type Field = keyof Fields;

const remoteOf = (cloud: RemoteBoard): NonNullable<BoardSync['remote']> =>
  (cloud.token === undefined ? { id: cloud.ref.id } : { id: cloud.ref.id, token: cloud.token });

/**
 * #54: whether the kept board can re-link to its server copy as listed. Its local changes (a row
 * that differs from its remembered base, or has none: made while signed out) must be ones the
 * listed rights allow, since #48 would discard the rest silently: without edit rights none at all,
 * without manage rights none to the board, its columns or tags.
 */
function boardRelinks(tables: Tables, id: string, backend: string, account: string, cloud: RemoteBoard): boolean {
  if (cloud.canEdit && cloud.canManage) return true;
  const board = tables.boards.get(id);
  if (!board) return false;
  const view = <T>(row: Row<T>) => relinked(row, backend, account);
  const contents = contentsOf(tables, id);
  const viewBoard = view(board);
  const manage = !syncOf(viewBoard)?.base || boardFieldsChanged(viewBoard)
    || contents.columns.some(([, row]) => columnDirty(view(row))) || contents.labels.some(([, row]) => labelDirty(view(row)));
  if (manage) return false;
  if (cloud.canEdit) return true;
  return !contents.cards.some(([, row]) => cardDirty(view(row)))
    && !contents.comments.some(([, row]) => row.data.mine !== false && commentDirty(view(row)));
}

// -- the step ------------------------------------------------------------------------------------

/**
 * The boards step of a pass (docs/conflicts.md #47, #48): the listing, then the boards' own
 * creates, field changes, archives and deletes, then the board conflicts brought up to date. A
 * listing that fails ends the step (it throws), except a 404: a server without Deck has no boards,
 * and the step ends quietly.
 */
export async function syncBoards(ctx: EngineContext, backend: BoardsBackend, pass: Pass): Promise<void> {
  let listing: RemoteBoard[];
  try {
    listing = await backend.listContainers();
  } catch (error) {
    if (outcomeOf(error) !== 'gone') throw error;
    ctx.log('sync: no boards on this server');
    return;
  }
  await applyListing(ctx, listing, pass);
  try {
    await pushBoards(ctx, backend, pass);
  } finally {
    await reviewConflicts(ctx, pass);
  }
}

/**
 * Matches the listed boards to rows by remote id: stamped creates whose POST may have landed are
 * adopted first (decision 8; also one kept at sign-out with only its stamp, `relinkSentBoards`),
 * a board kept on this iPhone at sign-out from this account re-links (#54: its remembered sync is
 * back, so it merges like any board; also one moved back here since, `settlePlacedBoards`), new
 * boards become rows, listed rights are taken as server data and discard what they no longer
 * allow (#48), and the others merge their fields three ways (#47).
 * Boards of this backend missing from the listing are gone: removed without pending work, kept
 * for it (`pass.gone`).
 */
async function applyListing(ctx: EngineContext, listing: RemoteBoard[], pass: Pass): Promise<void> {
  const listed = new Map<string, RemoteBoard>();
  const holds: { id: string; cloud: RemoteBoard }[] = [];
  const missing: string[] = [];
  const held = new Set<string>();
  const notices: [string, string][] = [];
  ctx.write((tx) => {
    settlePlacedBoards(ctx, tx, listing);
    relinkSentBoards(ctx, tx, listing);
    const own = [...tx.state().tables.boards].filter(([, row]) => row.sync?.backend === ctx.backendId);
    const byRemote = new Map<number, string>();
    for (const [id, row] of own) {
      const remote = syncOf(row).remote;
      if (remote) byRemote.set(remote.id, id);
    }
    for (const [id, row] of own) {
      const sync = syncOf(row);
      const found = !sync.remote && sync.sent ? adoptableBoard(listing, sync.sent, row.data, byRemote) : undefined;
      if (!found) continue;
      byRemote.set(found.ref.id, id);
      tx.putRow('boards', id, {
        data: { ...row.data, canEdit: found.canEdit, canManage: found.canManage },
        sync: { ...without(sync, 'sent', 'attempts', 'refused'), remote: remoteOf(found), base: { ...found.fields } },
        origin: found.origin,
      });
    }
    for (const cloud of listing) {
      let id = byRemote.get(cloud.ref.id);
      let kept = id ? undefined : keptBoard(tx.state().tables, ctx.backendId, ctx.account, cloud.ref.id);
      // A kept board whose changes the listed rights would discard (#48) stays on the device beside its server copy (#54).
      if (kept && !boardRelinks(tx.state().tables, kept, ctx.backendId, ctx.account!, cloud)) {
        unlinkBoard(tx, kept);
        kept = undefined;
      }
      if (kept) {
        relinkBoard(tx, kept, ctx.backendId, ctx.account!); // #54: kept at sign-out from this account
        byRemote.set(cloud.ref.id, kept);
        id = kept;
      }
      if (!id) {
        const former = ctx.former.boards.get(cloud.ref.id);
        const newId = former !== undefined && !tx.raw('boards', former) ? former : tx.newId();
        const data: Board = { id: newId, title: cloud.fields.title, color: cloud.fields.color, archived: false, canEdit: cloud.canEdit, canManage: cloud.canManage };
        const sync: BoardSync = { backend: ctx.backendId, remote: remoteOf(cloud), base: { ...cloud.fields } };
        tx.putRow('boards', newId, { data, sync, origin: cloud.origin });
        listed.set(newId, cloud);
        continue;
      }
      listed.set(id, cloud);
      const moved = syncOf(tx.raw('boards', id)!);
      // Moved back to this backend after its move's delete was sent, and still here: the move just ends.
      if (moved.relocating?.back) tx.setSync('boards', id, without(moved, 'relocating'));
      const before = tx.raw('boards', id)!;
      if (before.data.canEdit !== cloud.canEdit || before.data.canManage !== cloud.canManage) {
        tx.putRow('boards', id, { data: { ...before.data, canEdit: cloud.canEdit, canManage: cloud.canManage }, sync: before.sync, origin: before.origin });
      }
      refreshToken(tx, id, cloud);
      for (const title of discardLostRights(tx, id, cloud, held)) notices.push([id, noColumnNotice(title)]);
      const row = tx.raw('boards', id)!;
      if (syncOf(row).deleted) continue; // a queued delete keeps the base it was made against
      const plan = mergePlan(ctx, id, row, cloud);
      if (plan.fresh.length) holds.push({ id, cloud });
      else applyMerge(tx, id, row, plan);
    }
    for (const [id, row] of own) if (syncOf(row).remote && !listed.has(id)) missing.push(id);
  });
  pass.boards = listed;
  await dropHeld(ctx, held);
  for (const [id, message] of notices) ctx.notice(id, message);
  for (const id of missing) {
    const row = boardRow(ctx, id);
    if (!row) continue;
    // Moving to the device and gone from the server (its delete may have landed): it stays here,
    // or is created again when it was moved back meanwhile (`relocate.ts`).
    const relocating = removing(row) ? undefined : syncOf(row).relocating;
    if (relocating?.back) await createAgain(ctx, id);
    else if (relocating) await keepOnDevice(ctx, id);
    else if (!removing(row) && pendingWork(ctx.store.getState().tables, id, { deletes: false }).count > 0) pass.gone.add(id);
    else await forgetBoard(ctx, id); // removed on both sides, or nothing to lose
  }
  for (const { id, cloud } of holds) await holdFields(ctx, id, cloud, pass);
}

/**
 * Kept boards moved back here before a listing re-linked them (`placedKept`): back as kept boards,
 * so the listing re-links them, when their server copy is listed (or, for one whose create was
 * only stamped, a board it may have made); otherwise creates here that forget their server copies.
 */
function settlePlacedBoards(ctx: EngineContext, tx: Tx, listing: RemoteBoard[]): void {
  for (const [id, row] of [...tx.state().tables.boards]) {
    if (!placedKept(row, ctx.backendId)) continue;
    const former = formerOf({ data: row.data, formerRemote: row.formerRemote }, ctx.backendId, ctx.account);
    const remote = former?.remote as BoardSync['remote'];
    const cloud = remote ? listing.find((c) => c.ref.id === remote.id)
      : former?.sent ? adoptableBoard(listing, former.sent, row.data, knownBoards(ctx, tx.state().tables)) : undefined;
    settlePlaced(tx, 'boards', id, ctx.backendId,
      () => !!cloud && boardRelinks(tx.state().tables, id, ctx.backendId, ctx.account!, cloud),
      () => unlinkBoard(tx, id));
  }
}

/**
 * #54 with decision 8: a board kept at sign-out from this account whose create was stamped but never
 * confirmed (`formerRemote.sent`, no remote) re-links when the listing has a board its POST may
 * have made, so the adoption that follows maps it there instead of pulling that board as a second
 * one. Boards that synced, or that kept boards will re-link to, are never taken.
 */
function relinkSentBoards(ctx: EngineContext, tx: Tx, listing: RemoteBoard[]): void {
  if (ctx.account === undefined) return;
  const tables = tx.state().tables;
  const taken = knownBoards(ctx, tables);
  for (const [id, row] of tables.boards) {
    const former = formerOf(row, ctx.backendId, ctx.account);
    if (!former?.sent || former.remote !== undefined) continue;
    const found = adoptableBoard(listing, former.sent, row.data, taken);
    if (!found || !boardRelinks(tx.state().tables, id, ctx.backendId, ctx.account, found)) continue;
    relinkBoard(tx, id, ctx.backendId, ctx.account);
    taken.set(found.ref.id, id);
  }
}

/** The server boards rows have (synced, or kept at sign-out from this account), by remote id. */
function knownBoards(ctx: EngineContext, tables: Tables): Map<number, string> {
  const known = new Map<number, string>();
  for (const [id, row] of tables.boards) {
    const remote = row.sync?.backend === ctx.backendId ? syncOf(row).remote : (formerOf(row, ctx.backendId, ctx.account)?.remote as BoardSync['remote']);
    if (remote) known.set(remote.id, id);
  }
  return known;
}

/** The listed token (lastModified) is server data: the row takes it as listed (its `contentToken` stays). */
function refreshToken(tx: Tx, id: string, cloud: RemoteBoard): void {
  const sync = tx.raw('boards', id)?.sync as BoardSync | undefined;
  if (!sync?.remote || sync.remote.token === cloud.token) return;
  const remote = without(sync.remote, 'token');
  tx.setSync('boards', id, { ...sync, remote: cloud.token === undefined ? remote : { ...remote, token: cloud.token } } as BoardSync);
}

/**
 * Decision 8: the first listed board not known when the create was stamped, not another row's,
 * with the same title and colour, and made no earlier than the stamp less 15 minutes.
 */
function adoptableBoard(listing: RemoteBoard[], sent: NonNullable<SyncMeta['sent']>, board: Board, taken: Map<number, string>): RemoteBoard | undefined {
  return adoptable(listing, sent, taken, (cloud) => ({ id: cloud.ref.id, lastModified: cloud.token === undefined ? undefined : Number(cloud.token) }),
    (cloud) => cloud.fields.title === board.title && sameColor(cloud.fields.color, board.color));
}

interface MergePlan {
  value: Fields;
  cloud: Fields;
  /** Conflicts in fields not held yet: a conflict to record (or extend). */
  fresh: FieldConflict[];
}

/** The listed fields merged into the row's (`held`: fields kept as mine, decided by their conflict). */
function mergePlan(ctx: EngineContext, id: string, row: Row<Board>, cloud: RemoteBoard, held = heldFields(ctx, idOf(id, 'fields'), syncOf(row).held)): MergePlan {
  const mine: Fields = { title: row.data.title, color: row.data.color };
  const { value, conflicts } = mergeNamed(syncOf(row).base!, mine, cloud.fields);
  for (const field of held) value[field as Field] = mine[field as Field];
  return { value, cloud: { ...cloud.fields }, fresh: conflicts.filter((c) => !held.has(c.field)) };
}

/** The merged fields become the row's, the listing its base (written only when something changed). */
function applyMerge(tx: Tx, id: string, row: Row<Board>, plan: MergePlan, held?: string): void {
  const sync = syncOf(row);
  // The same colour in another spelling stays as the row has it.
  const color = sameColor(plan.value.color, row.data.color) ? row.data.color : plan.value.color;
  const data = { ...row.data, title: plan.value.title, color };
  const unchanged = data.title === row.data.title && color === row.data.color && sync.base?.title === plan.cloud.title && sync.base.color === plan.cloud.color;
  if (unchanged && (held === undefined || sync.held === held)) return;
  tx.putRow('boards', id, { data, sync: { ...sync, base: plan.cloud, ...(held ? { held } : {}) }, origin: row.origin });
}

/**
 * #47: a field changed on both sides to different values. The conflict is recorded first, then
 * the row is held on it (merged fields applied, conflicted ones mine, the listing as base). If it
 * can't be recorded, the board's field update waits this pass (`pass.unheld`) and the next pass
 * meets it again.
 */
async function holdFields(ctx: EngineContext, id: string, cloud: RemoteBoard, pass: Pass): Promise<void> {
  const held = await holdContainerFields(ctx, {
    table: 'boards', id, cid: idOf(id, 'fields'), owner: BOARDS,
    read: () => boardRow(ctx, id),
    readIn: (tx) => tx.raw('boards', id),
    holdable: (row): row is Row<Board> => !!row?.sync && !row.sync.deleted && !!syncOf(row).remote,
    object: (row) => objectOf(id, row.data.title),
    plan: (row, kept) => mergePlan(ctx, id, row, cloud, kept),
    apply: (tx, row, plan, cid) => applyMerge(tx, id, row, plan, cid),
  });
  if (held === false) pass.unheld.add(id);
}

// -- pushing ---------------------------------------------------------------------------------------

/**
 * The boards' own changes, after a listing: creates, then field changes, then archives and
 * deletes (a board with a held card waits; an archive also waits for a refused card or comment).
 * A board moving to the device sends none (`relocate.ts`). A transient failure stops the rest until
 * the next pass; refusals wait for the user.
 */
async function pushBoards(ctx: EngineContext, backend: BoardsBackend, pass: Pass): Promise<void> {
  for (const [id] of ownBoards(ctx)) {
    const row = boardRow(ctx, id);
    if (!row || syncOf(row).remote) continue;
    if (removing(row)) {
      await forgetBoard(ctx, id); // never made: a stamped create the listing had would be adopted
      continue;
    }
    if (syncOf(row).refused || syncOf(row).relocating) continue; // moving to the device: never created (`relocate.ts`)
    if (!(await sendCreate(ctx, backend, id, pass))) return;
  }
  for (const [id] of ownBoards(ctx)) {
    const row = boardRow(ctx, id);
    const sync = row?.sync as BoardSync | undefined;
    const current = pass.boards?.get(id);
    if (!row || !sync?.remote || sync.deleted || sync.refused || sync.relocating || !current || pass.gone.has(id) || pass.unheld.has(id)) continue;
    const patch = patchOf(ctx, id, row);
    if (patch && !(await sendUpdate(ctx, backend, id, patch, current, pass))) return;
  }
  for (const [id] of ownBoards(ctx)) {
    const row = boardRow(ctx, id);
    const sync = row?.sync as BoardSync | undefined;
    if (!row || !sync?.remote || !removing(row) || sync.refused || sync.held === idOf(id, 'containerDeleteChanged') || !pass.boards?.has(id)) continue;
    // Decision 12: a held card holds its board's archive or delete; an archive waits for the cards to send,
    // and for a refused card or comment change (its readOnly conflict decides it: archiving would drop it).
    const tables = ctx.store.getState().tables;
    const contents = contentsOf(tables, id);
    if (contents.cards.some(([, card]) => !!card.sync?.held)) continue;
    if (!sync.deleted && ([...contents.cards, ...contents.comments].some(([, item]) => !!item.sync?.refused)
      || cardWorkPending(tables, id, ctx.backendId) || (hasComments(backend) && commentWorkPending(tables, id, ctx.backendId)))) continue;
    if (!(await sendRemoval(ctx, backend, id, pass))) return;
  }
}

/**
 * Decision 8: the create is stamped with the time and the boards known (stored before the POST),
 * so after a lost answer or a crash the next listing adopts it instead of creating it again.
 */
async function sendCreate(ctx: EngineContext, backend: BoardsBackend, id: string, pass: Pass): Promise<boolean> {
  ctx.write((tx) => {
    const row = tx.raw('boards', id);
    if (!row?.sync) return;
    const known = [...tx.state().tables.boards.values()].flatMap((other) => {
      const remote = other.sync?.backend === ctx.backendId ? (other.sync as BoardSync).remote : undefined;
      return remote ? [String(remote.id)] : [];
    });
    tx.setSync('boards', id, { ...row.sync, sent: { at: ctx.now().toISOString(), known } });
  });
  await ctx.stored();
  const row = boardRow(ctx, id);
  if (!row?.sync || removing(row) || syncOf(row).remote) return true; // removed meanwhile: the next listing settles it
  const result = await backend.createBoard({ title: row.data.title, color: row.data.color });
  if (!result.ok) return failed(ctx, 'boards', id, result, 'create');
  const created = result.value;
  ctx.write((tx) => {
    const now = tx.raw('boards', id);
    if (!now?.sync) return;
    const data = { ...now.data, canEdit: created.canEdit, canManage: created.canManage };
    const sync: BoardSync = { ...without(syncOf(now), 'sent', 'attempts', 'refused'), remote: remoteOf(created), base: { ...created.fields } };
    tx.putRow('boards', id, { data, sync, origin: created.origin });
  });
  pass.boards?.set(id, created);
  return true;
}

/** The fields that differ from the base (the listing just merged), held ones aside. */
function patchOf(ctx: EngineContext, id: string, row: Row<Board>): Partial<Fields> | undefined {
  const sync = syncOf(row);
  const base = sync.base!;
  const held = heldFields(ctx, idOf(id, 'fields'), sync.held);
  const patch: Partial<Fields> = {};
  if (!held.has('title') && row.data.title !== base.title) patch.title = row.data.title;
  if (!held.has('color') && !sameColor(row.data.color, base.color)) patch.color = row.data.color;
  return Object.keys(patch).length ? patch : undefined;
}

/** One PUT of the changed fields over the board as listed in this pass (the others go as listed). */
async function sendUpdate(ctx: EngineContext, backend: BoardsBackend, id: string, patch: Partial<Fields>, current: RemoteBoard, pass: Pass): Promise<boolean> {
  await ctx.stored();
  const result = await backend.updateBoard(current.ref, patch, current);
  if (!result.ok) return failed(ctx, 'boards', id, result, 'update');
  const value = result.value;
  ctx.write((tx) => {
    const now = tx.raw('boards', id);
    const sync = now?.sync as BoardSync | undefined;
    if (!now || !sync?.base) return;
    // Only the sent fields: another client's change of the others is merged at the next listing.
    const base = { ...sync.base };
    if ('title' in patch) base.title = value.fields.title;
    if ('color' in patch) base.color = value.fields.color;
    tx.putRow('boards', id, { data: now.data, sync: { ...without(sync, 'attempts'), base }, origin: value.origin });
  });
  pass.boards?.set(id, value); // an archive later in the pass goes over the board as it is now
  return true;
}

/**
 * #47: before archiving or deleting, a board whose contents were never read, or whose token
 * changed since they were (`contentToken`), is read; cards the cloud added or changed since the
 * device had them (`cloudChanged`) hold the removal on `containerDeleteChanged`. Archive or Delete Anyway (`force`) skips the check. A failed
 * check counts an attempt like a failed removal (`failed`: the fifth refuses it).
 */
async function sendRemoval(ctx: EngineContext, backend: BoardsBackend, id: string, pass: Pass): Promise<boolean> {
  const sync = syncOf(boardRow(ctx, id)!);
  const current = pass.boards!.get(id)!;
  const read = sync.remote!.contentToken;
  if (!sync.force && (read === undefined || read !== current.token)) {
    let contents: BoardContents | 'gone';
    try {
      contents = await backend.readContents(current.ref);
    } catch (error) {
      ctx.log(`sync: board check failed: ${errorCategory(error)}`);
      const outcome = outcomeOf(error);
      if (endsPass(outcome)) throw error;
      // Counts like the removal it is for (decision 10); gone: the next listing settles it.
      return failed(ctx, 'boards', id, { ...failure(error, outcome), unchecked: true }, sync.deleted ? 'delete' : 'archive');
    }
    if (contents === 'gone') {
      await forgetBoard(ctx, id); // removed in the cloud meanwhile
      return true;
    }
    const row = boardRow(ctx, id);
    if (!row || !removing(row)) return true; // kept meanwhile
    const changed = cloudChanged(ctx, id, current, contents);
    if (changed.length) {
      const conflict: ConflictRecord = {
        id: idOf(id, 'containerDeleteChanged'), owner: BOARDS, object: objectOf(id, row.data.title), kind: 'containerDeleteChanged',
        options: [anyway(!row.sync?.deleted), KEEP.boards],
        detail: { affected: changed.map((card) => card.card.title), keys: changed.map((card) => String(card.ref.cardId)) },
      };
      await ctx.hold('boards', id, conflict, (tx) => {
        const now = tx.raw('boards', id);
        return !!now && removing(now);
      });
      return true;
    }
  }
  await ctx.stored();
  const row = boardRow(ctx, id);
  if (!row || !removing(row)) return true;
  const archive = !row.sync?.deleted;
  const result = archive ? await backend.archiveBoard(current.ref, current) : await backend.removeBoard(current.ref);
  if (!result.ok) return failed(ctx, 'boards', id, result, archive ? 'archive' : 'delete');
  await forgetBoard(ctx, id);
  return true;
}

/**
 * The cloud's cards added or changed since the device last had them, as #29 counts a list's tasks:
 * one no card row of the board has (tombstones included), one in another stack than its row's
 * server copy, and one whose last change time differs from its row's (without a time on either
 * side: whose shown fields differ from its row's base).
 */
function cloudChanged(ctx: EngineContext, boardId: string, current: RemoteBoard, contents: BoardContents): BoardContents['cards'] {
  const tables = ctx.store.getState().tables;
  const rows = new Map<number, Row<Card>>();
  for (const [, card] of contentsOf(tables, boardId).cards) {
    const remote = (card.sync as CardSync | undefined)?.remote;
    if (remote) rows.set(remote.id, card);
  }
  const ids = idsOf(ctx, tables, { boardId, ref: current.ref, contents, waiting: new Set(), landed: new Set() });
  return contents.cards.filter((cloud) => {
    const row = rows.get(cloud.ref.cardId);
    const sync = row?.sync as CardSync | undefined;
    if (!row || !sync?.remote) return true;
    if (sync.remote.column !== cloud.ref.stackId) return true;
    if (sync.remote.lastModified !== undefined && cloud.lastModified !== undefined) return sync.remote.lastModified !== cloud.lastModified;
    return !!sync.base && shownChanged(row, cloud, ids);
  });
}
