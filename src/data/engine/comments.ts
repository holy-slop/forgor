import type { Comment } from '../../model';
import { outcomeOf } from '../backends/outcome';
import type { BoardRef, BoardsBackend, CardRef, RemoteCard, RemoteComment } from '../backends/types';
import { mergeComment } from '../deck/merge';
import { errorCategory } from '../errorText';
import type { Row, Tables, Tx } from '../store/types';
import type { Conflict, ConflictOption, Resolution } from '../sync/conflicts';
import { contentId, ownerOf, type BoardRun } from './boardHolds';
import { commentDirty, commentToSend, contentsOf, dropHeld } from './boards';
import { cardObject } from './cards';
import { failed, hasComments, readBoardAgain, type CommentApi } from './contentRows';
import {
  endsPass, passError, refuse, without, type BoardSync, type CardSync, type CommentSync, type EngineContext, type Pass,
} from './types';

/**
 * Comments in the cards step (docs/conflicts.md #49, #50, decision 13): a card's comments are listed
 * when its comment count changed in the board's read, while it is watched (comments don't move the
 * board's token), and before its comment changes are sent. Deletes go first, then edits (merged
 * by words with the comment as listed), then new comments. A new comment is stamped before its
 * POST and posted once: a POST that fails for any reason but sign-in may have landed, so the
 * comment is refused with a warning and never sent again on its own (only Try Again resends it);
 * so is a stamp found when the engine starts (the app stopped while the POST was out). Comments
 * wait for their card's create, never for its holds. A backend without comments keeps them local.
 */

type Entry = [string, Row<Comment>];
type Wanted = Omit<Conflict, 'detectedAt'>;

const UNCERTAIN = 'This comment may already be posted.';
const MATCHED = ' A matching comment appeared.';
const INTERRUPTED = "Couldn't add a comment. This comment may already be posted. Sending it was interrupted.";
const COPIED = 'Your edit of a comment was also changed elsewhere, so it was posted as a new comment.';
const POST: ConflictOption = { id: 'post', label: 'Post as New Comment' };
const DISCARD: ConflictOption = { id: 'discard', label: 'Discard' };

const syncOf = (row: Row<Comment> | undefined) => row?.sync as CommentSync | undefined;
const commentRow = (ctx: EngineContext, id: string) => ctx.store.getState().tables.comments.get(id);
const own = (ctx: EngineContext, row: Row<unknown>) => !row.sync || row.sync.backend === ctx.backendId;
const before = (a: Entry, b: Entry) =>
  a[1].data.createdAt < b[1].data.createdAt ? -1 : a[1].data.createdAt > b[1].data.createdAt ? 1 : a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;

/** The card's comment rows (tombstones included), oldest first. */
function cardComments(tables: Tables, cardId: string): Entry[] {
  return [...tables.comments].filter(([, row]) => row.data.cardId === cardId).sort(before);
}

/** A new comment: no server copy, not deleted. */
const isNew = (row: Row<Comment>) => !syncOf(row)?.remote && !row.sync?.deleted;
/** The text differs from the base of a comment the server has. */
const edited = (row: Row<Comment>) => {
  const sync = syncOf(row);
  return !!sync?.remote && !!sync.base && !row.sync?.deleted && row.data.message !== sync.base.message;
};
const toSend = (ctx: EngineContext, row: Row<Comment>) => commentToSend(row, ctx.backendId);

// -- the start of a run ------------------------------------------------------------------------------

/**
 * A stamp found when the engine starts: the app stopped while the comment's POST was out, so it may
 * have landed. The comment is refused (Try Again resends it); one deleted since just goes.
 */
export function refuseInterrupted(ctx: EngineContext): void {
  const stamped = (row: Row<Comment> | undefined) => !!row?.sync && row.sync.backend === ctx.backendId && !!row.sync.sent && !row.sync.refused && !syncOf(row)!.remote;
  const ids = [...ctx.store.getState().tables.comments].filter(([, row]) => stamped(row)).map(([id]) => id);
  if (!ids.length) return;
  ctx.log('sync: interrupted comment posts refused');
  ctx.write((tx) => {
    for (const id of ids) {
      const row = tx.raw('comments', id);
      if (!stamped(row)) continue;
      if (row!.sync!.deleted) tx.purge('comments', id);
      else tx.setSync('comments', id, refuse(row!.sync!, INTERRUPTED));
    }
  });
}

