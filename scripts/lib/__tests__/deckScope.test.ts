import { DeckClient, writeCardFields } from '../../../src/data/deck/client';
import { trackDeckRun } from '../deckCleanup';
import { MemoryDeckServer } from '../../../src/data/deck/memoryServer';
import { MemoryDeckStore } from '../../../src/data/deck/memoryStore';
import type { CardRef, DeckApi } from '../../../src/data/deck/types';
import { assertTestCard, findTestBoard, testScopedDeck, TEST_BOARD_TITLE } from '../deckScope';
import { OutsideTestScopeError } from '../testScope';

function setup() {
  const server = new MemoryDeckServer({ user: { uid: 'me', displayName: 'Me' } });
  const test = server.addBoard({ title: TEST_BOARD_TITLE, color: '000000' });
  const personal = server.addBoard({ title: 'Personal', color: 'FF0000' });
  const lookalike = server.addBoard({ title: 'Spike Test 2', color: '00FF00' });
  const testStack = server.addStack(test, { title: 'Spike Test run', order: 0 });
  const otherTestStack = server.addStack(test, { title: 'Spike Test other', order: 1 });
  const legacyStack = server.addStack(test, { title: 'Ideas', order: 2 });
  const personalStack = server.addStack(personal, { title: 'Spike Test lookalike', order: 0 });
  const testCard = server.addCard(testStack, { title: 'test card' });
  const personalCard = server.addCard(personalStack, { title: 'private card' });
  const inner = new MemoryDeckStore(server);
  const deck = testScopedDeck(inner);
  const writes = () => server.calls.filter((c) => !c.startsWith('GET'));
  const ref = (cardId: number): CardRef => ({ boardId: server.card(cardId)!.boardId, stackId: server.card(cardId)!.stackId, cardId });
  return { server, inner, deck, writes, test, personal, lookalike, testStack, otherTestStack, legacyStack, personalStack, testCard, personalCard, ref };
}

async function refused(p: Promise<unknown>) {
  await expect(p).rejects.toBeInstanceOf(OutsideTestScopeError);
}

describe('findTestBoard', () => {
  it('finds the one board titled exactly "Spike Test"', async () => {
    const { inner, test } = setup();
    expect(findTestBoard(await inner.listBoards())?.id).toBe(test);
    expect(findTestBoard([])).toBeUndefined();
  });

  it('refuses when several boards have that title', async () => {
    const { inner, server } = setup();
    server.addBoard({ title: TEST_BOARD_TITLE, color: '000000' });
    const boards = await inner.listBoards();
    expect(() => findTestBoard(boards)).toThrow(OutsideTestScopeError);
  });
});

