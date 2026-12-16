import { AuthError } from '../../errors';
import { DeckClient, createDeckClient } from '../client';
import { toDeckDate } from '../dates';
import { MemoryDeckServer } from '../memoryServer';
import { MemoryDeckStore } from '../memoryStore';
import type { CardRef } from '../types';
import card from './fixtures/card.json';
import upcoming from './fixtures/upcoming.json';

const NOW = new Date('2026-12-15T12:00:00Z');

function setup() {
  const server = new MemoryDeckServer({ user: { uid: 'alice', displayName: 'Alice Example' }, now: () => NOW });
  const boardId = server.addBoard({ title: 'Board', color: '0082C9' });
  const todo = server.addStack(boardId, { title: 'To do', order: 0 });
  const doing = server.addStack(boardId, { title: 'Doing', order: 1 });
  const deck = new MemoryDeckStore(server);
  const ref = (cardId: number): CardRef => ({ boardId, stackId: server.card(cardId)!.stackId, cardId });
  return { server, deck, boardId, todo, doing, ref };
}

/** A fetch that answers with recorded JSON and records the requests. */
function recorded(...bodies: unknown[]) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? 'GET', url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const next = bodies.shift();
    return next instanceof Response ? next : Response.json(next ?? null);
  }) as unknown as typeof fetch;
  const client = createDeckClient({ server: 'https://cloud.test', loginName: 'alice', appPassword: 'pw' }, fetchImpl);
  return { client, calls };
}

describe('boards', () => {
  it('lists active boards with labels, sorted by title', async () => {
    const { deck, server } = setup();
    server.addBoard({ title: 'Archived', color: '000000', archived: true });
    server.addBoard({ title: 'Alpha', color: 'FF0000', labels: [] });
    const boards = await deck.listBoards();
    expect(boards.map((b) => b.title)).toEqual(['Alpha', 'Board']);
    expect(boards[0].labels).toEqual([]);
    expect(boards[1].labels.map((l) => l.title)).toEqual(['Finished', 'To review', 'Action needed', 'Later']);
  });

  it('creates boards with a normalised colour and keeps archived when only renaming', async () => {
    const { deck } = setup();
    const board = await deck.createBoard({ title: 'New', color: '#ff9500' });
    expect(board.color).toBe('FF9500');
    await deck.updateBoard(board.id, { archived: true });
    const renamed = await deck.updateBoard(board.id, { title: 'Renamed' });
    expect(renamed).toMatchObject({ title: 'Renamed', color: 'FF9500', archived: true });
    expect(renamed.labels).toHaveLength(4);
    await deck.deleteBoard(board.id);
    expect((await deck.listBoards()).map((b) => b.id)).not.toContain(board.id);
  });
});

describe('card update = re-GET, then full PUT', () => {
  it('reads the card first and PUTs every field to the stack the card is in now', async () => {
    const fresh = { ...card };
    const { client, calls } = recorded(fresh, { ...fresh, title: 'New title', owner: 'alice', labels: undefined, lastModified: fresh.lastModified + 1 });
    const result = await client.updateCard({ boardId: 45, stackId: 70, cardId: 501 }, { title: 'New title' }, { lastModified: fresh.lastModified, etag: fresh.ETag });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET https://cloud.test/index.php/apps/deck/api/v1.0/boards/45/stacks/70/cards/501',
      'PUT https://cloud.test/index.php/apps/deck/api/v1.0/boards/45/stacks/71/cards/501',
    ]);
    expect(calls[1].body).toEqual({
      title: 'New title', type: 'plain', owner: 'alice', description: card.description, order: 4,
      duedate: '2026-03-01T09:00:00.000Z', startdate: '2026-02-27T07:00:00.000Z', done: '2026-03-02T08:15:00.000Z',
    });
    expect(result).toMatchObject({ title: 'New title', changedOnServer: false, labels: [{ id: 193 }], ownerUid: 'alice' });
  });

  it('flags a card that changed on the server since the edit was based on it, and still writes', async () => {
    const { client, calls } = recorded(card, card);
    const result = await client.updateCard({ boardId: 45, stackId: 71, cardId: 501 }, { description: 'x' }, { lastModified: card.lastModified - 5 });
    expect(result.changedOnServer).toBe(true);
    expect(calls[1].method).toBe('PUT');
  });

  it('keeps description, due and done through edits of other fields (memory server wipes omitted fields)', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'Card' });
    await deck.updateCard(ref(id), { description: '# Notes', duedate: '2026-03-01T09:00:00.000Z' });
    await deck.setDone(ref(id), true);
    await deck.updateCard(ref(id), { title: 'Renamed' });
    await deck.updateCard(ref(id), { duedate: '2026-03-05' });
    expect(await deck.getCard(ref(id))).toMatchObject({
      title: 'Renamed', description: '# Notes', duedate: '2026-03-05', done: NOW.toISOString(),
    });
    expect(server.card(id)!.duedate).toBe(`${toDeckDate('2026-03-05').slice(0, 19)}+00:00`);
  });

  it('keeps a start date set elsewhere and the card order', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'Card', order: 7, startdate: '2026-02-01T08:00:00+00:00' });
    await deck.updateCard(ref(id), { title: 'x' });
    expect(server.card(id)).toMatchObject({ order: 7, startdate: '2026-02-01T08:00:00+00:00' });
  });

  it('applies the patch on top of changes made elsewhere and reports them', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'Mine', description: 'old' });
    const base = await deck.getCard(ref(id));
    server.tamper(id, { title: 'Theirs' });
    const result = await deck.updateCard(ref(id), { description: 'new' }, base);
    expect(result).toMatchObject({ title: 'Theirs', description: 'new', changedOnServer: true });
    const again = await deck.updateCard(ref(id), { description: 'newer' }, result);
    expect(again.changedOnServer).toBe(false);
  });

  it('clears the due date with null', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'Card', duedate: '2026-03-01T09:00:00+00:00' });
    expect((await deck.updateCard(ref(id), { duedate: null })).duedate).toBeNull();
  });
});