// -- the step ----------------------------------------------------------------------------------------

/**
 * The board's comments in the cards step, after its contents: comments whose card left before it
 * was created ask #50; then each card of the board the server has is listed when its count in this
 * pass's read (`run`) differs from the one its comments were listed at, when it is watched, when
 * it has comments to send (`push`: the board's read and card changes went through), or with `all`
 * when the read has it (a board moving to the device: comments don't move its token, so every
 * card's are listed before the board goes). A card the read lacks is read to tell deleted (#50)
 * from archived. A transient failure stops the board's comment push until the next pass. Returns
 * whether every listing it needed went through.
 */
export async function syncComments(
  ctx: EngineContext, backend: BoardsBackend, boardId: string, ref: BoardRef, run: BoardRun | undefined, pass: Pass, push: boolean,
  all = false,
): Promise<boolean> {
  if (!hasComments(backend)) return true;
  let complete = true;
  await sweepDeleted(ctx, boardId);
  await holdOrphans(ctx, boardId);
  for (const [cardId] of contentsOf(ctx.store.getState().tables, boardId).cards) {
    const tables = ctx.store.getState().tables;
    const card = tables.cards.get(cardId);
    const sync = card?.sync as CardSync | undefined;
    if (!card || !sync?.remote || sync.deleted || sync.backend !== ctx.backendId) continue;
    const cloud = run?.contents.cards.find((c) => c.ref.cardId === sync.remote!.id);
    if (cloud) await releaseReturned(ctx, boardId, cardId);
    const pending = push && cardComments(ctx.store.getState().tables, cardId).some(([, row]) => toSend(ctx, row));
    const changed = cloud?.card.commentsCount !== undefined && cloud.card.commentsCount !== (sync.comments ?? 0);
    if (!pending && !changed && !pass.watched.has(cardId) && !(all && cloud)) continue;
    const cardRef: CardRef = { boardId: ref.id, stackId: cloud?.ref.stackId ?? sync.remote.column, cardId: sync.remote.id };
    if (run && !cloud && pending) {
      const there = await stillThere(ctx, backend, cardRef);
      if (there === undefined) {
        complete = false;
        continue;
      }
      if (!there) {
        await holdCardGone(ctx, boardId, cardId);
        continue;
      }
    }
    const listed = await listComments(ctx, backend, cardRef);
    if (!listed) {
      complete = false;
      continue;
    }
    const held = new Set<string>();
    ctx.write((tx) => reconcile(ctx, tx, cardId, listed, cloud, held));
    await dropHeld(ctx, held);
    if (!pending) continue;
    const done = await pushCard(ctx, backend, boardId, cardRef, cardId, listed);
    if (run && !cloud) ctx.write((tx) => readBoardAgain(tx, boardId)); // an archived card leaves once its comments went
    if (!done) return false;
  }
  return complete;
}

/**
 * Comments deleted here that have nothing to send: never posted (or a POST that may have landed:
 * a server copy is listed as any other comment), or held on a case the delete settles (#49, #50).
 */
async function sweepDeleted(ctx: EngineContext, boardId: string): Promise<void> {
  const done = (row: Row<Comment>) => own(ctx, row) && !!row.sync?.deleted && (!syncOf(row)?.remote || !!row.sync.held);
  if (!contentsOf(ctx.store.getState().tables, boardId).comments.some(([, row]) => done(row))) return;
  const held = new Set<string>();
  ctx.write((tx) => {
    for (const [id, row] of contentsOf(tx.state().tables, boardId).comments) {
      if (!done(row)) continue;
      if (row.sync?.held) held.add(row.sync.held);
      tx.purge('comments', id);
    }
  });
  await dropHeld(ctx, held);
}

/** The card's comments as listed; undefined after a failure (logged; offline and sign-in end the pass). */
async function listComments(ctx: EngineContext, backend: CommentApi, ref: CardRef): Promise<RemoteComment[] | undefined> {
  try {
    return await backend.listComments(ref);
  } catch (error) {
    const outcome = outcomeOf(error);
    ctx.log(`sync: comment read failed: ${errorCategory(error)}`);
    if (endsPass(outcome)) throw error;
    if (outcome === 'transient') ctx.stall();
    return undefined;
  }
}