describe('testScopedDeck', () => {
  it('passes reads through', async () => {
    const { deck, personal, personalCard, ref } = setup();
    expect((await deck.listBoards()).length).toBe(3);
    expect((await deck.listStacks(personal))[0].cards[0].id).toBe(personalCard);
    expect((await deck.getCard(ref(personalCard))).title).toBe('private card');
  });

  it('never creates, changes or deletes a board', async () => {
    const { deck, writes, test } = setup();
    await refused(deck.createBoard({ title: 'Spike Test', color: '000000' }));
    await refused(deck.updateBoard(test, { title: 'Spike Test' }));
    await refused(deck.deleteBoard(test));
    expect(writes()).toEqual([]);
  });

  it('writes cards, comments and labels only in the "Spike Test" board', async () => {
    const { deck, writes, testCard, personalCard, ref, server, personal, test } = setup();
    const personalLabel = server.board(personal)!.labels[0].id;
    const testLabel = server.board(test)!.labels[0].id;
    const p = ref(personalCard);
    await refused(writeCardFields(deck, p, { title: 'x' }));
    await refused(deck.setDone(p, true));
    await refused(deck.setArchived(p, true));
    await refused(deck.deleteCard(p));
    await refused(deck.createComment(p, 'x'));
    await refused(deck.assignLabel(p, personalLabel));
    await refused(deck.createLabel(personal, { title: 'x', color: '000000' }));
    await refused(deck.assignLabel(ref(testCard), personalLabel));
    await refused(deck.deleteLabel(personal, personalLabel));
    expect(writes()).toEqual([]);
    await writeCardFields(deck, ref(testCard), { title: 'ok' });
    await deck.assignLabel(ref(testCard), testLabel);
    await deck.createComment(ref(testCard), 'ok');
    expect(writes().length).toBe(3);
  });

  it('checks where a card really is, not the board and stack the caller names', async () => {
    const { deck, inner, writes, test, testStack, personalCard } = setup();
    const lying: CardRef = { boardId: test, stackId: testStack, cardId: personalCard };
    const read = { ...(await inner.readCard(lying)), ref: lying };
    await refused(deck.updateCard(read, { ...read.card, title: 'x' }));
    await refused(deck.createComment(lying, 'x'));
    await refused(assertTestCard(deck, lying));
    expect(writes()).toEqual([]);
  });

  it('moves cards only between stacks of the test board', async () => {
    const { deck, writes, testCard, otherTestStack, personalStack, ref } = setup();
    await refused(deck.moveCard(ref(testCard), { stackId: personalStack, order: 0 }));
    expect(writes()).toEqual([]);
    await deck.moveCard(ref(testCard), { stackId: otherTestStack, order: 0 });
    expect(writes().length).toBe(1);
  });

  it('creates and changes only columns named "Spike Test…" in the test board', async () => {
    const { deck, writes, test, personal, legacyStack, testStack, lookalike } = setup();
    await refused(deck.createStack(test, 'Ideas', 3));
    await refused(deck.createStack(personal, 'Spike Test x', 3));
    await refused(deck.createStack(lookalike, 'Spike Test x', 3));
    await refused(deck.updateStack(test, legacyStack, { order: 9 }));
    await refused(deck.deleteStack(test, legacyStack));
    await refused(deck.updateStack(test, testStack, { title: 'Renamed' }));
    await refused(deck.createCard(test, legacyStack, { title: 'x', order: 0 }));
    expect(writes()).toEqual([]);
    const stack = await deck.createStack(test, 'Spike Test new', 3);
    await deck.updateStack(test, stack.id, { title: 'Spike Test renamed' });
    await deck.createCard(test, stack.id, { title: 'x', order: 0 });
    await deck.deleteStack(test, stack.id);
    expect(writes().length).toBe(4);
  });

  it('error messages do not repeat names', async () => {
    const { deck, personal } = setup();
    const err = await deck.createStack(personal, 'Spike Test x', 0).catch((e: Error) => e);
    expect(String(err)).not.toMatch(/Personal/);
  });

  it('is a DeckApi', () => {
    const api: DeckApi = setup().deck;
    expect(typeof api.listUpcomingCards).toBe('function');
  });
});

it.each([{ id: 7 }, { id: 8, stackId: 2 }])('rejects invalid raw validation card %j', async raw => {
  const writes: string[] = [];
  const deck = testScopedDeck(new DeckClient(async ({ path, method }) => {
    if (method !== 'GET') writes.push(method);
    if (path === '/boards?details=true') return [{ id: 1, labels: [], title: TEST_BOARD_TITLE }];
    if (path.endsWith('/stacks')) return [{ id: 2, title: TEST_BOARD_TITLE }];
    return raw;
  }));
  await refused(deck.deleteCard({ boardId: 1, stackId: 2, cardId: 7 }));
  expect(writes).toEqual([]);
});

it.each([1,2,3,4,5,6,7,8,9])('tears down after create %i', async stop => {
  const { deck, test, server } = setup();
  const run = trackDeckRun(deck, test);
  const api = run.deck;
  let index = 0;
  function created<T>(value: T): T {
    if (++index === stop) throw new Error('injected');
    return value;
  }
  await expect((async () => {
    const stack = created(await api.createStack(test, 'Spike Test A', 1));
    created(await api.createStack(test, 'Spike Test B', 2));
    const add = () => api.createCard(test, stack.id, { title: 'c', order: 0 });
    const first = created(await add());
    created(await add());
    created(await add());
    created(await api.createLabel(test, { title: 'L', color: 'FFFFFF' }));
    created(await add());
    const ref = { boardId: test, stackId: stack.id, cardId: first.id };
    created(await api.createComment(ref, 'one'));
    created(await api.createComment(ref, 'two'));
  })()).rejects.toThrow('injected');
  const errors = await run.cleanup();
  expect(errors).toEqual([]);
  const deletes = server.calls.filter(c => c.startsWith('DELETE'));
  expect(deletes).toHaveLength(stop);
  for (const call of deletes.slice(0, Math.max(0, stop - 7))) expect(call).toContain('/comments/');
});

it('reports failed child cleanup even when parent deletion succeeds', async () => {
  const { deck, test } = setup();
  const run = trackDeckRun(deck, test);
  const stack = await run.deck.createStack(test, 'Spike Test A', 1);
  const card = await run.deck.createCard(test, stack.id, { title: 'c', order: 0 });
  await run.deck.createComment({ boardId: test, stackId: stack.id, cardId: card.id }, 'one');
  jest.spyOn(deck, 'deleteComment').mockRejectedValueOnce(new Error('failed'));
  expect(await run.cleanup()).toMatchObject([{ kind: 'comment' }]);
  expect((await deck.listStacks(test)).some(s => s.id === stack.id)).toBe(false);
});
