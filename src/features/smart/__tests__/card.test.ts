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
  expect(open).toHaveBeenCalledWith(board.id, card.id);
  await actOnCard(deck, boards, controller, item, true, open);
  expect((await deck.listStacks(board.id))[0].cards[0].done).toBeTruthy();
});

test('offline, a due card of a board the device has opens and completes from it (the write waits)', async () => {
  const deck = createDemoDeckStore();
  const boards = await deck.listBoards();
  const [item] = (await new DeckDueItemsSource(deck).listDueItems()).filter((i) => !i.done);
  const board = boards.find((b) => b.id === item.boardId)!;
  const controller = new DeckBoardController(deck, board);
  await controller.refresh();
  deck.server.network = { online: false };
  const open = jest.fn();
  await actOnCard(deck, boards, () => controller, item, false, open);
  expect(open).toHaveBeenCalledWith(board.id, item.cardId);
  await actOnCard(deck, boards, () => controller, item, true, open);
  expect(controller.card(item.cardId)?.done).toBeTruthy();
  expect(controller.getSnapshot().pending).toBe(1);
  deck.server.network.online = true;
  await controller.flush();
  expect((await deck.listStacks(board.id)).flatMap((s) => s.cards).find((c) => c.id === item.cardId)?.done).toBeTruthy();
});

test('offline, a due card of a board the device never loaded fails as offline (silent on screen)', async () => {
  const deck = createDemoDeckStore();
  const boards = await deck.listBoards();
  const [item] = (await new DeckDueItemsSource(deck).listDueItems()).filter((i) => !i.done);
  const board = boards.find((b) => b.id === item.boardId)!;
  deck.server.network = { online: false };
  const open = jest.fn();
  await expect(actOnCard(deck, boards, () => new DeckBoardController(deck, board), item, false, open))
    .rejects.toEqual(new TypeError('Network request failed'));
  expect(open).not.toHaveBeenCalled();
});
