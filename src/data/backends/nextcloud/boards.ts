import type { DeckApi, DeckBoard, DeckCard, DeckComment, DeckLabel, DeckStack } from '../../deck/types';
import { AuthError, HttpError } from '../../errors';
import { failure, ok } from '../outcome';
import type {
  BoardContents, BoardsBackend, CardRead, CardRef, RemoteBoard, RemoteCard, RemoteColumn, RemoteComment, RemoteLabel, WriteResult,
} from '../types';

/** Deck answers a missing id with 403 or 404, and so it does a forbidden one. */
const isMissing = (error: unknown) =>
  error instanceof HttpError && !(error instanceof AuthError) && (error.status === 403 || error.status === 404);

function remoteBoard(board: DeckBoard): RemoteBoard {
  return {
    ref: { id: board.id },
    fields: { title: board.title, color: board.color },
    archived: board.archived,
    canEdit: board.canEdit !== false,
    canManage: board.canManage,
    token: board.lastModified === undefined ? undefined : String(board.lastModified),
    origin: board,
  };
}

function remoteColumn(boardId: number, stack: DeckStack): RemoteColumn {
  const { id, title, order, isDoneColumn, lastModified } = stack;
  return { id, boardId, title, order, isDoneColumn, lastModified, origin: stack };
}

const remoteLabel = (boardId: number, { id, title, color }: DeckLabel): RemoteLabel => ({ id, boardId, title, color });

function remoteCard(ref: CardRef, card: DeckCard, origin: unknown = card): RemoteCard {
  const { title, description, duedate, done, order, archived, commentsCount, lastModified } = card;
  return {
    ref,
    card: { title, description, duedate, done, order, archived, commentsCount, labelIds: card.labels.map((l) => l.id) },
    lastModified,
    origin,
  };
}

/** `mine`: what the answer to the user's own write is, also when the user could not be looked up. */
const remoteComment = (cardId: number, c: DeckComment, mine = c.isOwn ?? false): RemoteComment =>
  ({ id: c.id, cardId, message: c.message, author: c.authorDisplayName, createdAt: c.created, mine });

/**
 * A write. After a 403 or 404, `gone` looks whether the item is still there: `gone` when it isn't,
 * `refused` when it is.
 */
async function write<T>(action: () => Promise<T>, gone?: () => Promise<boolean>): Promise<WriteResult<T>> {
  try {
    return ok(await action());
  } catch (error) {
    if (!gone || !isMissing(error)) return failure(error);
    try {
      if (await gone()) return failure(error, 'gone');
    } catch (checkError) {
      return failure(checkError);
    }
    return failure(error, 'refused');
  }
}

/** A removal: already gone is the same end state. */
async function removal(action: () => Promise<unknown>, gone: () => Promise<boolean>): Promise<WriteResult<void>> {
  const result = await write(async () => { await action(); }, gone);
  return !result.ok && result.outcome === 'gone' ? ok(undefined) : result;
}

/**
 * The boards part of a Deck backend (Nextcloud, and the demo server through the memory server),
 * over `DeckApi`. It tells a missing item from a forbidden one by reading its container again
 * (docs/nextcloud-api.md). Merging and storing are the engine's. `includeBoard` limits which
 * boards are listed (the live check keeps "Spike Test…" boards only).
 */
