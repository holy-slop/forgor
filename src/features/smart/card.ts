import type { DeckApi, DeckBoard, DeckBoardController } from '../../data/deck';
import type { DueItem } from '../../data/dueItems';

export class DueCardUnavailable extends Error {}

export async function actOnCard(
  deck: DeckApi,
  boards: DeckBoard[],
  controllerFor: (board: DeckBoard) => DeckBoardController,
  item: DueItem,
  done: boolean,
  /** Opens the card details sheet. */
  open: (boardId: number, cardId: number) => void,
) {
  // The due feed can be newer than Home's catalog.
  const matches = (b: DeckBoard) => b.id === item.boardId;
  const board = boards.find(matches) ?? (await deck.listBoards()).find(matches);
  if (!board) throw new DueCardUnavailable();
  const controller = controllerFor(board);
  await controller.flush();
  // refresh() also resolves when superseded. Only trust an uninterrupted pair
  // of publications from this call (loading, then loaded). A competing refresh
  // publishes its own loading state even if the board is already loading.
  let publications = 0;
  let started = false;
  const unsubscribe = controller.subscribe(() => {
    if (++publications === 1) started = controller.getSnapshot().loading;
  });
  try {
    // Removed controllers skip refresh entirely. Check the catalog in that case too.
    if (controller.getSnapshot().removed) throw new Error('Board refresh unavailable');
    await controller.refresh();
  } catch (error) {
    // A deleted board can reject the stacks request. Only a fresh catalog confirms removal.
    if (!(await deck.listBoards()).some(matches)) throw new DueCardUnavailable();
    throw error;
  } finally {
    unsubscribe();
  }
  const snapshot = controller.getSnapshot();
  if (!started || publications !== 2 || snapshot.loading || !snapshot.loadedOnce ||
      snapshot.pending || snapshot.removed) {
    throw new Error('Board refresh incomplete');
  }
  // A completed refresh sets an error when the active catalog omits this board.
  if (snapshot.error || !controller.card(item.cardId)) throw new DueCardUnavailable();
  if (done) {
    controller.setDone(item.cardId, true);
    await controller.flush();
  } else {
    open(board.id, item.cardId);
  }
}
