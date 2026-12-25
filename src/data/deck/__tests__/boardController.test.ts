import { HttpError, OfflineError } from '../../errors';
import { DeckBoardController } from '../boardController';
import { gatedDeckServer } from './helpers/gates';
import { MemoryDeckStore } from '../memoryStore';
import type { DeckStack } from '../types';

const NOW = new Date('2026-12-15T12:00:00Z');

async function setup(now = NOW, serverNow = now) {
  const server = gatedDeckServer({ user: { uid: 'alice', displayName: 'Alice' }, now: () => serverNow });
  const boardId = server.addBoard({ title: 'Board', color: '0082C9' });
  const todo = server.addStack(boardId, { title: 'To do', order: 0 });
  const doing = server.addStack(boardId, { title: 'Doing', order: 1 });
  const a = server.addCard(todo, { title: 'a', order: 0, description: 'A desc' });
  const b = server.addCard(todo, { title: 'b', order: 1 });
  const c = server.addCard(todo, { title: 'c', order: 2 });
  const u = server.addCard(doing, { title: 'u', order: 0 });
  const deck = new MemoryDeckStore(server);
  const [board] = await deck.listBoards();
  const log: string[] = [];
  const ctl = new DeckBoardController(deck, board, { log: (m) => log.push(m), now: () => now });
  await ctl.refresh();
  const labels = server.board(boardId)!.labels;
  return { server, deck, ctl, boardId, todo, doing, a, b, c, u, labels, log };
}

/** "stack: card card | stack: card" from stacks (titles), to compare views and server. */
const shape = (stacks: DeckStack[]) =>
  stacks.map((s) => `${s.title}: ${s.cards.map((c) => c.title).join(' ')}`).join(' | ');
/** Including order values: the optimistic view must predict the server exactly. */
const orders = (stacks: DeckStack[]) =>
  stacks.map((s) => s.cards.map((c) => `${c.id}@${s.id}:${c.order}`).join(',')).join(' | ');

describe('loading', () => {
  it('loads stacks and cards in order and the board labels', async () => {
    const { ctl, labels } = await setup();
    const snap = ctl.getSnapshot();
    expect(snap.loadedOnce).toBe(true);
    expect(snap.loading).toBe(false);
    expect(shape(snap.stacks)).toBe('To do: a b c | Doing: u');
    expect(snap.board.labels.map((l) => l.id)).toEqual(labels.map((l) => l.id));
  });

  it('notifies subscribers and keeps unchanged cards identical across edits', async () => {
    const { ctl, a, b } = await setup();
    const seen: number[] = [];
    const unsubscribe = ctl.subscribe(() => seen.push(ctl.getSnapshot().pending));
    const before = ctl.card(b);
    ctl.updateCard(a, { title: 'a2' });
    expect(ctl.card(b)).toBe(before);
    await ctl.flush();
    unsubscribe();
    expect(seen.length).toBeGreaterThan(0);
    expect(ctl.getSnapshot().pending).toBe(0);
  });

  it('reports a failed refresh as an error and keeps the data', async () => {
    const { ctl, server } = await setup();
    server.gate.fail({ path: /\/stacks$/ }, 500);
    await expect(ctl.refresh()).rejects.toMatchObject({ status: 500 });
    expect(ctl.getSnapshot().error).toMatch(/500/);
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: a b c | Doing: u');
  });

  // Offline is silent: the board shows no error banner.
  it('an offline read of a loaded board (a sync pass, pull to refresh) stays quiet and keeps the data', async () => {
    const { ctl, server } = await setup();
    server.network = { online: false };
    await expect(ctl.refresh()).rejects.toEqual(new TypeError('Network request failed'));
    expect(ctl.getSnapshot()).toMatchObject({ error: undefined, loading: false, loadedOnce: true });
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: a b c | Doing: u');
  });

  it('the read before sending a waiting op stays quiet offline; the op waits', async () => {
    const { ctl, server, a } = await setup();
    server.network = { online: false };
    ctl.updateCard(a, { title: 'offline 1' });
    await ctl.flush();
    ctl.updateCard(a, { title: 'offline 2' }); // the board is stale now: read first
    await ctl.flush();
    expect(ctl.getSnapshot()).toMatchObject({ error: undefined, pending: 1, refused: [] });
    server.network.online = true;
    await ctl.flush();
    expect(server.card(a)?.title).toBe('offline 2');
  });

  it('a board never loaded stays quiet offline (no error: it loads once back online); another failure says it', async () => {
    const { deck, server } = await setup();
    const [board] = await deck.listBoards();
    server.network = { online: false };
    const ctl = new DeckBoardController(deck, board);
    await expect(ctl.refresh()).rejects.toBeDefined();
    expect(ctl.getSnapshot()).toMatchObject({ loading: false, loadedOnce: false });
    expect(ctl.getSnapshot().error).toBeUndefined();
    server.network.online = true;
    server.gate.fail({ path: /\/stacks$/ }, 500);
    await expect(ctl.refresh()).rejects.toBeDefined();
    expect(ctl.getSnapshot()).toMatchObject({ error: 'The server refused the request (HTTP 500).', loadedOnce: false });
    await ctl.refresh();
    expect(ctl.getSnapshot()).toMatchObject({ error: undefined, loadedOnce: true });
  });

  it('a failed read that is not offline keeps its banner', async () => {
    const { ctl, server, a } = await setup();
    server.network = { online: false };
    ctl.updateCard(a, { title: 'offline 1' });
    await ctl.flush();
    server.network.online = true;
    server.gate.fail({ path: /\/stacks$/ }, 503);
    await ctl.flush();
    expect(ctl.getSnapshot()).toMatchObject({ error: expect.stringMatching(/503/), pending: 1 });
  });
});

