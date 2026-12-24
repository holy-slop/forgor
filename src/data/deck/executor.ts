import { errorCategory, errorText } from '../errorText';
import { HttpError } from '../errors';
import { runInSession } from '../session';
import { nextOrder } from './order';
import { labelDelta, type DeckOp } from './ops';
import {
  findCard,
  moveIndex,
  placeCard,
  removeBoardState,
  removeStackState,
  renameStackState,
  reorderStacks,
  sortStacks,
  withBoard,
  withCard,
  withLabel,
  type BoardState,
  type Commit,
} from './transforms';
import type { CardRef, CardVersion, CardWriteResult, DeckApi, DeckCard } from './types';

/**
 * Sends one `DeckOp` and resolves with how its answer folds into the confirmed state. The caller
 * (the board controller's single FIFO worker) runs ops one at a time, inside the write session.
 */

export interface ExecContext {
  /** The server id for a temporary id once its creation ran (otherwise the id itself). */
  resolveId(id: number): number;
  /** The last confirmed server state of the board. */
  confirmed(): BoardState;
  /** Recorded for later (uncertain creates, spec decision 8); not used yet. */
  now(): Date;
  /** A creation answered: `tempId` is now `id`. */
  created?(tempId: number, id: number): void;
  /** A card write landed (`changedOnServer`: on top of a version changed elsewhere). */
  cardSaved?(op: DeckOp, card: CardWriteResult): void;
  /** The write landed but its readback failed: read the board again later. */
  refreshLater?(): void;
}

export type { Commit };

/** The op refers to an item whose creation failed: drop it without a notice. */
export class SkipOp extends Error {}

/** At run time: the server id (the creation ran before), or skip if the creation failed. */
function realId(ctx: ExecContext, id: number): number {
  const real = ctx.resolveId(id);
  if (real < 0) throw new SkipOp();
  return real;
}

/** The card's current route, from the confirmed state. */
export function cardRef(ctx: ExecContext, cardId: number): CardRef {
  const id = realId(ctx, cardId);
  const state = ctx.confirmed();
  const card = findCard(state, id);
  if (!card) throw new HttpError('The card no longer exists.', 404);
  return { boardId: state.board.id, stackId: card.stackId, cardId: id };
}

export async function runOp(api: DeckApi, op: DeckOp, ctx: ExecContext): Promise<Commit> {
  const boardId = ctx.confirmed().board.id;
  if ('tempId' in op && ctx.resolveId(op.tempId) > 0) {
    // It was created before (its id was stored, then the app stopped before the op was done):
    // adopt that item instead of creating a second one, and read the board to show it.
    ctx.refreshLater?.();
    return (s) => s;
  }
  switch (op.kind) {
    case 'createCard': {
      const sid = realId(ctx, op.stackId);
      const stack = ctx.confirmed().stacks.find((x) => x.id === sid);
      if (!stack) throw new Error('The column no longer exists.');
      const created = await api.createCard(boardId, sid, { title: op.title, order: nextOrder(stack.cards), ...op.fields });
      ctx.created?.(op.tempId, created.id);
      return (s) => placeCard(s, created);
    }
    case 'editCard':
      return editCard(api, op, ctx);
    case 'moveCard': {
      const ref = cardRef(ctx, op.cardId);
      const sid = realId(ctx, op.stackId);
      const target = ctx.confirmed().stacks.find((x) => x.id === sid);
      if (!target) throw new Error('The column no longer exists.');
      await api.moveCard(ref, { stackId: sid, order: moveIndex(op.index)(target.cards, ref.cardId) });
      // Deck renumbered the target stack and bumped every card in it: take its answer.
      const stacks = await runInSession(api.session, () => api.listStacks(boardId));
      return (s) => ({ ...s, stacks: sortStacks(stacks) });
    }
    case 'archiveCard':
    case 'deleteCard': {
      const ref = cardRef(ctx, op.cardId);
      await (op.kind === 'archiveCard' ? api.setArchived(ref, true) : api.deleteCard(ref));
      return (s) => withCard(s, ref.cardId, () => null);
    }
    case 'createStack': {
      const created = await api.createStack(boardId, op.title, nextOrder(ctx.confirmed().stacks));
      ctx.created?.(op.tempId, created.id);
      return (s) => ({ ...s, stacks: sortStacks([...s.stacks.filter((x) => x.id !== created.id), created]) });
    }
    case 'renameStack': {
      const id = realId(ctx, op.stackId);
      await api.updateStack(boardId, id, { title: op.title });
      return (s) => renameStackState(s, id, op.title);
    }
    case 'moveStack': {
      const id = realId(ctx, op.stackId);
      const stacks = ctx.confirmed().stacks;
      const before = new Map(stacks.map((x) => [x.id, x.order]));
      const changed = reorderStacks(stacks, id, op.index).filter((x) => before.get(x.id) !== x.order);
      for (const x of changed) await runInSession(api.session, () => api.updateStack(boardId, x.id, { order: x.order }));
      const orders = new Map(changed.map((x) => [x.id, x.order]));
      return (s) => ({
        ...s,
        stacks: sortStacks(s.stacks.map((x) => (orders.has(x.id) ? { ...x, order: orders.get(x.id)! } : x))),
      });
    }
    case 'deleteStack': {
      const id = realId(ctx, op.stackId);
      await api.deleteStack(boardId, id);
      return (s) => removeStackState(s, id);
    }
    case 'createLabel': {
      const label = await api.createLabel(boardId, { title: op.title, color: op.color });
      ctx.created?.(op.tempId, label.id);
      return (s) => ({
        ...s,
        board: { ...s.board, labels: [...s.board.labels.filter((l) => l.id !== label.id), label] },
      });
    }
    case 'updateLabel': {
      const id = realId(ctx, op.labelId);
      const label = await api.updateLabel(boardId, id, op.patch);
      return (s) => withLabel(s, id, label);
    }
    case 'deleteLabel': {
      const id = realId(ctx, op.labelId);
      await api.deleteLabel(boardId, id);
      return (s) => withLabel(s, id);
    }
    case 'updateBoard': {
      const board = await api.updateBoard(boardId, op.patch);
      return (s) => withBoard(s, board);
    }
    case 'archiveBoard':
    case 'deleteBoard': {
      const archive = op.kind === 'archiveBoard';
      if (archive) await api.updateBoard(boardId, { archived: true });
      else await api.deleteBoard(boardId);
      return (s) => removeBoardState(s, archive);
    }
    case 'createBoard': {
      const board = await api.createBoard({ title: op.title, color: op.color });
      ctx.created?.(op.tempId, board.id);
      return (s) => s;
    }
    case 'addComment':
    case 'editComment':
    case 'deleteComment':
      return comment(api, op, ctx);
  }
}

