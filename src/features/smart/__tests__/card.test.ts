import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import { selectDueCards } from '../../../data/store/selectors';
import { actOnCard, DueCardUnavailable } from '../card';

const seed = {
  boards: [{ title: 'Board', columns: [{ title: 'To do', cards: [{ title: 'Due card', due: '2026-12-17' }] }] }],
};

test('Scheduled opens and completes a due card of a board created on the device', async () => {
  const { workspace } = await makeWorkspace();
  const boardId = workspace.createBoard({ title: 'New board', color: '#007AFF' });
  const session = workspace.boardSession(boardId);
  const cardId = session.createCard(session.createColumn('New column'), 'New', { due: '2026-12-17' });
  const item = selectDueCards(workspace.store.getState()).find((i) => i.boardId === boardId)!;
  const open = jest.fn();
  actOnCard(workspace, item, false, open);
  expect(open).toHaveBeenCalledWith(boardId, cardId);
  actOnCard(workspace, item, true, open);
  expect(session.card(cardId)?.done).toBeTruthy();
  expect(open).toHaveBeenCalledTimes(1);
});

test('a due card that has left its board throws DueCardUnavailable and opens nothing', async () => {
  const { workspace, ids } = await makeWorkspace(seed);
  const [item] = selectDueCards(workspace.store.getState());
  workspace.boardSession(ids.Board).deleteCard(ids['Due card']);
  const open = jest.fn();
  expect(() => actOnCard(workspace, item, false, open)).toThrow(DueCardUnavailable);
  expect(() => actOnCard(workspace, item, true, open)).toThrow(DueCardUnavailable);
  expect(open).not.toHaveBeenCalled();
});

test('a due card of a deleted board throws DueCardUnavailable and makes no session for the board', async () => {
  const { workspace, ids } = await makeWorkspace(seed);
  const [item] = selectDueCards(workspace.store.getState());
  await workspace.deleteBoard(ids.Board);
  const made = jest.spyOn(workspace, 'boardSession');
  expect(() => actOnCard(workspace, item, false, jest.fn())).toThrow(DueCardUnavailable);
  expect(() => actOnCard(workspace, item, true, jest.fn())).toThrow(DueCardUnavailable);
  expect(made).not.toHaveBeenCalled();
});
