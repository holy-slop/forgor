import { DeckClient, createDeckClient, writeCardFields } from '../client';
import { toDeckDate } from '../dates';
import { gatedDeckServer } from './helpers/gates';
import { MemoryDeckStore } from '../memoryStore';
import type { CardRef } from '../types';
import card from './fixtures/card.json';

const NOW = new Date('2026-12-15T12:00:00Z');

function setup() {
  const server = gatedDeckServer({ user: { uid: 'alice', displayName: 'Alice Example' }, now: () => NOW });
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

  it('getBoard reads one board with its tags, also an archived one; a deleted one is refused', async () => {
    const { deck, server, boardId } = setup();
    const start = server.calls.length;
    expect(await deck.getBoard(boardId)).toMatchObject({ id: boardId, title: 'Board', archived: false, labels: expect.any(Array) });
    expect((await deck.getBoard(boardId)).labels).toHaveLength(4);
    expect(server.calls.slice(start)).toEqual([`GET /boards/${boardId}`, `GET /boards/${boardId}`]);
    const archived = server.addBoard({ title: 'Old', color: '000000', archived: true });
    expect(await deck.getBoard(archived)).toMatchObject({ archived: true });
    await deck.deleteBoard(archived);
    await expect(deck.getBoard(archived)).rejects.toMatchObject({ status: expect.any(Number) });
  });

  it('getBoard without labels takes them from the board listing (and logs it)', async () => {
    const calls: string[] = [];
    const log = jest.fn();
    const fetchImpl = (async (url: string) => {
      calls.push(url.replace(/^.*\/api\/v1\.0/, ''));
      return Response.json(url.endsWith('/boards/9')
        ? { id: 9, title: 'B', color: '000000', archived: false }
        : [{ id: 9, title: 'B', color: '000000', archived: false, labels: [{ id: 3, title: 'T', color: 'FF0000' }] }]);
    }) as unknown as typeof fetch;
    const client = createDeckClient({ server: 'https://cloud.test', loginName: 'alice', appPassword: 'pw' }, fetchImpl, { log });
    expect((await client.getBoard(9)).labels).toEqual([{ id: 3, title: 'T', color: 'FF0000' }]);
    expect(calls).toEqual(['/boards/9', '/boards?details=true']);
    expect(log).toHaveBeenCalledWith('Deck board read without labels: took them from the board list');
  });

  it('getBoard treats a board the server returns deleted (deletedAt) as gone', async () => {
    const { client } = recorded({ id: 9, title: 'B', color: '000000', archived: false, deletedAt: 1700000000, labels: [] });
    await expect(client.getBoard(9)).rejects.toMatchObject({ status: 404 });
  });

  it('updateBoard given the board as just read writes without reading again (the rest sent as read)', async () => {
    const { deck, server, boardId } = setup();
    const current = await deck.getBoard(boardId);
    const start = server.calls.length;
    expect(await deck.updateBoard(boardId, { title: 'T' }, current)).toMatchObject({ title: 'T', color: '0082C9', archived: false });
    expect(server.calls.slice(start)).toEqual([`PUT /boards/${boardId}`]);
  });
});

