/**
 * The agents' safety guard for Deck writes from the Node scripts. The user approved writes to one
 * Deck board only: the existing board titled exactly "Spike Test" (looked up by title on every
 * write; never created, renamed or deleted by a script). Inside it, columns a script creates or
 * changes must be named "Spike Test…" (see testScope.ts).
 *
 * Cards are checked where they really are: the card is read and its stack must be a stack of the
 * test board (Deck's card routes act on the card id, whatever board and stack the URL names).
 * Every check throws before a write request is sent; messages never repeat names or URLs.
 */
import type { CardRef, DeckApi, DeckBoard } from '../../src/data/deck/types';
import { assertTestName, OutsideTestScopeError } from './testScope';

/** The only Deck board scripts may write to. */
export const TEST_BOARD_TITLE = 'Spike Test';

/** The one active board titled exactly "Spike Test"; throws if there are several. */
export function findTestBoard(boards: DeckBoard[]): DeckBoard | undefined {
  const matches = boards.filter((b) => b.title === TEST_BOARD_TITLE);
  if (matches.length > 1) throw new OutsideTestScopeError('more than one board has the test title');
  return matches[0];
}

type Reads = Pick<DeckApi, 'listBoards' | 'listStacks' | 'getCard'>;

async function assertTestBoard(api: Reads, boardId: number): Promise<DeckBoard> {
  const board = findTestBoard(await api.listBoards());
  if (!board || board.id !== boardId) throw new OutsideTestScopeError('the board is not the test board');
  return board;
}

async function testStackIds(api: Reads, boardId: number): Promise<Map<number, string>> {
  await assertTestBoard(api, boardId);
  return new Map((await api.listStacks(boardId)).map((s) => [s.id, s.title]));
}

/** Throws unless the stack is in the test board (and, with `named`, is a "Spike Test…" column). */
async function assertTestStack(api: Reads, boardId: number, stackId: number, named: boolean): Promise<void> {
  const title = (await testStackIds(api, boardId)).get(stackId);
  if (title === undefined) throw new OutsideTestScopeError('the column is not in the test board');
  if (named) assertTestName(title);
}

/** Throws unless the card (read fresh) and the stacks named in `ref` and `alsoStack` are in the test board. */
export async function assertTestCard(api: Reads, ref: CardRef, alsoStack?: number): Promise<void> {
  const stacks = await testStackIds(api, ref.boardId);
  if (!stacks.has(ref.stackId)) throw new OutsideTestScopeError('the card reference is not in the test board');
  if (alsoStack !== undefined && !stacks.has(alsoStack)) throw new OutsideTestScopeError('the target column is not in the test board');
  let actual: number;
  try {
    const card = await api.getCard(ref);
    if (card.id !== ref.cardId || !Number.isSafeInteger(card.stackId)) throw new Error();
    actual = card.stackId;
  } catch {
    throw new OutsideTestScopeError('the card could not be read');
  }
  if (!stacks.has(actual)) throw new OutsideTestScopeError('the card is not in the test board');
}

async function assertTestLabel(api: Reads, boardId: number, labelId: number): Promise<void> {
  const board = await assertTestBoard(api, boardId);
  if (!board.labels.some((l) => l.id === labelId)) throw new OutsideTestScopeError('the label is not in the test board');
}

const refuseBoardWrite = async (): Promise<never> => {
  throw new OutsideTestScopeError('scripts never create, change or delete boards');
};

/** Wraps a DeckApi: reads pass through, every write is checked first (see above). */
export function testScopedDeck(api: DeckApi): DeckApi {
  return {
    listBoards: () => api.listBoards(),
    listStacks: (boardId) => api.listStacks(boardId),
    getBoard: (boardId) => api.getBoard(boardId),
    getCard: (ref) => api.getCard(ref),
    readCard: (ref) => api.readCard(ref),
    listComments: (ref) => api.listComments(ref),
    listUpcomingCards: () => api.listUpcomingCards(),

    createBoard: refuseBoardWrite,
    updateBoard: refuseBoardWrite,
    deleteBoard: refuseBoardWrite,

    async createLabel(boardId, input) {
      await assertTestBoard(api, boardId);
      return api.createLabel(boardId, input);
    },
    async updateLabel(boardId, labelId, patch, current) {
      await assertTestLabel(api, boardId, labelId);
      return api.updateLabel(boardId, labelId, patch, current);
    },
    async deleteLabel(boardId, labelId) {
      await assertTestLabel(api, boardId, labelId);
      return api.deleteLabel(boardId, labelId);
    },
    async assignLabel(ref, labelId) {
      await assertTestCard(api, ref);
      await assertTestLabel(api, ref.boardId, labelId);
      return api.assignLabel(ref, labelId);
    },
    async removeLabel(ref, labelId) {
      await assertTestCard(api, ref);
      return api.removeLabel(ref, labelId);
    },

    async createStack(boardId, title, order) {
      assertTestName(title);
      await assertTestBoard(api, boardId);
      return api.createStack(boardId, title, order);
    },
    async updateStack(boardId, stackId, patch) {
      if (patch.title !== undefined) assertTestName(patch.title);
      await assertTestStack(api, boardId, stackId, true);
      return api.updateStack(boardId, stackId, patch);
    },
    async deleteStack(boardId, stackId) {
      await assertTestStack(api, boardId, stackId, true);
      return api.deleteStack(boardId, stackId);
    },

    async createCard(boardId, stackId, input) {
      await assertTestStack(api, boardId, stackId, true);
      return api.createCard(boardId, stackId, input);
    },
    async updateCard(read, fields) {
      await assertTestCard(api, read.ref);
      return api.updateCard(read, fields);
    },
    async setDone(ref, done) {
      await assertTestCard(api, ref);
      return api.setDone(ref, done);
    },
    async setArchived(ref, archived) {
      await assertTestCard(api, ref);
      return api.setArchived(ref, archived);
    },
    async deleteCard(ref) {
      await assertTestCard(api, ref);
      return api.deleteCard(ref);
    },
    async moveCard(ref, target) {
      await assertTestCard(api, ref, target.stackId);
      return api.moveCard(ref, target);
    },

    async createComment(ref, message) {
      await assertTestCard(api, ref);
      return api.createComment(ref, message);
    },
    async updateComment(ref, commentId, message) {
      await assertTestCard(api, ref);
      return api.updateComment(ref, commentId, message);
    },
    async deleteComment(ref, commentId) {
      await assertTestCard(api, ref);
      return api.deleteComment(ref, commentId);
    },
  };
}