type EditOp = Extract<DeckOp, { kind: 'editCard' }>;

/** Text fields (full PUT), then done, then labels; the card's last answer is committed. */
async function editCard(api: DeckApi, op: EditOp, ctx: ExecContext): Promise<Commit> {
  const { labels, done, ...text } = op.fields;
  const ref = cardRef(ctx, op.cardId);
  let saved: DeckCard | undefined;
  let version: CardVersion | undefined = op.openedDescription !== undefined
    ? { ...op.base, openedDescription: op.openedDescription }
    : op.base;
  // The worker's session covers the op's first request; each later one resumes on its own, so a
  // sign-in in the middle never repeats a write that already landed.
  let first = true;
  const send = <T>(write: () => Promise<T>): Promise<T> => {
    if (!first) return runInSession(api.session, write);
    first = false;
    return write();
  };
  if (Object.keys(text).length) {
    const basedOn = version;
    const result = await send(() => api.updateCard(ref, text, basedOn));
    ctx.cardSaved?.(op, result);
    saved = stripResult(result);
    version = saved;
  }
  if (done !== undefined) {
    const basedOn = version;
    const result = await send(() => api.setDone(ref, done !== null, basedOn));
    ctx.cardSaved?.(op, result);
    saved = stripResult(result);
  }
  if (labels) {
    const { added, removed } = labelDelta(op);
    const add = added.map((id) => realId(ctx, id));
    const remove = removed.map((id) => realId(ctx, id));
    for (const id of add) await send(() => api.assignLabel(ref, id));
    for (const id of remove) await send(() => api.removeLabel(ref, id));
    // Label changes bump the card's version: read it back so later edits are not flagged.
    saved = await runInSession(api.session, () => api.getCard(ref));
  }
  const card = saved;
  return card ? (s) => placeCard(s, card) : (s) => s;
}

function stripResult(result: CardWriteResult): DeckCard {
  const { changedOnServer: _, ...card } = result;
  return card;
}

type CommentOp = Extract<DeckOp, { kind: 'addComment' | 'editComment' | 'deleteComment' }>;

async function comment(api: DeckApi, op: CommentOp, ctx: ExecContext): Promise<Commit> {
  const ref = cardRef(ctx, op.cardId);
  switch (op.kind) {
    case 'addComment': await postComment(api, ref, op.message); break;
    case 'editComment': await api.updateComment(ref, op.commentId, op.message); break;
    case 'deleteComment': await api.deleteComment(ref, op.commentId); break;
  }
  // A failed readback must never invite a duplicate POST.
  try {
    const fresh = await runInSession(api.session, () => api.getCard(ref));
    return (state) => placeCard(state, fresh);
  } catch {
    ctx.refreshLater?.();
    return (state) => state;
  }
}

// The baseline excludes older identical posts, including ones in the same second.
async function postComment(api: DeckApi, ref: CardRef, message: string) {
  const comments = await api.listComments(ref);
  const before = new Set(comments.map(c => c.id));
  try {
    await api.createComment(ref, message);
  } catch (error) {
    const category = errorCategory(error);
    if (category === 'auth') throw error;
    const warning = `This comment may already be posted. ${errorText(error)}`;
    if (category === 'offline') {
      // Only verification can resume after an ambiguous POST. Even an empty
      // read can race a late commit, so it cannot rule out a duplicate.
      const after = await runInSession(api.session, () => api.listComments(ref)).catch(() => []);
      if (after.some(c => c.isOwn === true && c.message === message && !before.has(c.id))) {
        throw new Error(`${warning} A matching comment appeared.`);
      }
    }
    throw new Error(warning);
  }
}
