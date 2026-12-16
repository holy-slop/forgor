import type { DeckApi, DeckBoard, DeckBoardController } from '../../data/deck';
import type { DueItem } from '../../data/dueItems';

export class DueCardUnavailable extends Error {}

export async function actOnCard(
  deck: DeckApi,
  boards: DeckBoard[],
  controllerFor: (board: DeckBoard) => DeckBoardController,
  item: DueItem,
  done: boolean,
  open: (destination: string) => void,
) {
  // The due feed can be newer than Home's catalog.
  const matches = (b: DeckBoard) => b.id === item.boardId;
  const board = boards.find(matches) ?? (await deck.listBoards()).find(matches);
  if (!board) throw new DueCardUnavailable();
  const controller = controllerFor(board);
  await controller.flush();
  try {
    await controller.refresh();
  } catch (error) {
    // A deleted board can reject the stacks request. Only a fresh catalog confirms removal.
    if (!(await deck.listBoards()).some(matches)) throw new DueCardUnavailable();
    throw error;
  }
  const snapshot = controller.getSnapshot();
  if (snapshot.removed) throw new DueCardUnavailable();
  if (snapshot.loading || !snapshot.loadedOnce) throw new Error('Board refresh incomplete');
  if (snapshot.error && (await deck.listBoards()).some(matches)) throw new Error('Board refresh failed');
  if (snapshot.error || !controller.card(item.cardId)) throw new DueCardUnavailable();
  if (done) {
    controller.setDone(item.cardId, true);
    await controller.flush();
  } else {
    open(`card:${board.id}:${item.cardId}`);
  }
}