/** A card the board's read lacks: still there (archived in the cloud), or deleted. Undefined after a failure. */
async function stillThere(ctx: EngineContext, backend: BoardsBackend, ref: CardRef): Promise<boolean | undefined> {
  try {
    return (await backend.readCard(ref)) !== 'gone';
  } catch (error) {
    const outcome = outcomeOf(error);
    ctx.log(`sync: card read failed: ${errorCategory(error)}`);
    if (endsPass(outcome)) throw error;
    if (outcome === 'transient') ctx.stall();
    return undefined;
  }
}

/** A comment row as the server lists it. */
function dataOf(id: string, cardId: string, cloud: RemoteComment): Comment {
  return { id, cardId, message: cloud.message, author: cloud.author, createdAt: cloud.createdAt, mine: cloud.mine };
}

/**
 * The card's comment rows brought in line with its listing: new comments become rows, a clean row
 * takes the server's text, and a clean row the listing lacks (deleted elsewhere) or a delete here
 * of a comment the server no longer has leaves. Edits and deletes wait for the push; new comments
 * are never matched by their text. Someone else's comment never waits: a stray edit or delete of
 * one takes the server's text back, or leaves when the listing lacks it. The card's count becomes
 * the one its comments were listed at.
 */
function reconcile(ctx: EngineContext, tx: Tx, cardId: string, listed: readonly RemoteComment[], cloud: RemoteCard | undefined, held: Set<string>): void {
  const rows = cardComments(tx.state().tables, cardId).filter(([, row]) => own(ctx, row));
  const byRemote = new Map<number, string>();
  for (const [id, row] of rows) {
    const remote = syncOf(row)?.remote;
    if (remote) byRemote.set(remote.id, id);
  }
  for (const comment of listed) {
    const id = byRemote.get(comment.id);
    if (!id) {
      const newId = tx.newId();
      const sync: CommentSync = { backend: ctx.backendId, remote: { id: comment.id }, base: { message: comment.message } };
      tx.putRow('comments', newId, { data: dataOf(newId, cardId, comment), sync, origin: comment });
      continue;
    }
    const row = tx.raw('comments', id)!;
    if (row.sync?.held || (row.data.mine !== false && (row.sync?.deleted || commentDirty(row)))) continue;
    const next: Row<Comment> = { data: dataOf(id, cardId, comment), sync: { ...without(syncOf(row)!, 'deleted'), base: { message: comment.message } }, origin: comment };
    if (JSON.stringify(next) !== JSON.stringify(row)) tx.putRow('comments', id, next);
  }
  const ids = new Set(listed.map((c) => c.id));
  for (const [id] of rows) {
    const row = tx.raw('comments', id);
    const remote = syncOf(row)?.remote;
    if (!row || !remote || ids.has(remote.id)) continue;
    if (!row.sync?.deleted && (row.sync?.held || (row.data.mine !== false && commentDirty(row)))) continue; // edited here: its push asks (#49)
    if (row.sync?.held) held.add(row.sync.held);
    tx.purge('comments', id);
  }
  const card = tx.raw('cards', cardId);
  const sync = card?.sync as CardSync | undefined;
  const count = cloud?.card.commentsCount ?? listed.length;
  if (sync && sync.comments !== count) tx.setSync('cards', cardId, { ...sync, comments: count } as CardSync);
}

// -- pushing -----------------------------------------------------------------------------------------

/**
 * The card's comment changes over its listing (kept current by the writes): deletes, edits, then
 * new comments, oldest first. False: a transient failure stops the board's comment push.
 */
async function pushCard(ctx: EngineContext, backend: CommentApi, boardId: string, ref: CardRef, cardId: string, listed: RemoteComment[]): Promise<boolean> {
  const rows = () => cardComments(ctx.store.getState().tables, cardId).filter(([, row]) => toSend(ctx, row)).map(([id]) => id);
  for (const id of rows()) if (commentRow(ctx, id)?.sync?.deleted && !(await sendDelete(ctx, backend, ref, id, listed))) return false;
  for (const id of rows()) if (edited(commentRow(ctx, id)!) && !(await sendEdit(ctx, backend, boardId, ref, id, listed))) return false;
  for (const id of rows()) if (isNew(commentRow(ctx, id)!) && !(await sendCreate(ctx, backend, ref, id, listed))) return false;
  return true;
}