describe('optimistic edits through one sequential worker', () => {
  it('shows an edit at once and writes it (full PUT: the description survives)', async () => {
    const { ctl, server, a } = await setup();
    server.gate.hold({ method: 'PUT' });
    ctl.updateCard(a, { title: 'renamed' });
    expect(ctl.card(a)?.title).toBe('renamed');
    expect(ctl.getSnapshot().pending).toBe(1);
    server.gate.release();
    await ctl.flush();
    expect(server.card(a)).toMatchObject({ title: 'renamed', description: 'A desc' });
    expect(ctl.getSnapshot().pending).toBe(0);
  });

  it('merges consecutive edits of a card into one write', async () => {
    const { ctl, server, a } = await setup();
    ctl.updateCard(a, { title: 'one' });
    ctl.updateCard(a, { description: 'two' });
    ctl.updateCard(a, { duedate: '2026-12-24' });
    await ctl.flush();
    expect(server.card(a)).toMatchObject({ title: 'one', description: 'two' });
    expect(ctl.card(a)).toMatchObject({ title: 'one', description: 'two', duedate: '2026-12-24' });
    const puts = server.calls.filter((c) => c.startsWith('PUT'));
    expect(puts).toHaveLength(1); // consecutive edits of a card merge into one write
  });

  it('a refused write stays shown with its reason and refetches; Discard rolls it back', async () => {
    const { ctl, server, a, log } = await setup();
    server.gate.fail({ method: 'PUT' }, 400);
    ctl.updateCard(a, { title: 'lost' });
    expect(ctl.card(a)?.title).toBe('lost');
    await ctl.flush();
    expect(ctl.card(a)?.title).toBe('lost');
    expect(ctl.getSnapshot().refused).toEqual([
      { opId: expect.any(String), message: 'Couldn\'t save "lost". The server refused the request (HTTP 400).' },
    ]);
    expect(ctl.getSnapshot().notice).toBe(ctl.getSnapshot().refused[0].message); // told once, as in the task list
    expect(server.calls.at(-1)).toMatch(/\/stacks$/);
    expect(log.join('\n')).not.toMatch(/lost/);
    ctl.discardOp(ctl.getSnapshot().refused[0].opId);
    expect(ctl.card(a)?.title).toBe('a');
    expect(ctl.getSnapshot()).toMatchObject({ refused: [], pending: 0 });
  });

  it('only the refused write waits; later writes of other cards still happen', async () => {
    const { ctl, server, a, b } = await setup();
    server.gate.fail({ method: 'PUT' }, 400);
    ctl.updateCard(a, { title: 'lost' });
    ctl.updateCard(b, { title: 'kept' });
    await ctl.flush();
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: lost kept c | Doing: u');
    expect(server.card(b)!.title).toBe('kept');
    expect(ctl.getSnapshot().pending).toBe(1);
  });

  it('a refresh while a write is pending keeps the optimistic edit (and shows other changes)', async () => {
    const { ctl, server, a, b } = await setup();
    server.gate.hold({ method: 'PUT' });
    ctl.updateCard(a, { title: 'mine' });
    server.tamper(b, { title: 'theirs' });
    await ctl.refresh();
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: mine theirs c | Doing: u');
    server.gate.release();
    await ctl.flush();
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: mine theirs c | Doing: u');
  });

  it('merges a change made elsewhere quietly and shows the merged card', async () => {
    const { ctl, server, a } = await setup();
    server.tamper(a, { title: 'theirs' });
    ctl.updateCard(a, { description: 'mine' });
    await ctl.flush();
    expect(ctl.card(a)).toMatchObject({ title: 'theirs', description: 'mine' });
    expect(ctl.getSnapshot().notice).toBeUndefined();
  });

  it('gives identical notices distinct IDs and ignores stale acknowledgements', async () => {
    const { ctl, deck, a } = await setup();
    jest.spyOn(deck, 'createComment').mockRejectedValue(new HttpError('Forbidden (HTTP 403)', 403));
    await ctl.writeComment(a, { kind: 'add', message: 'one' });
    await ctl.flush();
    const first = ctl.getSnapshot();
    expect(first.notice).toMatch(/403/);
    await ctl.writeComment(a, { kind: 'add', message: 'one' });
    await ctl.flush();
    const second = ctl.getSnapshot();
    expect(second.notice).toBe(first.notice);
    expect(second.noticeId).toBeGreaterThan(first.noticeId!);
    ctl.clearNotice(first.noticeId);
    expect(ctl.getSnapshot().noticeId).toBe(second.noticeId);
    ctl.clearNotice(second.noticeId);
    expect(ctl.getSnapshot().notice).toBeUndefined();
    expect(ctl.getSnapshot().noticeId).toBeUndefined();
  });

  it('does not flag its own earlier writes as changes elsewhere', async () => {
    const { ctl, a } = await setup();
    ctl.updateCard(a, { title: '1' });
    ctl.setDone(a, true);
    ctl.assignLabel(a, ctl.getSnapshot().board.labels[0].id);
    ctl.moveCardToStackEnd(a, ctl.getSnapshot().stacks[1].id);
    ctl.updateCard(a, { description: '2' });
    await ctl.flush();
    expect(ctl.getSnapshot().notice).toBeUndefined();
  });

  it('ignores edits of unknown cards', async () => {
    const { ctl, server } = await setup();
    const calls = server.calls.length;
    ctl.updateCard(99999, { title: 'x' });
    await ctl.flush();
    expect(server.calls.length).toBe(calls);
  });
});