describe('done, archive, delete', () => {
  it('done is a timestamp set via PUT; completing again keeps the first timestamp', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'Card', done: '2026-12-01T10:00:00+00:00' });
    expect((await deck.setDone(ref(id), true)).done).toBe('2026-12-01T10:00:00.000Z');
    expect((await deck.setDone(ref(id), false)).done).toBeNull();
    expect((await deck.setDone(ref(id), true)).done).toBe(NOW.toISOString());
  });

  it('archives and unarchives with the dedicated endpoints; delete removes the card', async () => {
    const { deck, server, boardId, todo, ref } = setup();
    const a = server.addCard(todo, { title: 'a' });
    const b = server.addCard(todo, { title: 'b' });
    expect((await deck.setArchived(ref(a), true)).archived).toBe(true);
    expect((await deck.listStacks(boardId))[0].cards.map((c) => c.title)).toEqual(['b']);
    expect((await deck.getCard(ref(a))).archived).toBe(true);
    await deck.setArchived(ref(a), false);
    await deck.deleteCard(ref(b));
    expect((await deck.listStacks(boardId))[0].cards.map((c) => c.title)).toEqual(['a']);
    expect(server.calls).toContain(`PUT /boards/${boardId}/stacks/${todo}/cards/${a}/archive`);
  });
});

describe('moveCard', () => {
  function cards() {
    const ctx = setup();
    const t = ['t1', 't2', 't3'].map((title, order) => ctx.server.addCard(ctx.todo, { title, order }));
    const u = ['u1', 'u2'].map((title, order) => ctx.server.addCard(ctx.doing, { title, order }));
    const titles = async () =>
      (await ctx.deck.listStacks(ctx.boardId)).map((s) => s.cards.map((c) => c.title).join(' ')).join(' | ');
    return { ...ctx, t, u, titles };
  }

  it('moves within a stack and across stacks to the given index (OCS reorder, body stackId)', async () => {
    const { deck, todo, doing, t, ref, titles, server } = cards();
    await deck.moveCard(ref(t[2]), { stackId: todo, order: 0 });
    expect(await titles()).toBe('t3 t1 t2 | u1 u2');
    await deck.moveCard(ref(t[0]), { stackId: doing, order: 2 });
    expect(await titles()).toBe('t3 t2 | u1 u2 t1');
    expect(server.calls.filter((c) => c.includes('reorder'))).toEqual([
      `PUT ocs:/apps/deck/api/v1.0/cards/${t[2]}/reorder`,
      `PUT ocs:/apps/deck/api/v1.0/cards/${t[0]}/reorder`,
    ]);
  });

  it('falls back to the REST reorder with the destination stack in the URL when OCS has no such route', async () => {
    const { deck, boardId, doing, t, ref, titles, server } = cards();
    server.failNext(404, { path: /^\/apps\/deck\/api\/v1\.0\/cards\/\d+\/reorder$/ });
    await deck.moveCard(ref(t[1]), { stackId: doing, order: 0 });
    expect(await titles()).toBe('t1 t3 | t2 u1 u2');
    expect(server.calls.at(-2)).toBe(`PUT /boards/${boardId}/stacks/${doing}/cards/${t[1]}/reorder`);
  });

  it('does not fall back on other errors', async () => {
    const { deck, doing, t, ref, server } = cards();
    server.failNext(500, { path: /reorder$/ });
    await expect(deck.moveCard(ref(t[1]), { stackId: doing, order: 0 })).rejects.toMatchObject({ status: 500 });
  });
});

