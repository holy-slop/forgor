import type { DeckApi, DeckBoard, DeckBoardController } from '../../data/deck';
import type { DueItem } from '../../data/dueItems';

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
  if (!board) throw new Error('Board unavailable');
  const controller = controllerFor(board);
  await controller.flush();
  await controller.refresh();
  if (!controller.card(item.cardId)) throw new Error('Card unavailable');
  if (done) {
    controller.setDone(item.cardId, true);
    await controller.flush();
  } else {
    open(`card:${board.id}:${item.cardId}`);
  }
}