describe('cards', () => {
  it('creates a card at the bottom with a temporary id, then swaps in the server id', async () => {
    const { ctl, server, todo } = await setup();
    server.gate.hold({ method: 'POST' });
    const temp = ctl.createCard(todo, 'new', { description: '- [ ] x', duedate: '2026-12-20' });
    expect(temp).toBeLessThan(0);
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: a b c new | Doing: u');
    ctl.updateCard(temp, { title: 'new, edited' }); // edits before the create finished
    server.gate.release();
    await ctl.flush();
    const real = ctl.resolveId(temp);
    expect(real).toBeGreaterThan(0);
    expect(ctl.card(temp)?.id).toBe(real);
    expect(server.card(real)).toMatchObject({ title: 'new, edited', description: '- [ ] x', order: 3 });
    expect(orders(ctl.getSnapshot().stacks)).toBe(orders(await new MemoryDeckStore(server).listStacks(server.card(real)!.boardId)));
  });

  it('holds follow-up edits of a card whose creation was refused; Discard takes them along', async () => {
    const { ctl, server, todo } = await setup();
    server.gate.fail({ method: 'POST' }, 400);
    const temp = ctl.createCard(todo, 'doomed');
    ctl.updateCard(temp, { title: 'doomed 2' });
    ctl.setDone(temp, true);
    await ctl.flush();
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: a b c doomed 2 | Doing: u');
    expect(ctl.getSnapshot().refused.map((r) => r.message)).toEqual([expect.stringMatching(/^Couldn't add "doomed"\./)]);
    ctl.discardOp(ctl.getSnapshot().refused[0].opId);
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: a b c | Doing: u');
    expect(ctl.getSnapshot().pending).toBe(0);
    expect(server.calls.filter((c) => c.startsWith('PUT'))).toEqual([]);
  });

  it('completes, un-completes, archives and deletes', async () => {
    const { ctl, server, a, b, c } = await setup();
    ctl.setDone(a, true);
    expect(ctl.card(a)?.done).toBe(NOW.toISOString());
    await ctl.flush();
    expect(server.card(a)!.done).toBe('2026-12-15T12:00:00+00:00');
    ctl.setDone(a, false);
    ctl.archiveCard(b);
    ctl.deleteCard(c);
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: a | Doing: u');
    await ctl.flush();
    expect(server.card(a)!.done).toBeNull();
    expect(server.card(b)!.archived).toBe(true);
    expect(server.card(c)!.deletedAt).toBeGreaterThan(0);
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: a | Doing: u');
  });
});

describe('moving cards', () => {
  it('moves a card to the end of another stack, predicting the server order', async () => {
    const { ctl, server, deck, boardId, a, doing } = await setup();
    ctl.moveCardToStackEnd(a, doing);
    const predicted = orders(ctl.getSnapshot().stacks);
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: b c | Doing: u a');
    await ctl.flush();
    expect(orders(await deck.listStacks(boardId))).toBe(predicted);
    expect(server.card(a)!.stackId).toBe(doing);
  });

  it('reorders within a stack by index', async () => {
    const { ctl, deck, boardId, c, a } = await setup();
    ctl.moveCard(c, ctl.card(c)!.stackId, 0);
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: c a b | Doing: u');
    ctl.moveCard(a, ctl.card(a)!.stackId, 2);
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: c b a | Doing: u');
    const predicted = orders(ctl.getSnapshot().stacks);
    await ctl.flush();
    expect(orders(await deck.listStacks(boardId))).toBe(predicted);
  });

  it('moves into another stack at an index', async () => {
    const { ctl, deck, boardId, b, doing } = await setup();
    ctl.moveCard(b, doing, 0);
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: a c | Doing: b u');
    await ctl.flush();
    expect(shape(await deck.listStacks(boardId))).toBe('To do: a c | Doing: b u');
  });

  it('rolls a refused move back on Discard', async () => {
    const { ctl, server, a, doing } = await setup();
    server.gate.fail({ path: /reorder$/ }, 400);
    ctl.moveCardToStackEnd(a, doing);
    await ctl.flush();
    expect(ctl.getSnapshot().refused.map((r) => r.message)).toEqual([expect.stringMatching(/^Couldn't move "a"\./)]);
    ctl.discardOp(ctl.getSnapshot().refused[0].opId);
    expect(shape(ctl.getSnapshot().stacks)).toBe('To do: a b c | Doing: u');
  });
});

describe('stacks', () => {
  it('creates, renames, reorders and deletes stacks', async () => {
    const { ctl, deck, boardId, todo, doing } = await setup();
    const temp = ctl.createStack('Later');
    expect(ctl.getSnapshot().stacks.map((s) => s.title)).toEqual(['To do', 'Doing', 'Later']);
    ctl.createCard(temp, 'in later');
    ctl.renameStack(doing, 'In progress');
    ctl.moveStack(temp, 0);
    expect(ctl.getSnapshot().stacks.map((s) => s.title)).toEqual(['Later', 'To do', 'In progress']);
    await ctl.flush();
    const server = await deck.listStacks(boardId);
    expect(shape(server)).toBe('Later: in later | To do: a b c | In progress: u');
    expect(shape(ctl.getSnapshot().stacks)).toBe(shape(server));
    ctl.deleteStack(todo);
    await ctl.flush();
    expect((await deck.listStacks(boardId)).map((s) => s.title)).toEqual(['Later', 'In progress']);
  });

  it('only writes the stacks whose order changes', async () => {
    const { ctl, server, boardId, todo, doing } = await setup();
    const third = server.addStack(boardId, { title: 'Third', order: 2 });
    await ctl.refresh();
    ctl.moveStack(third, 1);
    await ctl.flush();
    const puts = server.calls.filter((c) => /^PUT \/boards\/\d+\/stacks\/\d+$/.test(c));
    expect(puts.sort()).toEqual([`PUT /boards/${boardId}/stacks/${doing}`, `PUT /boards/${boardId}/stacks/${third}`].sort());
    expect(puts).not.toContain(`PUT /boards/${boardId}/stacks/${todo}`);
    expect(ctl.getSnapshot().stacks.map((s) => s.title)).toEqual(['To do', 'Third', 'Doing']);
  });
});

describe('labels', () => {
  it('assigns and unassigns, never twice', async () => {
    const { ctl, server, a, labels } = await setup();
    ctl.assignLabel(a, labels[0].id);
    ctl.assignLabel(a, labels[0].id);
    expect(ctl.card(a)?.labels.map((l) => l.id)).toEqual([labels[0].id]);
    await ctl.flush();
    expect(server.card(a)!.labelIds).toEqual([labels[0].id]);
    ctl.unassignLabel(a, labels[0].id);
    expect(ctl.card(a)?.labels).toEqual([]);
    await ctl.flush();
    expect(server.card(a)!.labelIds).toEqual([]);
  });

  it('creates a label and assigns it before the server answered', async () => {
    const { ctl, server, a, boardId } = await setup();
    const temp = ctl.createLabel('Urgent', '#ff3b30')!;
    expect(temp).toBeLessThan(0);
    ctl.assignLabel(a, temp);
    expect(ctl.card(a)?.labels.map((l) => l.title)).toEqual(['Urgent']);
    await ctl.flush();
    const created = server.board(boardId)!.labels.find((l) => l.title === 'Urgent')!;
    expect(created.color).toBe('FF3B30');
    expect(server.card(a)!.labelIds).toEqual([created.id]);
    expect(ctl.getSnapshot().board.labels.map((l) => l.id)).toContain(created.id);
  });

  it('refuses a duplicate label title with a notice and no request', async () => {
    const { ctl, server, labels } = await setup();
    const calls = server.calls.length;
    expect(ctl.createLabel(labels[0].title, '000000')).toBeUndefined();
    // Deck labels are shown as tags (stage 4 feedback).
    expect(ctl.getSnapshot().notice).toBe(`A tag named "${labels[0].title}" already exists.`);
    expect(server.calls.length).toBe(calls);
  });
});

it('retains the queued description base through a refresh behind another PUT', async () => {
  const { ctl, server, a, b } = await setup();
  server.gate.hold({ method: 'PUT' });
  ctl.updateCard(b, { title: 'busy' });
  ctl.updateCard(a, { description: 'mine' });
  server.tamper(a, { description: 'remote' });
  await ctl.refresh();
  expect(ctl.card(a)?.description).toBe('mine');
  server.gate.release();
  await ctl.flush();
  // The base stayed 'A desc': both sides changed it (no ConflictCenter here: refused with the reason).
  expect(server.card(a)?.description).toBe('remote');
  expect(ctl.getSnapshot().refused.map((r) => r.message)).toEqual(['Couldn\'t save "a". The card was changed in the cloud too.']);
});

it.each(['label', 'move'])('keeps conflict evidence through a %s readback', async operation => {
  const { ctl, server, a, doing, labels } = await setup();
  server.gate.hold({ method: 'PUT' });
  if (operation === 'label') ctl.assignLabel(a, labels[0].id);
  else ctl.moveCard(a, doing, 0);
  // Allow the label preflight GET and the worker to reach the held PUT.
  await new Promise(resolve => setTimeout(resolve, 0));
  ctl.updateCard(a, { description: 'mine' });
  server.tamper(a, { description: 'remote' });
  await ctl.refresh();
  expect(ctl.card(a)?.description).toBe('mine');
  server.gate.release();
  await ctl.flush();
  expect(server.card(a)?.description).toBe('remote');
  expect(ctl.getSnapshot().refused.map((r) => r.message)).toEqual([expect.stringMatching(/The card was changed in the cloud too\.$/)]);
});

it('merges when a second client adds another label behind a local assignment', async () => {
  const { ctl, deck, server, boardId, todo, a, labels } = await setup();
  const other = new MemoryDeckStore(server);
  const assign = deck.assignLabel.bind(deck);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  jest.spyOn(deck, 'assignLabel').mockImplementationOnce(async (ref, id) => {
    await held;
    return assign(ref, id);
  });
  ctl.assignLabel(a, labels[0].id);
  await Promise.resolve();
  ctl.updateCard(a, { description: 'mine' });
  await other.assignLabel({ boardId, stackId: todo, cardId: a }, labels[1].id);
  await ctl.refresh();
  release();
  await ctl.flush();
  expect(server.card(a)?.description).toBe('mine');
  expect(server.card(a)?.labelIds).toEqual(expect.arrayContaining([labels[0].id, labels[1].id]));
  expect(ctl.getSnapshot().notice).toBeUndefined();
});

it.each(['into', 'out of'])('accepts completion when moving %s a done column', async direction => {
  const { ctl, server, boardId, todo, a } = await setup();
  const done = server.addStack(boardId, { title: 'Done', order: 2, isDoneColumn: true });
  const entering = direction === 'into';
  const id = entering ? a : server.addCard(done, { title: 'finished', order: 0, done: NOW.toISOString() });
  await ctl.refresh();
  server.gate.hold({ method: 'PUT' });
  ctl.moveCard(id, entering ? done : todo, 0);
  await Promise.resolve();
  ctl.updateCard(id, { description: 'mine' });
  server.gate.release();
  await ctl.flush();
  expect(server.card(id)).toMatchObject({ description: 'mine', done: entering ? expect.any(String) : null });
  expect(ctl.getSnapshot().notice).toBeUndefined();
});

describe('moves and the done column (Task 16c fix round 0)', () => {
  const SERVER_NOW = new Date('2026-12-15T12:05:00Z');

  it('a move into the done column sets done at once; the server value wins', async () => {
    const { ctl, server, boardId, a } = await setup(NOW, SERVER_NOW);
    const done = server.addStack(boardId, { title: 'Done', order: 2, isDoneColumn: true });
    await ctl.refresh();
    server.gate.hold({ method: 'PUT' });
    ctl.moveCardToStackEnd(a, done);
    expect(ctl.card(a)).toMatchObject({ stackId: done, done: NOW.toISOString() });
    server.gate.release();
    await ctl.flush();
    expect(ctl.card(a)).toMatchObject({ stackId: done, done: SERVER_NOW.toISOString() });
  });

  it('a move out of the done column clears done at once', async () => {
    const { ctl, server, boardId, todo } = await setup(NOW, SERVER_NOW);
    const done = server.addStack(boardId, { title: 'Done', order: 2, isDoneColumn: true });
    const id = server.addCard(done, { title: 'finished', order: 0, done: NOW.toISOString() });
    await ctl.refresh();
    server.gate.hold({ method: 'PUT' });
    ctl.moveCardToStackEnd(id, todo);
    expect(ctl.card(id)).toMatchObject({ stackId: todo, done: null });
    server.gate.release();
    await ctl.flush();
    expect(ctl.card(id)).toMatchObject({ stackId: todo, done: null });
    expect(server.card(id)?.done).toBeNull();
  });

  it('a card already done keeps its time when moved into the done column (like setDone)', async () => {
    const { ctl, server, boardId, todo } = await setup();
    const done = server.addStack(boardId, { title: 'Done', order: 2, isDoneColumn: true });
    const earlier = '2026-12-01T08:00:00.000Z';
    const id = server.addCard(todo, { title: 'early', order: 3, done: earlier });
    await ctl.refresh();
    server.gate.hold({ method: 'PUT' });
    ctl.moveCard(id, done, 0);
    expect(ctl.card(id)?.done).toBe(earlier);
    server.gate.release();
    await ctl.flush();
  });

  it('moves between other columns, and within the done column, leave done alone', async () => {
    const { ctl, server, boardId, todo, doing } = await setup();
    const done = server.addStack(boardId, { title: 'Done', order: 2, isDoneColumn: true });
    const flagged = server.addCard(todo, { title: 'flagged', order: 3, done: NOW.toISOString() });
    const open = server.addCard(done, { title: 'open', order: 0 });
    server.addCard(done, { title: 'other', order: 1, done: NOW.toISOString() });
    await ctl.refresh();
    server.gate.hold({ method: 'PUT' });
    ctl.moveCardToStackEnd(flagged, doing);
    ctl.moveCardToStackEnd(open, done);
    expect(ctl.card(flagged)).toMatchObject({ stackId: doing, done: NOW.toISOString() });
    expect(ctl.card(open)).toMatchObject({ stackId: done, done: null });
    server.gate.release();
    await ctl.flush();
  });

  it('a refused move rolls back the column and done on Discard', async () => {
    const { ctl, server, boardId, todo, a } = await setup();
    const done = server.addStack(boardId, { title: 'Done', order: 2, isDoneColumn: true });
    const id = server.addCard(done, { title: 'finished', order: 0, done: NOW.toISOString() });
    await ctl.refresh();
    server.gate.fail({ method: 'PUT' }, 400);
    server.gate.fail({ method: 'PUT' }, 400);
    ctl.moveCardToStackEnd(a, done);
    ctl.moveCardToStackEnd(id, todo);
    expect(ctl.card(a)).toMatchObject({ stackId: done, done: NOW.toISOString() });
    expect(ctl.card(id)).toMatchObject({ stackId: todo, done: null });
    await ctl.flush();
    for (const { opId } of ctl.getSnapshot().refused) ctl.discardOp(opId);
    expect(ctl.card(a)).toMatchObject({ stackId: todo, done: null });
    expect(ctl.card(id)).toMatchObject({ stackId: done, done: NOW.toISOString() });
  });
});

it('merges a remote completion on another card renumbered by a move', async () => {
  const { ctl, server, boardId, todo, b } = await setup();
  const done = server.addStack(boardId, { title: 'Done', order: 2, isDoneColumn: true });
  const id = server.addCard(done, { title: 'finished', order: 0, done: NOW.toISOString() });
  await ctl.refresh();
  server.gate.hold({ method: 'PUT' });
  ctl.moveCard(id, todo, 0);
  ctl.updateCard(b, { description: 'mine' });
  server.tamper(b, { done: NOW.toISOString() });
  server.gate.release();
  await ctl.flush();
  expect(server.card(b)).toMatchObject({ description: 'mine', done: expect.any(String) });
  expect(ctl.getSnapshot().notice).toBeUndefined();
});

it('ignores a refresh that finishes after a newer refresh', async () => {
  const { ctl, deck, server, boardId, a } = await setup();
  const old = await deck.listStacks(boardId);
  let release!: () => void;
  jest.spyOn(deck, 'listStacks').mockImplementationOnce(() => new Promise(resolve => {
    release = () => resolve(old);
  }));
  const first = ctl.refresh();
  server.tamper(a, { title: 'new' });
  await ctl.refresh();
  release();
  await first;
  expect(ctl.card(a)?.title).toBe('new');
});

async function crossFourCommits(onFourth?: (context: Awaited<ReturnType<typeof setup>>) => void) {
  const context = await setup();
  const { ctl, deck, a } = context;
  const read = deck.listStacks.bind(deck);
  let count = 0;
  jest.spyOn(deck, 'listStacks').mockImplementation(async id => {
    const stale = await read(id);
    if (++count <= 4) {
      ctl.updateCard(a, { title: String(count) });
      await ctl.flush();
      if (count === 4) onFourth?.(context);
    }
    return stale;
  });
  await ctl.refresh();
  return { ...context, reads: () => count };
}

it('discards four reads crossing commits and fetches cleanly after drain', async () => {
  const { ctl, a, reads } = await crossFourCommits();
  await ctl.flush();
  expect(ctl.card(a)?.title).toBe('4');
  expect(reads()).toBe(5);
});

it('runs a synchronous follow-up refresh subscriber’s create and temporary card edit once each', async () => {
  let temp!: number;
  const { ctl, deck, server } = await crossFourCommits(({ ctl, deck, todo, server }) => {
    server.gate.hold({ method: 'POST' });
    jest.spyOn(deck, 'createCard');
    jest.spyOn(deck, 'updateCard');
    const unsubscribe = ctl.subscribe(() => {
      unsubscribe();
      expect(ctl.getSnapshot().loading).toBe(true);
      temp = ctl.createCard(todo, 'new');
      ctl.updateCard(temp, { description: 'edited' });
    });
  });
  // Keep competing creates blocked until the follow-up read publishes.
  if (ctl.getSnapshot().loading) {
    await new Promise<void>(resolve => {
      const unsubscribe = ctl.subscribe(() => {
        if (ctl.getSnapshot().loading) return;
        unsubscribe();
        resolve();
      });
    });
  }
  server.gate.release();
  await ctl.flush();
  expect(deck.createCard).toHaveBeenCalledTimes(1);
  expect(deck.updateCard).toHaveBeenCalledTimes(1);
  expect(server.card(ctl.resolveId(temp))?.description).toBe('edited');
});

test('board and assigned label edits serialize and commit without a refresh', async () => {
  const { deck, server, a } = await setup();
  const committed = jest.fn();
  const ctl = new DeckBoardController(deck, (await deck.listBoards())[0], { onBoardCommit: committed });
  await ctl.refresh();
  server.gate.hold({ method: 'PUT' });
  ctl.updateBoard({ title: 'Edited', color: '#abc' });
  const label = ctl.createLabel('Fresh', 'abcdef')!;
  ctl.assignLabel(a, label);
  ctl.updateLabel(label, { title: 'Changed', color: '#123' });
  expect(ctl.card(a)?.labels).toContainEqual({ id: label, title: 'Changed', color: '112233' });
  expect(ctl.getSnapshot().board).toMatchObject({ title: 'Edited', color: 'AABBCC' });
  expect(committed).not.toHaveBeenCalled();
  server.gate.release();
  await ctl.flush();
  expect(committed).toHaveBeenLastCalledWith(ctl.getSnapshot().board);
  expect(ctl.card(a)?.labels.at(-1)?.title).toBe('Changed');
  ctl.deleteLabel(label);
  expect(ctl.card(a)?.labels).toHaveLength(0);
  await ctl.flush();
  // lastModified is the server's version stamp (a tag change bumps it): the rest is the same.
  expect(ctl.getSnapshot().board).toEqual({ ...(await deck.listBoards())[0], lastModified: expect.any(Number) });
});

test.each(['archiveBoard', 'deleteBoard'] as const)('%s pops only on success', async method => {
  const { deck, server } = await setup();
  const committed = jest.fn();
  const ctl = new DeckBoardController(deck, (await deck.listBoards())[0], { onBoardCommit: committed });
  server.gate.fail({}, 400);
  ctl[method]();
  expect(ctl.getSnapshot().removed).toBe(true);
  await ctl.flush();
  expect(ctl.getSnapshot().refused.map((r) => r.message)).toEqual([expect.stringMatching(/400/)]);
  expect(committed).not.toHaveBeenCalled();
  ctl.discardOp(ctl.getSnapshot().refused[0].opId);
  expect(ctl.getSnapshot().removed).toBeFalsy();
  ctl[method]();
  await ctl.flush();
  expect(committed).toHaveBeenCalledWith(undefined);
});

test('dismissed refresh error stays cleared until another failure', async () => {
  const { ctl, server, a } = await setup();
  server.gate.fail({}, 500);
  await ctl.refresh().catch(() => {});
  ctl.clearError();
  ctl.updateCard(a, { title: 'ok' });
  expect(ctl.getSnapshot().error).toBeUndefined();
  await ctl.flush();
  server.gate.fail({}, 500);
  await ctl.refresh().catch(() => {});
  expect(ctl.getSnapshot().error).toMatch(/500/);
});

test('refused label deletion rolls back badges on Discard while a later board edit commits', async () => {
  const { ctl, server, a } = await setup();
  const label = ctl.createLabel('Keep', 'abcdef')!;
  ctl.assignLabel(a, label);
  await ctl.flush();
  server.gate.fail({ method: 'DELETE' }, 400);
  ctl.deleteLabel(label);
  ctl.updateBoard({ title: 'After', color: 'abcdef' });
  expect(ctl.card(a)?.labels).toHaveLength(0);
  await ctl.flush();
  expect(ctl.getSnapshot().board.title).toBe('After');
  expect(ctl.getSnapshot().refused.map((r) => r.message)).toEqual([expect.stringMatching(/^Couldn't delete the tag/)]);
  ctl.discardOp(ctl.getSnapshot().refused[0].opId);
  expect(ctl.card(a)?.labels[0].title).toBe('Keep');
});

test.each(['archiveBoard', 'deleteBoard'] as const)('%s survives refresh and refuses later writes', async method => {
  const { deck, ctl } = await setup();
  const onBoardCommit = jest.fn();
  const retired = new DeckBoardController(deck, ctl.getSnapshot().board, { onBoardCommit });
  retired[method]();
  await retired.flush();
  const put = jest.spyOn(deck, 'updateBoard');
  await retired.refresh();
  retired.updateBoard({ title: 'Revived', color: 'abcdef' });
  await retired.flush();
  expect(retired.getSnapshot().removed).toBe(true);
  expect(put).not.toHaveBeenCalled();
  expect(onBoardCommit).toHaveBeenCalledTimes(1);
});

test.each(['rename', 'delete'])('board PUT reconciles assigned badges after remote %s', async action => {
  const { ctl, server, boardId, a, labels } = await setup();
  const remote = new MemoryDeckStore(server);
  const id = labels[0].id;
  ctl.assignLabel(a, id);
  await ctl.flush();
  expect(ctl.card(a)?.labels).toHaveLength(1);
  if (action === 'rename') await remote.updateLabel(boardId, id, { title: 'Remote', color: '123456' });
  else await remote.deleteLabel(boardId, id);
  ctl.updateBoard({ title: 'Local', color: 'abcdef' });
  await ctl.flush();
  const assigned = ctl.getSnapshot().board.labels.filter(l => l.id === id);
  expect(assigned.map(l => l.title)).toEqual(action === 'rename' ? ['Remote'] : []);
  expect(ctl.card(a)?.labels).toEqual(assigned);
});

test.each(['board', 'label'])('delivers slow %s failure to signed-in presenter after leaving Deck', async kind => {
  const { deck, ctl, server, labels } = await setup();
  const onWriteFailure = jest.fn();
  const board = new DeckBoardController(deck, ctl.getSnapshot().board, { onWriteFailure });
  const leave = board.subscribe(jest.fn());
  server.gate.hold({ method: 'PUT' });
  server.gate.fail({ method: 'PUT' }, 400);
  if (kind === 'board') board.updateBoard({ title: 'New', color: '123456' });
  else board.updateLabel(labels[0].id, { title: 'New', color: '123456' });
  await new Promise<void>(resolve => setImmediate(resolve));
  leave();
  expect(onWriteFailure).not.toHaveBeenCalled();
  server.gate.release();
  await board.flush();
  expect(onWriteFailure).toHaveBeenCalledWith(expect.stringMatching(/400/));
  expect(board.getSnapshot().refused).toHaveLength(1);
  expect(board.getSnapshot().notice).toBeUndefined();
});

describe('card discussion', () => {
  it.each([undefined, 'next'])('a send clears the draft at once (its text is queued); later typing stays (%s)', async next => {
    const { ctl, server, todo } = await setup();
    server.gate.hold({ method: 'POST', path: /comments/ });
    const temp = ctl.createCard(todo, 'new');
    ctl.setCommentDraft(temp, 'one');
    const clear = jest.fn();
    ctl.onCommentClear(temp, clear);
    const revisions: string[] = [];
    const stop = ctl.onCommentDraft(temp, () => revisions.push(ctl.commentDraft(temp)));
    expect(await ctl.writeComment(temp, { kind: 'add', message: 'one' })).toBe(true);
    expect(ctl.commentDraft(temp)).toBe('');
    expect(clear.mock.calls).toEqual([['one']]);
    expect(ctl.commentView(temp).rows.map((r) => [r.message, r.queued?.state])).toEqual([['one', 'waiting']]);
    expect(ctl.getSnapshot().pending).toBe(2);
    if (next !== undefined) ctl.setCommentDraft(temp, next);
    await new Promise((resolve) => setTimeout(resolve, 0));
    server.gate.release();
    await ctl.flush();
    const real = ctl.resolveId(temp);
    expect(ctl.commentDraft(real)).toBe(next ?? '');
    stop();
    expect(revisions).toEqual(next === undefined ? [''] : ['', next]);
    expect((await ctl.listComments(real)).map((c) => c.message)).toEqual(['one']);
    expect(ctl.commentView(real).rows.map((r) => [r.message, r.queued?.state])).toEqual([['one', undefined]]);
  });

  it('a blank comment is not queued', async () => {
    const { ctl, a } = await setup();
    expect(await ctl.writeComment(a, { kind: 'add', message: '  ' })).toBe(false);
    expect(ctl.getSnapshot().pending).toBe(0);
  });

  it('queues comments behind creation and moves, keeping board counts in sync', async () => {
    const { ctl, todo, doing } = await setup();
    const id = ctl.createCard(todo, 'new');
    ctl.moveCardToStackEnd(id, doing);
    const sent = ctl.writeComment(id, { kind: 'add', message: 'one' });
    const [comment] = await ctl.listComments(id);
    expect(await sent).toBe(true);
    expect(comment).toMatchObject({ message: 'one', isOwn: true });
    expect(ctl.card(id)?.commentsCount).toBe(1);
    await ctl.writeComment(id, { kind: 'edit', id: comment.id, message: 'two', base: 'one' });
    expect((await ctl.listComments(id))[0].message).toBe('two');
    await ctl.writeComment(id, { kind: 'delete', id: comment.id });
    expect(await ctl.listComments(id)).toEqual([]);
    expect(ctl.card(id)?.commentsCount).toBe(0);
  });

  it('does not invite a second POST when only the count readback fails', async () => {
    const { ctl, deck, a } = await setup();
    jest.spyOn(deck, 'getCard').mockRejectedValueOnce(new OfflineError());
    expect(await ctl.writeComment(a, { kind: 'add', message: 'once' })).toBe(true);
    expect(await ctl.listComments(a)).toHaveLength(1);
    expect(ctl.card(a)?.commentsCount).toBe(1);
  });

  it('a POST lost on the way keeps its text in the refused op and reports through the worker', async () => {
    const { ctl, deck, a } = await setup();
    jest.spyOn(deck, 'createComment').mockRejectedValueOnce(new OfflineError());
    expect(await ctl.writeComment(a, { kind: 'add', message: 'retry' })).toBe(true);
    await ctl.flush();
    expect(ctl.getSnapshot().notice).toContain('comment');
    expect(ctl.commentView(a).rows.map((r) => [r.message, r.queued?.state])).toEqual([['retry', 'refused']]);
  });
});

it.each([true, false])('compares the open description across comment readback (remote edit %s)', async remote => {
  const { ctl, server, a } = await setup();
  server.gate.hold({ method: 'POST' });
  await ctl.writeComment(a, { kind: 'add', message: 'one' });
  const original = ctl.card(a)!.description;
  if (remote) server.tamper(a, { description: 'theirs' });
  server.gate.release();
  await ctl.flush();
  expect(ctl.card(a)?.description).toBe(remote ? 'theirs' : original);
  ctl.saveDescription(a, { original, markdown: 'mine', plain: false });
  await ctl.flush();
  // Against the description the editor opened with: changed on both sides is a conflict.
  expect(server.card(a)?.description).toBe(remote ? 'theirs' : 'mine');
  // Refused without a ConflictCenter: the text goes back to the description draft (Resume, Discard).
  expect(ctl.getSnapshot().refused).toEqual([]);
  expect(ctl.getSnapshot().notice?.includes('changed in the cloud too') ?? false).toBe(remote);
  expect(ctl.descriptionDraft(a)).toEqual(remote ? expect.objectContaining({ markdown: 'mine', pending: false }) : undefined);
});

it('retains a failed clear across ID resolution until explicitly discarded', async () => {
  const { ctl, server, todo, a } = await setup();
  const temp = ctl.createCard(todo, 'new', { description: 'original' });
  server.gate.fail({ method: 'PUT' }, 400);
  ctl.saveDescription(temp, { original: 'original', markdown: '', plain: true });
  ctl.discardDescription(temp);
  expect(ctl.descriptionDraft(temp)?.pending).toBe(true);
  await ctl.flush();
  const real = ctl.resolveId(temp);
  expect(real).toBeGreaterThan(0);
  expect(ctl.descriptionDraft(real)).toEqual({ original: 'original', markdown: '', plain: true, pending: false });
  expect(ctl.descriptionDraft(a)).toBeUndefined();
  ctl.discardDescription(real);
  expect(ctl.descriptionDraft(temp)).toBeUndefined();
  expect(server.card(real)?.description).toBe('original');
});

it.each(['rename', 'complete'])('an edit of a card deleted in the cloud is refused without a ConflictCenter (%s)', async mode => {
  const { ctl, server, deck, boardId, todo, a } = await setup();
  await deck.deleteCard({ boardId, stackId: todo, cardId: a });
  if (mode === 'rename') ctl.updateCard(a, { title: 'renamed' });
  else ctl.setDone(a, true);
  await ctl.flush();
  expect(ctl.card(a)).toBeUndefined();
  expect(ctl.getSnapshot().refused.map((r) => r.message)).toEqual([expect.stringMatching(/The card was deleted in the cloud\.$/)]);
  expect(server.card(a)?.deletedAt).toBeGreaterThan(0);
});

it('warns after a lost POST even with a slow server clock and honors an explicit Retry', async () => {
  const { ctl, deck, a } = await setup(NOW, new Date(NOW.getTime() - 2000));
  const post = deck.createComment.bind(deck);
  const spy = jest.spyOn(deck, 'createComment').mockImplementationOnce(async (ref, message) => {
    await post(ref, message);
    throw new TypeError('Network request failed');
  });
  const add = { kind: 'add', message: 'once' } as const;
  ctl.setCommentDraft(a, add.message);
  expect(await ctl.writeComment(a, add)).toBe(true);
  await ctl.flush();
  // The text is in the refused op (Retry, Discard), not in the composer.
  expect(ctl.commentDraft(a)).toBe('');
  expect(ctl.getSnapshot().refused).toEqual([{ opId: expect.any(String), message: expect.stringContaining('This comment may already be posted') }]);
  expect(ctl.getSnapshot().notice).toContain('This comment may already be posted');
  expect(spy).toHaveBeenCalledTimes(1);
  expect(await ctl.listComments(a)).toHaveLength(1);
  expect(spy).toHaveBeenCalledTimes(1);
  ctl.retryOp(ctl.getSnapshot().refused[0].opId);
  await ctl.flush();
  expect(spy).toHaveBeenCalledTimes(2);
  expect(ctl.getSnapshot()).toMatchObject({ pending: 0, refused: [] });
});

it('excludes an identical own comment already in the baseline', async () => {
  const { ctl, deck, server, a } = await setup();
  server.addComment(a, { message: 'once' });
  jest.spyOn(deck, 'createComment').mockRejectedValueOnce(new OfflineError());
  await ctl.writeComment(a, { kind: 'add', message: 'once' });
  await ctl.flush();
  expect(ctl.getSnapshot().notice).toContain('Could not reach');
  expect(ctl.getSnapshot().notice).not.toContain('matching comment appeared');
});

it('a stale card route (404) is found again in the listing without losing the queued rename', async () => {
  const { ctl, server, a } = await setup();
  server.calls.length = 0;
  server.gate.fail({ method: 'GET' }, 404);
  ctl.setDone(a, true);
  ctl.updateCard(a, { title: 'renamed' });
  await ctl.flush();
  expect(server.calls.some(call => call.endsWith('/stacks'))).toBe(true);
  expect(server.card(a)?.title).toBe('renamed');
  expect(server.card(a)?.done).toBeTruthy();
  expect(ctl.card(a)).toBeDefined();
  expect(ctl.getSnapshot()).toMatchObject({ refused: [], pending: 0 });
});

it('keeps the text without a second POST when author lookup fails', async () => {
  const { ctl, deck, server, a } = await setup();
  for (let i = 0; i < 5; i++) server.gate.fail({ path: /cloud\/user/ }, 503);
  const post = deck.createComment.bind(deck);
  const spy = jest.spyOn(deck, 'createComment').mockImplementationOnce(async (ref, message) => {
    await post(ref, message);
    throw new OfflineError();
  });
  const add = { kind: 'add', message: 'once' } as const;
  await ctl.writeComment(a, add);
  await ctl.flush();
  expect(spy).toHaveBeenCalledTimes(1);
  expect(ctl.getSnapshot().notice).toContain('This comment may already be posted');
  expect(ctl.getSnapshot().refused).toHaveLength(1);
});

it('does not match another device’s comment after a rejected POST', async () => {
  const { ctl, deck, a } = await setup();
  const post = deck.createComment.bind(deck);
  jest.spyOn(deck, 'createComment').mockImplementationOnce(async (ref, message) => {
    await post(ref, message);
    throw new HttpError('Forbidden (HTTP 403)', 403);
  });
  await ctl.writeComment(a, { kind: 'add', message: 'once' });
  await ctl.flush();
  expect(ctl.getSnapshot().notice).toMatch(/403/);
  expect(ctl.getSnapshot().notice).not.toContain('matching comment appeared');
});

it('keeps the text when an older own comment first appears after a failed POST', async () => {
  const { ctl, deck, server, a } = await setup(NOW, new Date(NOW.getTime() - 1000));
  jest.spyOn(deck, 'createComment').mockImplementationOnce(async () => {
    server.addComment(a, { message: 'once' });
    throw new OfflineError();
  });
  await ctl.writeComment(a, { kind: 'add', message: 'once' });
  await ctl.flush();
  expect(ctl.getSnapshot().notice).toContain('This comment may already be posted');
  expect(ctl.getSnapshot().refused).toHaveLength(1);
  expect(await ctl.listComments(a)).toHaveLength(1);
});

it('a refused description save goes back to its draft; the move and the column delete go on', async () => {
  const { ctl, server, a, todo, doing } = await setup();
  for (let i = 0; i < 2; i++) server.gate.fail({ path: /\/cards\/\d+$/ }, 404);
  ctl.saveDescription(a, { original: 'A desc', markdown: 'edited', plain: true });
  ctl.moveCardToStackEnd(a, doing);
  ctl.deleteStack(todo);
  await ctl.flush();
  expect(ctl.descriptionDraft(a)).toMatchObject({ markdown: 'edited', pending: false });
  expect(ctl.getSnapshot().notice).toMatch(/^Couldn't save "a"\./);
  expect(ctl.getSnapshot().refused).toEqual([]);
  expect(server.card(a)?.stackId).toBe(doing);
  expect(server.card(a)?.description).toBe('A desc');
  expect(ctl.getSnapshot().pending).toBe(0);
  await ctl.refresh();
  expect(ctl.card(a)?.stackId).toBe(doing);
  expect(ctl.getSnapshot().stacks.map(stack => stack.id)).toEqual([doing]);
});

it('warns and keeps the text (refused, not resent) when the server commits before a 502', async () => {
  const { ctl, deck, a } = await setup();
  const post = deck.createComment.bind(deck);
  const spy = jest.spyOn(deck, 'createComment').mockImplementationOnce(async (ref, message) => {
    await post(ref, message);
    throw new HttpError('Bad gateway', 502);
  });
  ctl.setCommentDraft(a, 'once');
  expect(await ctl.writeComment(a, { kind: 'add', message: 'once' })).toBe(true);
  expect(await ctl.listComments(a)).toHaveLength(1);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(ctl.commentView(a).rows.map((r) => [r.message, r.queued?.state])).toEqual([['once', undefined], ['once', 'refused']]);
  expect(ctl.getSnapshot().notice).toContain('may already be posted');
  expect(ctl.getSnapshot().notice).toContain('502');
});

it('never resends automatically when a late commit follows empty verification', async () => {
  const { ctl, deck, server, a } = await setup();
  const reads = jest.spyOn(deck, 'listComments');
  const post = jest.spyOn(deck, 'createComment').mockRejectedValueOnce(Object.assign(new Error(), { name: 'TimeoutError' }));
  const add = { kind: 'add', message: 'once' } as const;
  ctl.setCommentDraft(a, add.message);
  expect(await ctl.writeComment(a, add)).toBe(true);
  await ctl.flush();
  expect(ctl.getSnapshot().notice).toContain('may already be posted');
  expect(ctl.getSnapshot().notice).toContain('Could not reach');
  expect(reads).toHaveBeenCalledTimes(2);
  server.addComment(a, { message: add.message });
  await ctl.flush();
  expect(await ctl.listComments(a)).toHaveLength(1);
  expect(post).toHaveBeenCalledTimes(1);
  ctl.retryOp(ctl.getSnapshot().refused[0].opId);
  await ctl.flush();
  expect(post).toHaveBeenCalledTimes(2);
});

// Byte-for-byte rule: Board Settings sends only what changed. normalizeColor upper-cases, so a
// rename must not send the colour at all (a lowercase server colour would come back upper-cased).
test.each([
  [{ title: 'Renamed' }, { title: 'Renamed' }],
  [{ color: '#ff3b30' }, { color: 'FF3B30' }],
] as const)('updateBoard(%o) sends %o only and changes only that optimistically', async (patch, sent) => {
  const { deck, ctl } = await setup();
  await ctl.refresh();
  const before = ctl.getSnapshot().board;
  const put = jest.spyOn(deck, 'updateBoard');
  ctl.updateBoard(patch);
  expect(ctl.getSnapshot().board).toEqual({ ...before, ...sent });
  await ctl.flush();
  // The board as the op read it fills in the rest (no second read).
  expect(put.mock.calls).toEqual([[ctl.boardId, sent, expect.objectContaining({ id: ctl.boardId })]]);
});

test('updateBoard with nothing to change sends nothing', async () => {
  const { deck, ctl } = await setup();
  const put = jest.spyOn(deck, 'updateBoard');
  ctl.updateBoard({});
  await ctl.flush();
  expect(put).not.toHaveBeenCalled();
  expect(ctl.getSnapshot().pending).toBe(0);
});

// Byte-for-byte rule for Edit Tag (final review 2): updateLabel sends only the fields given, like
// updateBoard, so a rename never upper-cases a lowercase server colour.
test.each([
  [{ title: 'Renamed' }, { title: 'Renamed' }],
  [{ color: '#ff3b30' }, { color: 'FF3B30' }],
] as const)('updateLabel(%o) sends %o only and changes only that optimistically', async (patch, sent) => {
  const { deck, ctl, a, labels } = await setup();
  const id = labels[0].id;
  ctl.assignLabel(a, id);
  await ctl.flush();
  const before = ctl.getSnapshot().board.labels.find(l => l.id === id)!;
  const put = jest.spyOn(deck, 'updateLabel');
  ctl.updateLabel(id, patch);
  expect(ctl.getSnapshot().board.labels.find(l => l.id === id)).toEqual({ ...before, ...sent });
  expect(ctl.card(a)?.labels).toEqual([{ ...before, ...sent }]);
  await ctl.flush();
  expect(put.mock.calls).toEqual([[ctl.boardId, id, sent, before]]);
  expect(ctl.getSnapshot().board.labels.find(l => l.id === id)).toEqual({ ...before, ...sent });
});

test('updateLabel with nothing to change sends nothing', async () => {
  const { deck, ctl, labels } = await setup();
  const put = jest.spyOn(deck, 'updateLabel');
  ctl.updateLabel(labels[0].id, {});
  await ctl.flush();
  expect(put).not.toHaveBeenCalled();
  expect(ctl.getSnapshot().pending).toBe(0);
});

// Final review 9: Rename Column hands over a trimmed name, so an untouched Done on a column whose
// title has surrounding spaces must not rewrite it trimmed.
test('renameStack compares trimmed and writes only a real change, trimmed', async () => {
  const { ctl, server, deck, boardId } = await setup();
  const spaced = server.addStack(boardId, { title: '  Spaced ', order: 2 });
  await ctl.refresh();
  const put = jest.spyOn(deck, 'updateStack');
  ctl.renameStack(spaced, 'Spaced');
  ctl.renameStack(spaced, ' Spaced  ');
  await ctl.flush();
  expect(put).not.toHaveBeenCalled();
  expect(ctl.getSnapshot().stacks.find(s => s.id === spaced)?.title).toBe('  Spaced ');
  ctl.renameStack(spaced, ' Later ');
  await ctl.flush();
  expect(put.mock.calls).toEqual([[boardId, spaced, { title: 'Later' }]]);
  expect(ctl.getSnapshot().stacks.find(s => s.id === spaced)?.title).toBe('Later');
});

describe('notices about a stack call it a column, as the UI does', () => {
  it.each([
    ['add', (ctl: DeckBoardController) => { ctl.createStack('Later'); }, { method: 'POST' }, /Couldn't add the column "Later"/],
    ['rename', (ctl: DeckBoardController, todo: number) => ctl.renameStack(todo, 'Next'), { method: 'PUT' }, /Couldn't rename the column "To do"/],
    ['delete', (ctl: DeckBoardController, todo: number) => ctl.deleteStack(todo), { method: 'DELETE' }, /Couldn't delete the column "To do"/],
    ['move', (ctl: DeckBoardController, todo: number) => ctl.moveStack(todo, 1), { method: 'PUT' }, /Couldn't move the column "To do"/],
  ] as const)('%s', async (_name, act, match, notice) => {
    const { ctl, server, todo } = await setup();
    server.gate.fail(match, 400);
    act(ctl, todo);
    await ctl.flush();
    const [refused] = ctl.getSnapshot().refused;
    expect(refused.message).toMatch(notice);
    expect(refused.message).not.toMatch(/\blist\b/i);
  });

  it('a card added to a column deleted meanwhile', async () => {
    const { ctl, todo } = await setup();
    ctl.deleteStack(todo);
    ctl.createCard(todo, 'late');
    await ctl.flush();
    const [refused] = ctl.getSnapshot().refused;
    expect(refused.message).toMatch(/column/);
    expect(refused.message).not.toMatch(/\blist\b/i);
  });
});

it('reads the board again when an op is skipped after part of it was written', async () => {
  const { ctl, server, a } = await setup();
  server.gate.fail({ method: 'POST' }, 500);
  const temp = ctl.createLabel('Fresh', 'abcdef')!;
  await ctl.flush();
  ctl.updateCard(a, { title: 'x' });
  ctl.assignLabel(a, temp); // the tag's creation failed: only the title can be written
  await ctl.flush();
  expect(server.card(a)?.title).toBe('x');
  expect(ctl.card(a)?.title).toBe('x');
  expect(ctl.getSnapshot().pending).toBe(0);
});

describe('stalled work for the sync backoff (E1 review I1)', () => {
  it('an op waiting after a 503 is stalled until a later flush sends it; a refused one is not', async () => {
    const { ctl, server, a, b } = await setup();
    expect(ctl.stalled()).toBe(false);
    server.gate.fail({ method: 'PUT' }, 503);
    ctl.updateCard(a, { title: 'later' });
    await ctl.flush();
    expect(ctl.getSnapshot().pending).toBe(1);
    expect(ctl.stalled()).toBe(true);
    await ctl.flush();
    expect(server.card(a)!.title).toBe('later');
    expect(ctl.stalled()).toBe(false);

    server.gate.fail({ method: 'PUT' }, 400);
    ctl.updateCard(b, { title: 'lost' });
    await ctl.flush();
    expect(ctl.getSnapshot().refused).toHaveLength(1);
    expect(ctl.stalled()).toBe(false);
  });
});