/** A comment deleted here: DELETE (one the server no longer has is done; still listed after a 403 or 404 is refused). */
async function sendDelete(ctx: EngineContext, backend: CommentApi, ref: CardRef, id: string, listed: RemoteComment[]): Promise<boolean> {
  const remote = syncOf(commentRow(ctx, id))!.remote!;
  const purge = () => ctx.write((tx) => tx.purge('comments', id));
  if (!listed.some((c) => c.id === remote.id)) {
    purge(); // deleted on both sides
    return true;
  }
  await ctx.stored();
  const result = await backend.removeComment(ref, remote.id);
  if (!result.ok) return failed(ctx, 'comments', id, result, 'delete');
  purge();
  listed.splice(listed.findIndex((c) => c.id === remote.id), 1);
  return true;
}

/**
 * An edit of my comment, merged by words with the comment as listed (#49). Deleted elsewhere: Post
 * as New Comment or Discard. A clash keeps both (decision 13). Written only when the merge differs
 * from the listing; what was sent becomes the base, an edit made meanwhile stays for the next pass.
 */
async function sendEdit(ctx: EngineContext, backend: CommentApi, boardId: string, ref: CardRef, id: string, listed: RemoteComment[]): Promise<boolean> {
  const row = commentRow(ctx, id)!;
  const sync = syncOf(row)!;
  const fresh = listed.find((c) => c.id === sync.remote!.id);
  if (!fresh) {
    await holdEditedGone(ctx, boardId, id);
    return true;
  }
  const mine = row.data.message;
  const { value, conflicts } = mergeComment(sync.base!.message, mine, fresh.message);
  if (conflicts.length) {
    keepBoth(ctx, boardId, id, fresh); // my text is posted with the new comments
    return true;
  }
  let answer = fresh;
  if (value !== fresh.message) {
    await ctx.stored();
    const result = await backend.updateComment(ref, fresh.id, value);
    if (!result.ok) {
      if (result.outcome !== 'gone') return failed(ctx, 'comments', id, result, 'update');
      await holdEditedGone(ctx, boardId, id);
      return true;
    }
    answer = result.value;
    listed.splice(listed.indexOf(fresh), 1, answer);
  }
  ctx.write((tx) => {
    const now = tx.raw('comments', id);
    const nowSync = syncOf(now);
    if (!now || !nowSync) return;
    const data = !now.sync?.deleted && now.data.message === mine ? { ...now.data, message: answer.message } : now.data;
    tx.putRow('comments', id, { data, sync: { ...without(nowSync, 'attempts'), base: { message: answer.message } }, origin: answer });
  });
  return true;
}

/**
 * Decision 13 for a comment: the original takes the cloud's text back (and it as base) and my text
 * becomes a new comment, in one transaction; the notice shows once it committed. Nothing happens
 * when the clash went away meanwhile.
 */
function keepBoth(ctx: EngineContext, boardId: string, id: string, fresh: RemoteComment): void {
  let copied = false;
  ctx.write((tx) => {
    const now = tx.raw('comments', id);
    const sync = syncOf(now);
    if (!now || !sync?.remote || !sync.base || now.sync?.deleted || now.sync?.held) return;
    if (!mergeComment(sync.base.message, now.data.message, fresh.message).conflicts.length) return;
    const copyId = tx.newId();
    tx.put('comments', copyId, { ...now.data, id: copyId, createdAt: ctx.now().toISOString(), mine: true });
    tx.putRow('comments', id, { data: dataOf(id, now.data.cardId, fresh), sync: { ...without(sync, 'attempts'), base: { message: fresh.message } }, origin: fresh });
    copied = true;
  });
  if (copied) ctx.notice(boardId, COPIED);
}

/**
 * A new comment: stamped with the time and the comments listed (stored before the POST), then
 * posted once. A sign-in failure takes the stamp off (it never reached the server). Any other
 * failure may have landed: the comment is refused with the warning (after an offline failure a
 * second listing tells whether a matching comment of mine appeared) and an offline one ends the pass.
 */