describe('card update = read, then one full PUT over the read', () => {
  it('reads the card (where it is now), then PUTs every field there without a second read', async () => {
    const fresh = { ...card };
    const { client, calls } = recorded(fresh, { ...fresh, title: 'New title', owner: 'alice', labels: undefined, lastModified: fresh.lastModified + 1 });
    const read = await client.readCard({ boardId: 45, stackId: 70, cardId: 501 });
    expect(read.ref).toEqual({ boardId: 45, stackId: 71, cardId: 501 });
    const result = await client.updateCard(read, { ...read.card, title: 'New title' });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET https://cloud.test/index.php/apps/deck/api/v1.0/boards/45/stacks/70/cards/501',
      'PUT https://cloud.test/index.php/apps/deck/api/v1.0/boards/45/stacks/71/cards/501',
    ]);
    expect(calls[1].body).toEqual({
      title: 'New title', type: 'plain', owner: 'alice', description: card.description, order: 4,
      duedate: '2026-03-01T09:00:00.000Z', startdate: '2026-02-27T07:00:00.000Z', done: '2026-03-02T08:15:00.000Z',
    });
    expect(result).toMatchObject({ title: 'New title', labels: [{ id: 193 }], ownerUid: 'alice' });
  });

  it('keeps description, due and done through edits of other fields (memory server wipes omitted fields)', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'Card' });
    await writeCardFields(deck, ref(id), { description: '# Notes', duedate: '2026-03-01T09:00:00.000Z' });
    await deck.setDone(ref(id), true);
    await writeCardFields(deck, ref(id), { title: 'Renamed' });
    await writeCardFields(deck, ref(id), { duedate: '2026-03-05' });
    expect(await deck.getCard(ref(id))).toMatchObject({
      title: 'Renamed', description: '# Notes', duedate: '2026-03-05', done: NOW.toISOString(),
    });
    expect(server.card(id)!.duedate).toBe(`${toDeckDate('2026-03-05').slice(0, 19)}+00:00`);
  });

  it('keeps a start date set elsewhere and the card order', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'Card', order: 7, startdate: '2026-02-01T08:00:00+00:00' });
    await writeCardFields(deck, ref(id), { title: 'x' });
    expect(server.card(id)).toMatchObject({ order: 7, startdate: '2026-02-01T08:00:00+00:00' });
  });

  it('sends an unchanged field as read, also a due the app shows as a day (local 23:59:30)', async () => {
    const { deck, server, todo, ref } = setup();
    const due = new Date(2026, 2, 5, 23, 59, 30).toISOString();
    const id = server.addCard(todo, { title: 'Card', duedate: due });
    expect((await deck.readCard(ref(id))).card.duedate).toBe('2026-03-05');
    await writeCardFields(deck, ref(id), { title: 'x' });
    expect(Date.parse(server.card(id)!.duedate!)).toBe(Date.parse(due));
  });

  it('updateCard itself reads nothing', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'Card' });
    const read = await deck.readCard(ref(id));
    const start = server.calls.length;
    await deck.updateCard(read, { ...read.card, description: 'new' });
    expect(server.calls.slice(start)).toEqual([`PUT /boards/${ref(id).boardId}/stacks/${todo}/cards/${id}`]);
  });

  it('a deleted card is a 404', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'Card' });
    await deck.deleteCard(ref(id));
    await expect(deck.getCard(ref(id))).rejects.toMatchObject({ status: 404 });
    await expect(deck.readCard(ref(id))).rejects.toMatchObject({ status: 404 });
  });

  it('clears the due date with null', async () => {
    const { deck, server, todo, ref } = setup();
    const id = server.addCard(todo, { title: 'Card', duedate: '2026-03-01T09:00:00+00:00' });
    expect((await writeCardFields(deck, ref(id), { duedate: null })).duedate).toBeNull();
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
    server.gate.fail({ path: /^\/apps\/deck\/api\/v1\.0\/cards\/\d+\/reorder$/ }, 404);
    await deck.moveCard(ref(t[1]), { stackId: doing, order: 0 });
    expect(await titles()).toBe('t1 t3 | t2 u1 u2');
    expect(server.calls.at(-2)).toBe(`PUT /boards/${boardId}/stacks/${doing}/cards/${t[1]}/reorder`);
  });

  it('does not fall back on other errors', async () => {
    const { deck, doing, t, ref, server } = cards();
    server.gate.fail({ path: /reorder$/ }, 500);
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

  it.each(['', null])('creates a label that has no colour (%j) as a grey one, which Deck needs', async (color) => {
    const { deck, boardId } = setup();
    expect(await deck.createLabel(boardId, { title: 'errand', color: color as string })).toMatchObject({ title: 'errand', color: '8E8E93' });
  });

  it('updateLabel given the label as just read writes without reading again (the rest sent as read)', async () => {
    const { deck, server, boardId } = setup();
    const label = await deck.createLabel(boardId, { title: 'Urgent', color: '#f00' });
    const start = server.calls.length;
    expect(await deck.updateLabel(boardId, label.id, { title: 'U' }, label)).toMatchObject({ title: 'U', color: 'FF0000' });
    expect(server.calls.slice(start)).toEqual([`PUT /boards/${boardId}/labels/${label.id}`]);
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
    server.gate.fail({ path: /^\/cloud\/user$/ }, 500);
    expect((await deck.listComments(ref(id)))[0].isOwn).toBeUndefined();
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

describe('listLosses: what deleting the board would delete that Forgor doesn’t show', () => {
  // Deck 1.19 (StackService): the active cards carry the count of their files and the people; the archived listing only archived cards.
  const active = { id: 1, title: 'A', attachmentCount: 0, assignedUsers: [], startdate: null };

  const board = { id: 5, title: 'Plans', owner: { uid: 'me', primaryKey: 'me', type: 0 }, acl: [] as unknown };
  const path = (c: { url: string }) => c.url.replace(/^.*\/(?:api\/v1\.\d|ocs\/v2\.php)/, '').replace(/\?.*/, '');

  it('counts archived cards, attachments of every card, and people and start dates of the active ones', async () => {
    const { client, calls } = recorded(
      board,
      [{ id: 1, cards: [active, { ...active, id: 2, attachmentCount: 2, assignedUsers: [{ id: 9, participant: { uid: 'alex' }, type: 0 }], startdate: '2026-03-01T09:00:00+00:00' }] }, { id: 2 }],
      [{ id: 1, cards: [{ id: 3, title: 'Old', archived: true, attachmentCount: 2, assignedUsers: null }] }, { id: 2, cards: [] }],
    );
    expect(await client.listLosses(5)).toEqual(['archived:3', 'attachment:3:1', 'attachment:3:2', 'attachment:2:1', 'attachment:2:2', 'person:2:0:alex', 'start:2']);
    expect(calls.map(path)).toEqual(['/boards/5', '/boards/5/stacks', '/boards/5/stacks/archived']);
  });

  it('a person and a group of the same name are two', async () => {
    const both = [{ id: 9, participant: { uid: 'design', primaryKey: 'design' }, type: 0 }, { id: 10, participant: { uid: 'design', primaryKey: 'design' }, type: 1 }];
    const { client } = recorded(board, [{ id: 1, cards: [{ ...active, assignedUsers: both }] }], []);
    expect(await client.listLosses(5)).toEqual(['person:1:0:design', 'person:1:1:design']);
  });

  it('who the board is shared with, without the user, and its owner when that is someone else', async () => {
    const acl = [
      { id: 1, type: 0, participant: { uid: 'alex', primaryKey: 'alex' } }, { id: 2, type: 1, participant: 'design' },
      { id: 3, type: 0, participant: { uid: 'me', primaryKey: 'me' } }, { id: 4, type: 7, participant: null },
    ];
    const mine = recorded({ ...board, acl }, { ocs: { data: { id: 'me' } } }, [], []);
    expect(await mine.client.listLosses(5)).toEqual(['share:0:alex', 'share:1:design', 'share:7:#4']);
    const theirs = recorded({ ...board, owner: { uid: 'sam', primaryKey: 'sam' }, acl }, { ocs: { data: { id: 'me' } } }, [], []);
    expect(await theirs.client.listLosses(5)).toEqual(['share:0:sam', 'share:0:alex', 'share:1:design', 'share:7:#4']);
  });

  it('a shared board while the user’s own name can’t be read throws: who else would lose it isn’t known', async () => {
    const { client } = recorded({ ...board, acl: [{ id: 1, type: 0, participant: 'alex' }] }, { ocs: { data: null } }, [], []);
    await expect(client.listLosses(5)).rejects.toThrow('Unexpected response');
  });

  it.each([
    ['no list of columns', board, [], { message: 'x' }],
    ['cards that aren’t a list', board, [{ id: 1, cards: 'x' }], []],
    ['a card without its count of files', board, [{ id: 1, cards: [{ ...active, attachmentCount: undefined }] }], []],
    ['an archived card without its count of files', board, [], [{ id: 1, cards: [{ id: 3, title: 'Old', archived: true }] }]],
    ['a card without its people', board, [{ id: 1, cards: [{ ...active, assignedUsers: null }] }], []],
    ['a board without its shares', { ...board, acl: null }, [], []],
  ])('an answer that doesn’t say (%s) throws rather than counting nothing', async (_name, shown, stacks, archived) => {
    await expect(recorded(shown, stacks, archived).client.listLosses(5)).rejects.toThrow('Unexpected response');
  });
});
