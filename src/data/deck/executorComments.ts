import { errorCategory, errorText } from '../errorText';
import { runInSession } from '../session';
import { COMMENT_CARD_GONE, COMMENT_GONE, OpConflict, type ConflictDraft } from './conflicts';
import { missing, realId, Run, type ExecContext, type Op } from './executorRun';
import { mergeComment } from './merge';
import { findCard, placeCard, type Commit } from './transforms';
import type { CardRef, DeckApi, DeckComment } from './types';

/** The comment ops (executor.ts): add, edit and delete. */

export type CommentOp = Op<'addComment' | 'editComment' | 'deleteComment'>;

/**
 * A comment POST whose delivery is uncertain (it failed after it may have reached the server): the
 * op is refused with this warning, never sent again by itself nor adopted by its text (only the
 * user's Retry sends it again).
 */
export class UncertainPost extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UncertainPost';
  }
}

const UNCERTAIN = 'This comment may already be posted.';

/** Why a comment stamped before a restart (its POST cut short) is refused instead of sent. */
export const INTERRUPTED_POST = `${UNCERTAIN} Sending it was interrupted.`;

/**
 * #49, #50. Each request runs in the write session on its own, so a sign-in resumes that request,
 * never the op (a POST that landed is not sent again because its readback needed a sign-in).
 */
export async function comment(api: DeckApi, op: CommentOp, ctx: ExecContext): Promise<Commit> {
  const run = new Run(api, ctx);
  switch (op.kind) {
    case 'addComment': return addComment(run, op);
    case 'editComment': return editComment(run, op, realId(ctx, op.cardId));
    case 'deleteComment': return deleteComment(run, op, realId(ctx, op.cardId));
  }
}

const inSession = <T>(run: Run, request: () => Promise<T>) => runInSession(run.api.session, request);

/** The comment's subject for a conflict: "Comment on “Card”", where the card is. */
function commentObject(run: Run, key: number | string, cardId: number): ConflictDraft['object'] {
  const card = findCard(run.ctx.confirmed(), cardId);
  const title = card ? `Comment on \u201c${card.title}\u201d` : 'Comment';
  return { type: 'comment', id: key, title, where: card ? run.where(card.stackId) : run.ctx.confirmed().board.title };
}

/** #50: the card a comment goes to is gone in the cloud (Copy the text, or Discard). */
function cardGone(run: Run, key: number | string, cardId: number, text: string): OpConflict {
  return new OpConflict({ kind: 'containerGone', object: commentObject(run, key, cardId), options: COMMENT_CARD_GONE, detail: { texts: [text] } });
}

/** The card's route as last confirmed (comment routes need only its id). */
function commentRef(run: Run, cardId: number): CardRef {
  return run.ref({ id: cardId, stackId: findCard(run.ctx.confirmed(), cardId)?.stackId ?? 0 });
}

/** After a write: the card's comment count read back. A failed readback must never invite a duplicate POST. */
async function readBack(run: Run, ref: CardRef): Promise<Commit> {
  try {
    const fresh = await inSession(run, () => run.api.getCard(ref));
    return (state) => placeCard(state, fresh);
  } catch {
    run.ctx.refreshLater?.();
    return (state) => state;
  }
}

/** Never conflicts, unless the card is gone (#50), also when it was never created (its create was discarded). */
async function addComment(run: Run, op: Op<'addComment'>): Promise<Commit> {
  const id = run.ctx.resolveId(op.cardId);
  if (id < 0) throw cardGone(run, `new:${op.opId}`, id, op.message);
  const read = await inSession(run, () => run.read(id, commentRef(run, id).stackId));
  if (!read) throw cardGone(run, `new:${op.opId}`, id, op.message);
  const { posted, listed } = await postComment(run.api, read.ref, op.message);
  run.ctx.commented?.(id, { added: posted });
  // The listing accounts for the card's count: the card as read, with this comment counted.
  if (listed === read.card.commentsCount) return (state) => placeCard(state, { ...read.card, commentsCount: listed + 1 });
  return readBack(run, read.ref);
}

/** The card's comments now; a card gone in the cloud is #50 (its comments went with it). */
async function listedComments(run: Run, op: CommentOp, id: number, text: string): Promise<DeckComment[]> {
  const ref = commentRef(run, id);
  try {
    return await inSession(run, () => run.api.listComments(ref));
  } catch (err) {
    if (!missing(err) || (await inSession(run, () => run.read(id, ref.stackId)))) throw err;
    throw cardGone(run, 'commentId' in op ? op.commentId : `new:${op.opId}`, id, text);
  }
}

/**
 * #49: my edit three-way on words against the comment as the cloud has it now; an overlap records a
 * `text` conflict, and a comment deleted in the cloud asks (post my text as a new comment, or discard).
 */
async function editComment(run: Run, op: Op<'editComment'>, id: number): Promise<Commit> {
  const fresh = (await listedComments(run, op, id, op.message)).find((c) => c.id === op.commentId);
  if (!fresh) {
    throw new OpConflict({
      kind: 'editedDeleted', object: commentObject(run, op.commentId, id), options: COMMENT_GONE, detail: { texts: [op.message] },
    });
  }
  const { value, conflicts } = mergeComment(op.base, op.message, fresh.message);
  if (conflicts.length) throw new OpConflict({ kind: 'fields', object: commentObject(run, op.commentId, id), fields: conflicts });
  const saved = value === fresh.message ? fresh
    : await inSession(run, () => run.api.updateComment(commentRef(run, id), op.commentId, value));
  run.ctx.commented?.(id, { edited: { ...fresh, ...saved, message: value } });
  return (state) => state;
}

/** Deletes never conflict: a comment (or card) the cloud deleted too is done. */
async function deleteComment(run: Run, op: Op<'deleteComment'>, id: number): Promise<Commit> {
  const ref = commentRef(run, id);
  try {
    await inSession(run, () => run.api.deleteComment(ref, op.commentId));
  } catch (err) {
    if (!missing(err)) throw err;
    // Not the author's to delete, or gone: only gone is done.
    const listed = await listedComments(run, op, id, '').catch((e) => {
      if (e instanceof OpConflict) return [];
      throw e;
    });
    if (listed.some((c) => c.id === op.commentId)) throw err;
  }
  run.ctx.commented?.(id, { deleted: op.commentId });
  return findCard(run.ctx.confirmed(), id) ? readBack(run, ref) : (state) => state;
}

/**
 * Posts once. Any failure but a sign-in may have reached the server: the baseline (listed first)
 * tells a new matching comment, and the op is refused with the warning (`UncertainPost`). Returns
 * the comment and how many the baseline listed.
 */
async function postComment(api: DeckApi, ref: CardRef, message: string): Promise<{ posted: DeckComment; listed: number }> {
  const comments = await runInSession(api.session, () => api.listComments(ref));
  // The baseline excludes older identical posts, including ones in the same second.
  const before = new Set(comments.map(c => c.id));
  try {
    return { posted: await runInSession(api.session, () => api.createComment(ref, message)), listed: comments.length };
  } catch (error) {
    const category = errorCategory(error);
    if (category === 'auth') throw error;
    const warning = `${UNCERTAIN} ${errorText(error)}`;
    if (category === 'offline') {
      // Only verification can resume after an ambiguous POST. Even an empty
      // read can race a late commit, so it cannot rule out a duplicate.
      const after = await runInSession(api.session, () => api.listComments(ref)).catch(() => []);
      if (after.some(c => c.isOwn === true && c.message === message && !before.has(c.id))) {
        throw new UncertainPost(`${warning} A matching comment appeared.`);
      }
    }
    throw new UncertainPost(warning);
  }
}