export function createBoardsBackend(
  api: DeckApi,
  options: { includeBoard?: (board: DeckBoard) => boolean } = {},
): BoardsBackend {
  const { includeBoard } = options;
  /** The board, also archived; `gone` when deleted or unshared. */
  async function findBoard(boardId: number): Promise<DeckBoard | 'gone'> {
    try {
      return await api.getBoard(boardId);
    } catch (error) {
      if (isMissing(error)) return 'gone';
      throw error;
    }
  }

  async function findStacks(boardId: number): Promise<DeckStack[] | 'gone'> {
    try {
      return await api.listStacks(boardId);
    } catch (error) {
      if (!isMissing(error)) throw error;
      const board = await findBoard(boardId);
      if (board === 'gone' || board.archived) return 'gone';
      throw error;
    }
  }

  /** The card, also archived, at the stack it is listed in when its route is stale. */
  async function findCard(ref: CardRef): Promise<CardRead | 'gone'> {
    try {
      return await api.readCard(ref);
    } catch (error) {
      if (!isMissing(error)) throw error;
      const stacks = await findStacks(ref.boardId);
      const stack = stacks === 'gone' ? undefined : stacks.find((s) => s.cards.some((c) => c.id === ref.cardId));
      return stack ? api.readCard({ ...ref, stackId: stack.id }) : 'gone';
    }
  }

  const boardGone = async (boardId: number) => (await findBoard(boardId)) === 'gone';
  /** A removed or archived board: nothing left to archive or delete. */
  const boardClosed = async (boardId: number) => {
    const board = await findBoard(boardId);
    return board === 'gone' || board.archived;
  };
  const columnGone = async (boardId: number, columnId: number) => {
    const stacks = await findStacks(boardId);
    return stacks === 'gone' || !stacks.some((s) => s.id === columnId);
  };
  const labelGone = async (boardId: number, labelId: number) => {
    const board = await findBoard(boardId);
    return board === 'gone' || !board.labels.some((l) => l.id === labelId);
  };
  const cardGone = async (ref: CardRef) => (await findCard(ref)) === 'gone';
  const commentGone = async (ref: CardRef, commentId: number) => {
    try {
      return !(await api.listComments(ref)).some((c) => c.id === commentId);
    } catch (error) {
      if (isMissing(error) && (await cardGone(ref))) return true;
      throw error;
    }
  };

  /** One tag call. False: the board no longer has the tag, so there was nothing to do (#36). */
  async function tagCall(boardId: number, labelId: number, call: () => Promise<void>): Promise<boolean> {
    try {
      await call();
      return true;
    } catch (error) {
      if (!(error instanceof HttpError) || error instanceof AuthError) throw error;
      const board = await findBoard(boardId);
      if (board === 'gone' || board.labels.some((l) => l.id === labelId)) throw error;
      return false;
    }
  }

  return {
    supports: { comments: true, labels: true, doneColumns: true },

    async listContainers() {
      return (await api.listBoards()).filter((b) => !includeBoard || includeBoard(b)).map(remoteBoard);
    },

    async readContents({ id }): Promise<BoardContents | 'gone'> {
      const board = await findBoard(id);
      if (board === 'gone' || board.archived) return 'gone';
      const stacks = await findStacks(id);
      if (stacks === 'gone') return 'gone';
      return {
        columns: stacks.map((s) => remoteColumn(id, s)),
        cards: stacks.flatMap((s) => s.cards.map((c) => remoteCard({ boardId: id, stackId: s.id, cardId: c.id }, c))),
        labels: board.labels.map((l) => remoteLabel(id, l)),
      };
    },

    async readCard(ref) {
      const read = await findCard(ref);
      if (read === 'gone') return 'gone';
      if (read.card.archived) return 'archived';
      return { card: remoteCard(read.ref, read.card, read.put), read };
    },

    createBoard: (input) => write(async () => remoteBoard(await api.createBoard(input))),

    updateBoard: ({ id }, patch, current) =>
      write(async () => remoteBoard(await api.updateBoard(id, patch, current?.origin as DeckBoard | undefined)), () => boardGone(id)),

    archiveBoard: ({ id }, current) =>
      removal(() => api.updateBoard(id, { archived: true }, current?.origin as DeckBoard | undefined), () => boardClosed(id)),

    readLosses: ({ id }) => api.listLosses(id),

    removeBoard: ({ id }) => removal(() => api.deleteBoard(id), () => boardClosed(id)),

    createColumn: ({ id }, input) =>
      write(async () => remoteColumn(id, await api.createStack(id, input.title, input.order)), () => boardGone(id)),

    updateColumn: ({ id }, columnId, patch) =>
      write(async () => remoteColumn(id, await api.updateStack(id, columnId, patch)), () => columnGone(id, columnId)),

    removeColumn: ({ id }, columnId) => removal(() => api.deleteStack(id, columnId), () => columnGone(id, columnId)),

    createLabel: ({ id }, input) => write(async () => remoteLabel(id, await api.createLabel(id, input)), () => boardGone(id)),

    updateLabel: ({ id }, labelId, patch, current) =>
      write(async () => remoteLabel(id, await api.updateLabel(id, labelId, patch, current)), () => labelGone(id, labelId)),

    removeLabel: ({ id }, labelId) => removal(() => api.deleteLabel(id, labelId), () => labelGone(id, labelId)),

    createCard: ({ id }, columnId, { due, ...input }) =>
      write(async () => {
        const card = await api.createCard(id, columnId, { ...input, duedate: due });
        return remoteCard({ boardId: id, stackId: columnId, cardId: card.id }, card);
      }, () => columnGone(id, columnId)),

    updateCard: (read, fields) =>
      write(async () => remoteCard(read.ref, await api.updateCard(read, fields)), () => cardGone(read.ref)),

    setLabels: (ref, add, remove) =>
      write(async () => {
        const dropped: number[] = [];
        for (const labelId of add) {
          if (!(await tagCall(ref.boardId, labelId, () => api.assignLabel(ref, labelId)))) dropped.push(labelId);
        }
        for (const labelId of remove) await tagCall(ref.boardId, labelId, () => api.removeLabel(ref, labelId));
        return { dropped };
      }, () => cardGone(ref)),

    moveCard: (ref, { columnId, index }) =>
      write(() => api.moveCard(ref, { stackId: columnId, order: index }),
        async () => (await cardGone(ref)) || columnGone(ref.boardId, columnId)),

    setArchived: (ref, archived) => write(async () => { await api.setArchived(ref, archived); }, () => cardGone(ref)),

    removeCard: (ref) => removal(() => api.deleteCard(ref), () => cardGone(ref)),

    async listComments(ref) {
      return (await api.listComments(ref)).map((c) => remoteComment(ref.cardId, c));
    },

    createComment: (ref, message) =>
      write(async () => remoteComment(ref.cardId, await api.createComment(ref, message), true), () => cardGone(ref)),

    updateComment: (ref, commentId, message) =>
      write(async () => remoteComment(ref.cardId, await api.updateComment(ref, commentId, message), true),
        () => commentGone(ref, commentId)),

    removeComment: (ref, commentId) => removal(() => api.deleteComment(ref, commentId), () => commentGone(ref, commentId)),
  };
}