async function sendCreate(ctx: EngineContext, backend: CommentApi, ref: CardRef, id: string, listed: RemoteComment[]): Promise<boolean> {
  const unstamp = () => ctx.write((tx) => {
    const now = tx.raw('comments', id);
    if (now?.sync?.sent) tx.setSync('comments', id, without(now.sync, 'sent'));
  });
  const known = listed.map((c) => c.id);
  ctx.write((tx) => {
    const now = tx.raw('comments', id);
    if (now) tx.setSync('comments', id, { ...(now.sync ?? { backend: ctx.backendId }), sent: { at: ctx.now().toISOString(), known: known.map(String) } });
  });
  try {
    await ctx.stored();
  } catch (error) {
    unstamp(); // nothing went out
    throw error;
  }
  const row = commentRow(ctx, id);
  if (!row || !isNew(row) || !row.data.message.trim()) {
    ctx.write((tx) => (tx.raw('comments', id)?.sync?.deleted ? tx.purge('comments', id) : undefined));
    unstamp();
    return true; // deleted or emptied meanwhile
  }
  const message = row.data.message;
  const result = await backend.createComment(ref, message);
  if (result.ok) {
    const posted = result.value;
    listed.push(posted);
    ctx.write((tx) => {
      const now = tx.raw('comments', id);
      if (!now?.sync) return;
      const data = { ...dataOf(id, now.data.cardId, posted), message: now.data.message === message ? posted.message : now.data.message };
      const sync: CommentSync = { ...without(now.sync as CommentSync, 'sent', 'attempts', 'refused'), remote: { id: posted.id }, base: { message: posted.message } };
      tx.putRow('comments', id, { data, sync, origin: posted });
    });
    return true;
  }
  ctx.log(`sync: comment create failed: ${result.outcome}`);
  if (result.outcome === 'auth') {
    unstamp();
    throw passError('auth');
  }
  let warning = UNCERTAIN;
  if (result.outcome === 'offline') {
    const after = await backend.listComments(ref).catch(() => [] as RemoteComment[]);
    if (after.some((c) => c.mine && c.message === message && !known.includes(c.id))) warning += MATCHED;
  }
  ctx.write((tx) => {
    const now = tx.raw('comments', id);
    if (now?.sync) tx.setSync('comments', id, refuse(now.sync, warning));
  });
  if (result.outcome === 'offline') throw passError('offline');
  return true;
}

// -- holds -------------------------------------------------------------------------------------------

/** "Comment on “Card”" where the card is; a comment whose card is gone: "Comment" on the board. */
function commentObject(tables: Tables, boardId: string, id: string, comment: Comment): Conflict['object'] {
  const card = tables.cards.get(comment.cardId)?.data;
  if (!card) return { type: 'comment', key: id, title: 'Comment', where: tables.boards.get(boardId)?.data.title ?? '' };
  return { type: 'comment', key: id, title: `Comment on \u201c${card.title}\u201d`, where: cardObject(tables, boardId, card.id, card).where };
}

/** #49: my edit of a comment deleted elsewhere. Post as New Comment or Discard. */
async function holdEditedGone(ctx: EngineContext, boardId: string, id: string): Promise<void> {
  const tables = ctx.store.getState().tables;
  const row = tables.comments.get(id);
  if (!row) return;
  const conflict: Wanted = {
    id: contentId(boardId, id, 'editedDeleted'), owner: ownerOf(boardId), object: commentObject(tables, boardId, id, row.data), kind: 'editedDeleted',
    options: [POST, DISCARD], detail: { texts: [row.data.message] },
  };
  await ctx.hold('comments', id, conflict, (tx) => {
    const now = tx.raw('comments', id);
    return !!now && edited(now);
  });
}

/** #50: a comment to send whose card is gone (deleted in the cloud, or its create discarded): Discard. */
async function holdGone(ctx: EngineContext, boardId: string, id: string): Promise<void> {
  const tables = ctx.store.getState().tables;
  const row = tables.comments.get(id);
  const cid = contentId(boardId, id, 'containerGone');
  if (!row || row.sync?.held === cid) return;
  const conflict: Wanted = {
    id: cid, owner: ownerOf(boardId), object: commentObject(tables, boardId, id, row.data), kind: 'containerGone',
    options: [DISCARD], detail: { texts: [row.data.message] },
  };
  await ctx.hold('comments', id, conflict, (tx) => {
    const now = tx.raw('comments', id);
    return !!now && !now.sync?.deleted && commentDirty(now);
  });
}

