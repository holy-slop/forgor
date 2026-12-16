import { DeckBoardController, DeckDueItemsSource, type DeckBoard } from '../../../data/deck';
import { createDemoDeckStore } from '../../../data/demo';
import { actOnCard } from '../card';

test('Scheduled opens and completes a newly added board’s card without refreshing Home', async () => {
  const deck = createDemoDeckStore();
  const boards = await deck.listBoards();
  const feed = new DeckDueItemsSource(deck);
  await feed.listDueItems();
  const board = await deck.createBoard({ title: 'New board', color: '007aff' });
  const stack = await deck.createStack(board.id, 'New stack', 0);
  const card = await deck.createCard(board.id, stack.id, { title: 'New', order: 0, duedate: '2026-12-17' });
  const item = (await feed.listDueItems()).find((i) => i.boardId === board.id)!;
  const open = jest.fn();
  const controller = (b: DeckBoard) => new DeckBoardController(deck, b);
  await actOnCard(deck, boards, controller, item, false, open);
  expect(open).toHaveBeenCalledWith('card:' + board.id + ':' + card.id);
  await actOnCard(deck, boards, controller, item, true, open);
  expect((await deck.listStacks(board.id))[0].cards[0].done).toBeTruthy();
});