describe('labels', () => {
  it('assigns only when not yet assigned (Deck would duplicate) and removes', async () => {
    const { deck, server, boardId, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'c' });
    const [label] = server.board(boardId)!.labels;
    await deck.assignLabel(ref(id), label.id);
    await deck.assignLabel(ref(id), label.id);
    expect(server.card(id)!.labelIds).toEqual([label.id]);
    expect(server.calls.filter((c) => c.endsWith('/assignLabel'))).toHaveLength(1);
    await deck.removeLabel(ref(id), label.id);
    expect(server.card(id)!.labelIds).toEqual([]);
  });

  it('creates, updates (partial patch) and deletes board labels', async () => {
    const { deck, boardId } = setup();
    const label = await deck.createLabel(boardId, { title: 'Urgent', color: '#f00' });
    expect(label).toMatchObject({ title: 'Urgent', color: 'FF0000' });
    expect(await deck.updateLabel(boardId, label.id, { title: 'Very urgent' })).toMatchObject({ title: 'Very urgent', color: 'FF0000' });
    expect(await deck.updateLabel(boardId, label.id, { color: '00ff00' })).toMatchObject({ title: 'Very urgent', color: '00FF00' });
    await deck.deleteLabel(boardId, label.id);
    expect((await deck.listBoards())[0].labels.map((l) => l.id)).not.toContain(label.id);
  });
});

describe('stacks', () => {
  it('creates, renames (keeping order), reorders (keeping title) and deletes', async () => {
    const { deck, boardId } = setup();
    const stack = await deck.createStack(boardId, 'Later', 5);
    expect(stack).toMatchObject({ title: 'Later', order: 5, cards: [] });
    expect(await deck.updateStack(boardId, stack.id, { title: 'Someday' })).toMatchObject({ title: 'Someday', order: 5 });
    expect(await deck.updateStack(boardId, stack.id, { order: -1 })).toMatchObject({ title: 'Someday', order: -1 });
    expect((await deck.listStacks(boardId)).map((s) => s.title)).toEqual(['Someday', 'To do', 'Doing']);
    await deck.deleteStack(boardId, stack.id);
    expect((await deck.listStacks(boardId)).map((s) => s.title)).toEqual(['To do', 'Doing']);
  });
});

describe('cards', () => {
  it('creates a card with description and a date-only due', async () => {
    const { deck, boardId, todo, server } = setup();
    const created = await deck.createCard(boardId, todo, { title: 'New', order: 3, description: '- [ ] a', duedate: '2026-12-24' });
    expect(created).toMatchObject({ title: 'New', order: 3, description: '- [ ] a', duedate: '2026-12-24', stackId: todo, ownerUid: 'alice' });
    expect(server.card(created.id)!.duedate).toBe(`${toDeckDate('2026-12-24').slice(0, 19)}+00:00`);
  });
});

describe('comments', () => {
  it('pages through all comments (newest first) and marks own ones', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'c' });
    for (let i = 0; i < 120; i++) server.addComment(id, { message: `m${i}`, actorId: i % 2 ? 'bob' : 'alice', actorDisplayName: i % 2 ? 'Bob' : undefined });
    const comments = await deck.listComments(ref(id));
    expect(comments).toHaveLength(120);
    expect(comments[0]).toMatchObject({ message: 'm119', authorId: 'bob', authorDisplayName: 'Bob', isOwn: false });
    expect(comments[1]).toMatchObject({ message: 'm118', isOwn: true });
    const pages = server.calls.filter((c) => c.includes('/comments?'));
    expect(pages).toEqual([0, 50, 100].map((o) => `GET ocs:/apps/deck/api/v1.0/cards/${id}/comments?limit=50&offset=${o}`));
  });

  it('creates, edits and deletes comments', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'c' });
    const created = await deck.createComment(ref(id), 'Hello **world**');
    expect(created).toMatchObject({ message: 'Hello **world**', authorId: 'alice', isOwn: true, created: NOW.toISOString() });
    expect((await deck.updateComment(ref(id), created.id, 'Edited')).message).toBe('Edited');
    await deck.deleteComment(ref(id), created.id);
    expect(await deck.listComments(ref(id))).toEqual([]);
  });

  it('still lists comments when the user id cannot be read', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'c' });
    server.addComment(id, { message: 'x' });
    server.failNext(500, { path: /^\/cloud\/user$/ });
    expect((await deck.listComments(ref(id)))[0].isOwn).toBeUndefined();
  });
});

