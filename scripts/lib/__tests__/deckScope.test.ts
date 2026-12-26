import { createBoardsBackend } from '../../../src/data/backends/nextcloud';
import { DeckClient, writeCardFields } from '../../../src/data/deck/client';
import { LocalMeta, MemoryKeyValueStore } from '../../../src/data/local';
import { createBoard } from '../../../src/data/store/boards';
import { MemorySyncStore } from '../../../src/data/sync/store';
import { Workspace } from '../../../src/data/workspace';
import { trackDeckRun } from '../deckCleanup';
import { MemoryDeckServer } from '../../../src/data/deck/memoryServer';
import { MemoryDeckStore } from '../../../src/data/deck/memoryStore';
import type { CardRef, DeckApi } from '../../../src/data/deck/types';
import { assertTestCard, findTestBoard, testScopedDeck, TEST_BOARD_TITLE } from '../deckScope';
import { isTestName, OutsideTestScopeError } from '../testScope';

function setup() {
  const server = new MemoryDeckServer({ user: { uid: 'me', displayName: 'Me' } });
  const test = server.addBoard({ title: TEST_BOARD_TITLE, color: '000000' });
  const personal = server.addBoard({ title: 'Personal', color: 'FF0000' });
  const lookalike = server.addBoard({ title: 'My Spike Test', color: '00FF00' });
  const throwaway = server.addBoard({ title: 'Spike Test 2', color: '0000FF' });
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
  return { server, inner, deck, writes, test, personal, lookalike, throwaway, testStack, otherTestStack, legacyStack, personalStack, testCard, personalCard, ref };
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
    expect((await deck.listBoards()).length).toBe(4);
    expect((await deck.listStacks(personal))[0].cards[0].id).toBe(personalCard);
    expect((await deck.getCard(ref(personalCard))).title).toBe('private card');
  });

  it('never creates, changes or deletes the standing board or a board outside the test scope', async () => {
    const { deck, writes, test, personal, lookalike, throwaway } = setup();
    await refused(deck.createBoard({ title: TEST_BOARD_TITLE, color: '000000' }));
    await refused(deck.createBoard({ title: 'Personal 2', color: '000000' }));
    await refused(deck.updateBoard(test, { title: 'Spike Test x' }));
    await refused(deck.updateBoard(test, { archived: true }));
    await refused(deck.deleteBoard(test));
    await refused(deck.updateBoard(personal, { title: 'Spike Test x' }));
    await refused(deck.deleteBoard(personal));
    await refused(deck.deleteBoard(lookalike));
    await refused(deck.updateBoard(throwaway, { title: 'Renamed' }));
    await refused(deck.updateBoard(throwaway, { title: TEST_BOARD_TITLE }));
    await refused(deck.deleteBoard(9999));
    expect(writes()).toEqual([]);
  });

  it('writes a board update over the fresh listing, never over the caller\'s current board', async () => {
    const { deck, inner, server, personal, throwaway } = setup();
    const outside = (await inner.listBoards()).find((b) => b.id === personal)!;
    await deck.updateBoard(throwaway, { color: 'FF0000' }, outside);
    expect(server.board(throwaway)!.title).toBe('Spike Test 2');
    expect(server.board(personal)!.title).toBe('Personal');
  });

  it('creates, changes and deletes a throwaway "Spike Test…" board, and writes inside it', async () => {
    const { deck, writes, throwaway } = setup();
    const made = await deck.createBoard({ title: 'Spike Test run', color: '000000' });
    await deck.updateBoard(made.id, { title: 'Spike Test run 2', color: 'FF0000' });
    const stack = await deck.createStack(throwaway, 'Spike Test column', 0);
    const label = await deck.createLabel(throwaway, { title: 'Spike Test tag', color: '00FF00' });
    const card = await deck.createCard(throwaway, stack.id, { title: 'x', order: 0 });
    await deck.assignLabel({ boardId: throwaway, stackId: stack.id, cardId: card.id }, label.id);
    await deck.deleteBoard(made.id);
    expect(writes().length).toBe(7);
    await refused(deck.createStack(made.id, 'Spike Test column', 1));
  });

  it('deletes only a throwaway board this run made: an older one, or another guard\'s, stays', async () => {
    const { deck, inner, writes, throwaway } = setup();
    await refused(deck.deleteBoard(throwaway));
    const made = await testScopedDeck(inner).createBoard({ title: 'Spike Test run', color: '000000' });
    const before = writes().length;
    await refused(deck.deleteBoard(made.id));
    expect(writes().length).toBe(before);
  });

  it('refuses to delete a board this run made once it is renamed away from "Spike Test…"', async () => {
    const { deck, inner, writes } = setup();
    const made = await deck.createBoard({ title: 'Spike Test run', color: '000000' });
    await inner.updateBoard(made.id, { title: 'Renamed elsewhere' });
    const before = writes().length;
    await refused(deck.deleteBoard(made.id));
    expect(writes().length).toBe(before);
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
    expect(typeof api.listBoards).toBe('function');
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

describe('a board moving to the device through the guards (nc:boards)', () => {
  /** A Workspace over memory storage, connected to the boards adapter over a guarded memory Deck. */
  async function connected() {
    const { server, inner, test, throwaway } = setup();
    const deck = testScopedDeck(inner);
    const workspace = new Workspace({ records: new MemorySyncStore(), meta: new LocalMeta(new MemoryKeyValueStore()) });
    await workspace.start();
    await workspace.connect({
      id: 'nextcloud',
      label: 'Nextcloud',
      boards: createBoardsBackend(deck, { includeBoard: (board) => isTestName(board.title) }),
    });
    await workspace.sync();
    const deletes = () => server.calls.filter((c) => /^DELETE .*\/boards\/\d+$/.test(c));
    const idOf = (remote: number) =>
      [...workspace.store.getState().tables.boards].find(([, row]) => (row.sync as { remote?: { id: number } } | undefined)?.remote?.id === remote)![0];
    return { server, inner, workspace, deck, deletes, idOf, test, throwaway };
  }

  it('moves a board this run made to the server and back: it leaves the server and stays on the device', async () => {
    const { server, inner, workspace, deletes } = await connected();
    const id = workspace.store.transact((tx) => createBoard(tx, { title: 'Spike Test Relocate 1', color: '0082c9' }));
    const session = workspace.boardSession(id);
    const column = session.createColumn('Spike Test column');
    const card = session.createCard(column, 'Spike Test card');
    session.writeComment(card, { kind: 'add', message: 'Spike Test comment' });
    workspace.setLocation('board', id, 'nextcloud');
    await workspace.sync();
    const made = (await inner.listBoards()).find((b) => b.title === 'Spike Test Relocate 1');
    expect(made).toBeDefined();
    const [stack] = await inner.listStacks(made!.id);
    expect(stack.title).toBe('Spike Test column');
    expect(stack.cards.map((c) => c.title)).toEqual(['Spike Test card']);
    const ref = { boardId: made!.id, stackId: stack.id, cardId: stack.cards[0].id };
    expect((await inner.listComments(ref)).map((c) => c.message)).toEqual(['Spike Test comment']);
    // Another client's edit before the move back is merged first.
    await writeCardFields(inner, ref, { description: 'from the web' });
    workspace.setLocation('board', id, null);
    await workspace.sync();
    expect(workspace.boardSession(id).card(card)?.description).toBe('from the web');
    expect(workspace.boardSession(id).comments(card).map((c) => c.message)).toEqual(['Spike Test comment']);
    expect(deletes()).toHaveLength(1);
    expect(server.board(made!.id)?.deletedAt ?? 0).not.toBe(0);
    expect(workspace.store.getState().tables.boards.get(id)?.sync).toBeUndefined();
    await workspace.disconnect();
    workspace.dispose();
  });

  it('the relocation check refuses a target outside the test scope', async () => {
    // The standing board and a "Spike Test…" board this run did not make, each on its own (a refused
    // delete stops the step for the pass): their deletes never go out.
    for (const target of ['test', 'throwaway'] as const) {
      const fixture = await connected();
      const { inner, workspace, deck, deletes, idOf, server } = fixture;
      workspace.setLocation('board', idOf(fixture[target]), null);
      await workspace.sync();
      expect(deletes()).toEqual([]);
      expect(workspace.store.getState().tables.boards.get(idOf(fixture[target]))?.sync?.relocating).toBeDefined();
      const personal = (await inner.listBoards()).find((b) => b.title === 'Personal')!.id;
      await refused(deck.deleteBoard(personal));
      expect(deletes()).toEqual([]);
      expect([fixture.test, fixture.throwaway, personal].map((b) => server.board(b)?.deletedAt ?? 0)).toEqual([0, 0, 0]);
      await workspace.disconnect();
      workspace.dispose();
    }
  });
});