/** The card is deleted in the cloud (Deck deleted its comments): my deletes are done, the rest asks #50. */
async function holdCardGone(ctx: EngineContext, boardId: string, cardId: string): Promise<void> {
  const rows = cardComments(ctx.store.getState().tables, cardId).filter(([, row]) => own(ctx, row) && commentDirty(row));
  const deleted = rows.filter(([, row]) => row.sync?.deleted).map(([id]) => id);
  if (deleted.length) ctx.write((tx) => deleted.forEach((id) => tx.purge('comments', id)));
  for (const [id, row] of rows) if (!row.sync?.deleted) await holdGone(ctx, boardId, id);
}

/** Comments whose card left the device before it was created ask #50 (no request needed). */
async function holdOrphans(ctx: EngineContext, boardId: string): Promise<void> {
  const tables = ctx.store.getState().tables;
  for (const [id, row] of contentsOf(tables, boardId).comments) {
    if (!tables.cards.has(row.data.cardId) && own(ctx, row) && !row.sync?.deleted && commentDirty(row)) await holdGone(ctx, boardId, id);
  }
}

/** The card is in the read again (the cloud restored it): its comments' #50 holds end. */
async function releaseReturned(ctx: EngineContext, boardId: string, cardId: string): Promise<void> {
  const held = new Set<string>();
  const holds = cardComments(ctx.store.getState().tables, cardId).filter(([id, row]) => row.sync?.held === contentId(boardId, id, 'containerGone'));
  if (!holds.length) return;
  ctx.write((tx) => {
    for (const [id] of holds) {
      const now = tx.raw('comments', id);
      if (!now?.sync?.held) continue;
      held.add(now.sync.held);
      tx.setSync('comments', id, without(now.sync, 'held'));
    }
  });
  await dropHeld(ctx, held);
}

/**
 * The held comment rows' conflicts with my text as it is now (decision 12: a held comment stays
 * editable) and the card's current title. Never throws.
 */
export async function reviewComments(ctx: EngineContext, boardId: string): Promise<void> {
  const tables = ctx.store.getState().tables;
  for (const [id, row] of contentsOf(tables, boardId).comments) {
    const cid = row.sync?.held;
    if (!cid || !own(ctx, row) || row.sync?.deleted) continue;
    const current = ctx.center.getSnapshot().conflicts.find((c) => c.id === cid);
    if (!current || current.owner.kind !== 'board') continue;
    const object = commentObject(tables, boardId, id, row.data);
    const detail = { ...current.detail, texts: [row.data.message] };
    if (JSON.stringify([object, detail]) === JSON.stringify([current.object, current.detail])) continue;
    try {
      await ctx.center.update(cid, { object, detail });
    } catch (error) {
      ctx.log(`sync: comment conflict not stored: ${errorCategory(error)}`);
    }
  }
}

// -- resolutions -------------------------------------------------------------------------------------

/**
 * The `board:<id>` resolver's part for comment conflicts. Post as New Comment (#49): the comment
 * becomes a new one with my text (the next pass posts it). Discard (#49, #50): it leaves the
 * device; after #50 the board is read again, so a card the cloud deleted goes once nothing keeps it.
 */
export async function resolveComment(ctx: EngineContext, conflict: Conflict, resolution: Resolution): Promise<void> {
  const boardId = conflict.owner.kind === 'board' ? conflict.owner.id : '';
  const board = ctx.store.getState().tables.boards.get(boardId);
  if ((board?.sync as BoardSync | undefined)?.backend !== ctx.backendId) return; // the board is gone or kept on the device
  const id = conflict.object.key;
  const row = commentRow(ctx, id);
  if (!row?.sync || row.sync.backend !== ctx.backendId) return; // the comment is gone: nothing left to decide
  const unsupported = () => new Error(`Unsupported resolution for a ${conflict.kind} conflict.`);
  const chosen = resolution.kind === 'option' ? resolution.option : undefined;
  if (chosen === undefined || !conflict.options?.some((o) => o.id === chosen)) throw unsupported();
  if (conflict.kind === 'editedDeleted' && chosen === 'post') {
    ctx.write((tx) => {
      const now = tx.raw('comments', id);
      if (now?.sync) tx.setSync('comments', id, { backend: now.sync.backend });
    });
    return;
  }
  if ((conflict.kind === 'editedDeleted' || conflict.kind === 'containerGone') && chosen === 'discard') {
    ctx.write((tx) => {
      tx.purge('comments', id);
      if (conflict.kind === 'containerGone') readBoardAgain(tx, boardId);
    });
    return;
  }
  throw unsupported();
}