describe('listUpcomingCards', () => {
  it('flattens the overview buckets without "nodue" and maps board id and title', async () => {
    const { client, calls } = recorded(upcoming);
    const cards = await client.listUpcomingCards();
    expect(calls[0].url).toBe('https://cloud.test/ocs/v2.php/apps/deck/api/v1.0/overview/upcoming');
    expect(cards.map((c) => [c.id, c.boardId, c.boardTitle, c.duedate, c.stackId])).toEqual([
      [601, 45, 'Board A', '2026-12-10T09:00:00.000Z', 81],
      [602, 46, 'Board B', '2026-12-15T16:00:00.000Z', 82],
      [603, 45, 'Board A', '2027-02-01T09:00:00.000Z', 81],
    ]);
  });

  it('falls back to boards + stacks (N+1) when the overview fails, with the same selection', async () => {
    const { deck, server, boardId, todo, doing } = setup();
    server.addCard(todo, { title: 'due', duedate: '2026-12-16T09:00:00+00:00' });
    server.addCard(doing, { title: 'overdue', duedate: '2026-12-01T09:00:00+00:00' });
    server.addCard(todo, { title: 'none' });
    server.addCard(todo, { title: 'done', duedate: '2026-12-16T09:00:00+00:00', done: '2026-12-15T09:00:00+00:00' });
    const archivedBoard = server.addBoard({ title: 'Old', color: '000000', archived: true });
    server.addCard(server.addStack(archivedBoard, { title: 's', order: 0 }), { title: 'old', duedate: '2026-12-16T09:00:00+00:00' });
    const viaOverview = (await deck.listUpcomingCards()).map((c) => c.title).sort();
    server.failNext(500, { path: /overview\/upcoming$/ });
    const viaFallback = await deck.listUpcomingCards();
    expect(viaFallback.map((c) => c.title).sort()).toEqual(viaOverview);
    expect(viaOverview).toEqual(['due', 'overdue']);
    expect(viaFallback[0]).toMatchObject({ boardId, boardTitle: 'Board' });
    expect(server.calls.slice(-3)).toEqual(['GET ocs:/apps/deck/api/v1.0/overview/upcoming', 'GET /boards?details=true', `GET /boards/${boardId}/stacks`]);
  });

  it('does not fall back when signed out or offline', async () => {
    const { deck, server } = setup();
    server.failNext(401, { path: /overview/ });
    await expect(deck.listUpcomingCards()).rejects.toBeInstanceOf(AuthError);
    server.failNext('offline', { path: /overview/ });
    await expect(deck.listUpcomingCards()).rejects.toThrow(/reach/);
    expect(server.calls.filter((c) => c.startsWith('GET /boards'))).toEqual([]);
  });
});

it('MemoryDeckStore is a DeckClient over the memory server', () => {
  expect(new MemoryDeckStore()).toBeInstanceOf(DeckClient);
});

it('serializes competing label writes including intervening removals', async () => {
  const { deck, server, boardId, todo, ref } = setup();
  const id = server.addCard(todo, { title: 'c' });
  const [label] = server.board(boardId)!.labels;
  const add = () => deck.assignLabel(ref(id), label.id);
  const remove = () => deck.removeLabel(ref(id), label.id);
  await Promise.all([add(), add()]);
  expect(server.card(id)!.labelIds).toEqual([label.id]);
  await Promise.all([remove(), add(), remove()]);
  expect(server.calls.filter(call => call.endsWith('/assignLabel'))).toHaveLength(2);
  expect(server.card(id)!.labelIds).toEqual([]);
});

it('filters personal assignments on fallback and reports missing identity', async () => {
  const client = (id?: string) => new DeckClient(async ({ path }) => {
    if (path.endsWith('/upcoming')) throw new Error('unavailable');
    if (path === '/cloud/user') return { id };
    if (path === '/boards?details=true') return [{ id: 1, labels: [], title: 'shared' }];
    return [{ id: 2, cards: [[], ['me'], ['me', 'other'], ['other']].map((users, i) => ({
      ...card, id: i + 1, done: null, duedate: NOW.toISOString(),
      assignedUsers: users.map(uid => ({ participant: { uid } })),
    })) }];
  });
  expect((await client('me').listUpcomingCards()).map(c => c.id)).toEqual([1, 2, 3]);
  await expect(client().listUpcomingCards()).rejects.toThrow(/user/i);
  await expect(client('me').listOverviewCards()).rejects.toThrow('unavailable');
});
