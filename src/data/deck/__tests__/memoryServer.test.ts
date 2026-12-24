import { HttpError } from '../../errors';
import { gatedDeckServer } from './helpers/gates';
import type { RawBoard, RawCard, RawComment, RawStack } from '../raw';

/** The memory server answers the same requests as Deck 1.19.3 with the behaviour R4 measured (R3 Part E). */
function setup() {
  const server = gatedDeckServer({ user: { uid: 'alice', displayName: 'Alice Example' }, now: () => new Date('2026-12-15T12:00:00Z') });
  const boardId = server.addBoard({ title: 'Board', color: '0082C9' });
  const s1 = server.addStack(boardId, { title: 'To do', order: 0 });
  const s2 = server.addStack(boardId, { title: 'Doing', order: 1 });
  const send = server.transport;
  return { server, boardId, s1, s2, send };
}

const cardPath = (b: number, s: number, c: number) => `/boards/${b}/stacks/${s}/cards/${c}`;

async function status(p: Promise<unknown>): Promise<number> {
  try {
    await p;
    return 200;
  } catch (err) {
    return err instanceof HttpError ? err.status : -1;
  }
}

describe('boards and labels', () => {
  it('creates a board with the four default labels and lists labels only with details', async () => {
    const { send } = setup();
    const created = (await send({ api: 'rest', method: 'POST', path: '/boards', body: { title: 'New', color: 'ff0000' } })) as RawBoard;
    expect(created.labels?.map((l) => l.color)).toEqual(['31CC7C', '317CCC', 'FF7A66', 'F1DB50']);
    const plain = (await send({ api: 'rest', method: 'GET', path: '/boards' })) as RawBoard[];
    expect(plain.find((b) => b.id === created.id)?.labels).toBeUndefined();
    const detailed = (await send({ api: 'rest', method: 'GET', path: '/boards?details=true' })) as RawBoard[];
    expect(detailed.find((b) => b.id === created.id)?.labels).toHaveLength(4);
  });

  it('PUT board needs title and color; omitting archived un-archives', async () => {
    const { send, boardId } = setup();
    expect(await status(send({ api: 'rest', method: 'PUT', path: `/boards/${boardId}`, body: { title: 'x' } }))).toBe(400);
    await send({ api: 'rest', method: 'PUT', path: `/boards/${boardId}`, body: { title: 'B', color: '000000', archived: true } });
    const unarchived = (await send({ api: 'rest', method: 'PUT', path: `/boards/${boardId}`, body: { title: 'B', color: '000000' } })) as RawBoard;
    expect(unarchived.archived).toBe(false);
  });

  it('label titles are unique per board and colours must be hex without #', async () => {
    const { send, boardId } = setup();
    const path = `/boards/${boardId}/labels`;
    await send({ api: 'rest', method: 'POST', path, body: { title: 'Urgent', color: 'FF0000' } });
    expect(await status(send({ api: 'rest', method: 'POST', path, body: { title: 'Urgent', color: '00FF00' } }))).toBe(400);
    expect(await status(send({ api: 'rest', method: 'POST', path, body: { title: 'Other', color: '#00FF00' } }))).toBe(400);
  });

  it('a shared board without MANAGE says so and refuses label, stack and board changes with 403', async () => {
    const { server, send } = setup();
    const shared = server.addBoard({ title: 'Shared', color: '0082C9', canManage: false, labels: [{ title: 'Work', color: 'FF0000' }] });
    const [label] = server.board(shared)!.labels;
    const stack = server.addStack(shared, { title: 'To do', order: 0 });
    const card = server.addCard(stack, { title: 'c' });
    const listed = (await send({ api: 'rest', method: 'GET', path: '/boards?details=true' })) as (RawBoard & { permissions: Record<string, boolean> })[];
    expect(listed.find((b) => b.id === shared)!.permissions).toEqual({
      PERMISSION_READ: true, PERMISSION_EDIT: true, PERMISSION_MANAGE: false, PERMISSION_SHARE: false,
    });
    expect(listed.find((b) => b.id !== shared)!.permissions.PERMISSION_MANAGE).toBe(true);
    const labelPath = `/boards/${shared}/labels/${label.id}`;
    expect(await status(send({ api: 'rest', method: 'PUT', path: labelPath, body: { title: 'Job', color: 'FF0000' } }))).toBe(403);
    expect(await status(send({ api: 'rest', method: 'DELETE', path: labelPath }))).toBe(403);
    expect(await status(send({ api: 'rest', method: 'POST', path: `/boards/${shared}/labels`, body: { title: 'X', color: 'FF0000' } }))).toBe(403);
    expect(await status(send({ api: 'rest', method: 'POST', path: `/boards/${shared}/stacks`, body: { title: 'X', order: 1 } }))).toBe(403);
    expect(await status(send({ api: 'rest', method: 'PUT', path: `/boards/${shared}`, body: { title: 'X', color: '000000' } }))).toBe(403);
    expect(await status(send({ api: 'rest', method: 'DELETE', path: `/boards/${shared}` }))).toBe(403);
    expect(server.board(shared)!.labels.map((l) => l.title)).toEqual(['Work']);
    // Cards need only EDIT.
    expect(await status(send({ api: 'rest', method: 'PUT', path: `${cardPath(shared, stack, card)}/assignLabel`, body: { labelId: label.id } }))).toBe(200);
  });

  it('unknown ids answer 403 like Deck', async () => {
    const { send } = setup();
    expect(await status(send({ api: 'rest', method: 'GET', path: '/boards/999' }))).toBe(403);
    expect(await status(send({ api: 'rest', method: 'GET', path: cardPath(1, 1, 999) }))).toBe(403);
  });
});

describe('stacks', () => {
  it('lists live stacks in order; an empty stack has no cards key; archived cards are left out', async () => {
    const { send, server, boardId, s1, s2 } = setup();
    server.addCard(s2, { title: 'a' });
    server.addCard(s2, { title: 'archived', archived: true });
    const gone = server.addStack(boardId, { title: 'gone', order: 2 });
    await send({ api: 'rest', method: 'DELETE', path: `/boards/${boardId}/stacks/${gone}` });
    const stacks = (await send({ api: 'rest', method: 'GET', path: `/boards/${boardId}/stacks` })) as RawStack[];
    expect(stacks.map((s) => s.id)).toEqual([s1, s2]);
    expect(stacks[0]).not.toHaveProperty('cards');
    expect(stacks[1].cards?.map((c) => c.title)).toEqual(['a']);
  });

  it('PUT stack needs both title and order', async () => {
    const { send, boardId, s1 } = setup();
    expect(await status(send({ api: 'rest', method: 'PUT', path: `/boards/${boardId}/stacks/${s1}`, body: { order: 3 } }))).toBe(400);
  });
});

describe('card PUT is a full overwrite (E.3)', () => {
  async function fullCard() {
    const ctx = setup();
    const id = ctx.server.addCard(ctx.s1, {
      title: 'T', description: 'DESC', order: 5,
      duedate: '2026-03-01T09:00:00+00:00', startdate: '2026-02-01T09:00:00+00:00', done: '2026-03-02T09:00:00+00:00',
    });
    const full = { title: 'T', type: 'plain', owner: 'alice', description: 'DESC', order: 5,
      duedate: '2026-03-01T09:00:00Z', startdate: '2026-02-01T09:00:00Z', done: '2026-03-02T09:00:00Z' };
    return { ...ctx, id, full };
  }

  it.each([
    ['done', 'done', null],
    ['order', 'order', 0],
    ['duedate', 'duedate', null],
    ['description', 'description', ''],
    ['startdate', 'startdate', null],
  ] as const)('omitting %s wipes it', async (omit, key, wiped) => {
    const { send, boardId, s1, id, full } = await fullCard();
    const body: Record<string, unknown> = { ...full };
    delete body[omit];
    await send({ api: 'rest', method: 'PUT', path: cardPath(boardId, s1, id), body });
    const read = (await send({ api: 'rest', method: 'GET', path: cardPath(boardId, s1, id) })) as RawCard;
    expect(read[key]).toEqual(wiped);
  });

  it('the full body keeps everything, archived is kept when omitted, owner is required', async () => {
    const { send, boardId, s1, id, full } = await fullCard();
    await send({ api: 'rest', method: 'PUT', path: cardPath(boardId, s1, id), body: full });
    const read = (await send({ api: 'rest', method: 'GET', path: cardPath(boardId, s1, id) })) as RawCard;
    expect(read).toMatchObject({ description: 'DESC', order: 5, duedate: '2026-03-01T09:00:00+00:00', done: '2026-03-02T09:00:00+00:00', archived: false });
    const { owner, ...noOwner } = full;
    expect(owner).toBe('alice');
    expect(await status(send({ api: 'rest', method: 'PUT', path: cardPath(boardId, s1, id), body: noOwner }))).toBe(400);
  });

  it('stores the digits of an offset and drops the offset (E.5)', async () => {
    const { send, boardId, s1, id, full } = await fullCard();
    await send({ api: 'rest', method: 'PUT', path: cardPath(boardId, s1, id), body: { ...full, duedate: '2026-03-01T10:00:00+01:00' } });
    const read = (await send({ api: 'rest', method: 'GET', path: cardPath(boardId, s1, id) })) as RawCard;
    expect(read.duedate).toBe('2026-03-01T10:00:00+00:00');
  });

  it('the URL stack of a PUT becomes the card stack, and every write bumps lastModified', async () => {
    const { send, boardId, s2, id, full } = await fullCard();
    const before = (await send({ api: 'rest', method: 'GET', path: cardPath(boardId, s2, id) })) as RawCard;
    const after = (await send({ api: 'rest', method: 'PUT', path: cardPath(boardId, s2, id), body: full })) as RawCard;
    expect(after.stackId).toBe(s2);
    expect(after.lastModified).toBeGreaterThan(before.lastModified);
    expect(after.ETag).not.toBe(before.ETag);
  });
});

describe('reorder (E.4)', () => {
  function fourAndThree() {
    const ctx = setup();
    const t = [0, 1, 2, 3].map((o) => ctx.server.addCard(ctx.s1, { title: `t${o + 1}`, order: o }));
    const u = [0, 1, 2].map((o) => ctx.server.addCard(ctx.s2, { title: `u${o + 1}`, order: o }));
    const titles = async (stackId: number) => {
      const stacks = (await ctx.send({ api: 'rest', method: 'GET', path: `/boards/${ctx.boardId}/stacks` })) as RawStack[];
      return (stacks.find((s) => s.id === stackId)?.cards ?? []).map((c) => `${c.title}:${c.order}`).join(' ');
    };
    return { ...ctx, t, u, titles };
  }

  it('REST reorder within a stack renumbers it', async () => {
    const { send, boardId, s1, t, titles } = fourAndThree();
    await send({ api: 'rest', method: 'PUT', path: `${cardPath(boardId, s1, t[3])}/reorder`, body: { order: 0 } });
    expect(await titles(s1)).toBe('t4:0 t1:1 t2:2 t3:3');
  });

  it('REST reorder ignores a body stackId: the URL stack is the target', async () => {
    const { send, boardId, s1, s2, t, titles } = fourAndThree();
    await send({ api: 'rest', method: 'PUT', path: `${cardPath(boardId, s1, t[2])}/reorder`, body: { order: 2, stackId: s2 } });
    expect(await titles(s1)).toBe('t1:0 t2:1 t3:2 t4:3');
    await send({ api: 'rest', method: 'PUT', path: `${cardPath(boardId, s2, t[2])}/reorder`, body: { order: 0 } });
    expect(await titles(s2)).toBe('t3:0 u1:1 u2:2 u3:3');
    expect(await titles(s1)).toBe('t1:0 t2:1 t4:3');
  });

  it('OCS reorder honours the body stackId and needs both fields', async () => {
    const { send, s2, t, titles } = fourAndThree();
    await send({ api: 'ocs', method: 'PUT', path: `/apps/deck/api/v1.0/cards/${t[0]}/reorder`, body: { stackId: s2, order: 1 } });
    expect(await titles(s2)).toBe('u1:0 t1:1 u2:2 u3:3');
    expect(await status(send({ api: 'ocs', method: 'PUT', path: `/apps/deck/api/v1.0/cards/${t[1]}/reorder`, body: { stackId: s2 } }))).toBe(400);
  });

  it('moving into a done column marks the card done, moving out clears it', async () => {
    const { send, server, boardId, s1, t } = fourAndThree();
    const doneStack = server.addStack(boardId, { title: 'Done', order: 2, isDoneColumn: true });
    const read = async () => (await send({ api: 'rest', method: 'GET', path: cardPath(boardId, doneStack, t[0]) })) as RawCard;
    await send({ api: 'ocs', method: 'PUT', path: `/apps/deck/api/v1.0/cards/${t[0]}/reorder`, body: { stackId: doneStack, order: 0 } });
    expect((await read()).done).toBe('2026-12-15T12:00:00+00:00');
    await send({ api: 'ocs', method: 'PUT', path: `/apps/deck/api/v1.0/cards/${t[0]}/reorder`, body: { stackId: s1, order: 0 } });
    expect((await read()).done).toBeNull();
  });
});

describe('labels on cards (E.6)', () => {
  it('assigning twice duplicates; one remove removes both; foreign labels are refused', async () => {
    const { send, server, boardId, s1 } = setup();
    const card = server.addCard(s1, { title: 'c' });
    const [label] = server.board(boardId)!.labels;
    const other = server.addBoard({ title: 'Other', color: '000000' });
    const foreign = server.board(other)!.labels[0];
    const path = cardPath(boardId, s1, card);
    await send({ api: 'rest', method: 'PUT', path: `${path}/assignLabel`, body: { labelId: label.id } });
    await send({ api: 'rest', method: 'PUT', path: `${path}/assignLabel`, body: { labelId: label.id } });
    expect(((await send({ api: 'rest', method: 'GET', path })) as RawCard).labels?.map((l) => l.id)).toEqual([label.id, label.id]);
    await send({ api: 'rest', method: 'PUT', path: `${path}/removeLabel`, body: { labelId: label.id } });
    expect(((await send({ api: 'rest', method: 'GET', path })) as RawCard).labels).toEqual([]);
    expect(await status(send({ api: 'rest', method: 'PUT', path: `${path}/assignLabel`, body: { labelId: foreign.id } }))).toBe(500);
  });
});

describe('archive, delete, archived board', () => {
  it('archived cards leave the stack list; deleted cards too; an archived board refuses writes with 500', async () => {
    const { send, server, boardId, s1 } = setup();
    const a = server.addCard(s1, { title: 'a' });
    const b = server.addCard(s1, { title: 'b' });
    await send({ api: 'rest', method: 'PUT', path: `${cardPath(boardId, s1, a)}/archive` });
    await send({ api: 'rest', method: 'DELETE', path: cardPath(boardId, s1, b) });
    const stacks = (await send({ api: 'rest', method: 'GET', path: `/boards/${boardId}/stacks` })) as RawStack[];
    expect(stacks[0].cards ?? []).toEqual([]);
    expect(((await send({ api: 'rest', method: 'GET', path: cardPath(boardId, s1, a) })) as RawCard).archived).toBe(true);
    await send({ api: 'rest', method: 'PUT', path: `/boards/${boardId}`, body: { title: 'Board', color: '0082C9', archived: true } });
    expect(await status(send({ api: 'rest', method: 'POST', path: `/boards/${boardId}/stacks/${s1}/cards`, body: { title: 'x' } }))).toBe(500);
  });

  it('a new card without order gets 999', async () => {
    const { send, boardId, s1 } = setup();
    const card = (await send({ api: 'rest', method: 'POST', path: `/boards/${boardId}/stacks/${s1}/cards`, body: { title: 'x' } })) as RawCard;
    expect(card.order).toBe(999);
  });
});

describe('comments (OCS, E.8)', () => {
  it('lists newest first with limit/offset, only the author may edit or delete, unknown ids 404', async () => {
    const { send, server, s1 } = setup();
    const card = server.addCard(s1, { title: 'c' });
    const base = `/apps/deck/api/v1.0/cards/${card}/comments`;
    for (const m of ['one', 'two', 'three']) await send({ api: 'ocs', method: 'POST', path: base, body: { message: m, parentId: 0 } });
    const theirs = server.addComment(card, { message: 'theirs', actorId: 'bob', actorDisplayName: 'Bob Example' });
    const page = (await send({ api: 'ocs', method: 'GET', path: `${base}?limit=2&offset=1` })) as RawComment[];
    expect(page.map((c) => c.message)).toEqual(['three', 'two']);
    expect(await status(send({ api: 'ocs', method: 'PUT', path: `${base}/${theirs}`, body: { message: 'x' } }))).toBe(403);
    expect(await status(send({ api: 'ocs', method: 'DELETE', path: `${base}/9999` }))).toBe(404);
    expect(await status(send({ api: 'ocs', method: 'POST', path: base, body: { message: 'x'.repeat(1001) } }))).toBe(400);
    const stacks = (await send({ api: 'rest', method: 'GET', path: `/boards/${server.card(card)!.boardId}/stacks` })) as RawStack[];
    expect(stacks[0].cards?.[0].commentsCount).toBe(4);
  });

  it('a reply carries replyTo', async () => {
    const { send, server, s1 } = setup();
    const card = server.addCard(s1, { title: 'c' });
    const base = `/apps/deck/api/v1.0/cards/${card}/comments`;
    const first = (await send({ api: 'ocs', method: 'POST', path: base, body: { message: 'first' } })) as RawComment;
    const reply = (await send({ api: 'ocs', method: 'POST', path: base, body: { message: 'reply', parentId: first.id } })) as RawComment & { replyTo?: RawComment };
    expect(reply.replyTo?.id).toBe(first.id);
  });
});

describe('overview/upcoming (A.7)', () => {
  it('buckets open, unarchived cards of live boards; done and archived are left out', async () => {
    const { send, server, s1 } = setup();
    server.addCard(s1, { title: 'overdue', duedate: '2026-12-10T09:00:00+00:00' });
    server.addCard(s1, { title: 'today', duedate: '2026-12-15T18:00:00+00:00' });
    server.addCard(s1, { title: 'tomorrow', duedate: '2026-12-16T09:00:00+00:00' });
    server.addCard(s1, { title: 'week', duedate: '2026-12-20T09:00:00+00:00' });
    server.addCard(s1, { title: 'later', duedate: '2027-02-01T09:00:00+00:00' });
    server.addCard(s1, { title: 'none' });
    server.addCard(s1, { title: 'done', duedate: '2026-12-15T09:00:00+00:00', done: '2026-12-15T10:00:00+00:00' });
    server.addCard(s1, { title: 'archived', duedate: '2026-12-15T09:00:00+00:00', archived: true });
    const data = (await send({ api: 'ocs', method: 'GET', path: '/apps/deck/api/v1.0/overview/upcoming' })) as Record<string, RawCard[]>;
    const titles = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.map((c) => c.title)]));
    expect(titles).toEqual({ overdue: ['overdue'], today: ['today'], tomorrow: ['tomorrow'], nextSevenDays: ['week'], later: ['later'], nodue: ['none'] });
    expect(data.today[0].board).toEqual({ id: server.card(data.today[0].id)!.boardId, title: 'Board' });
  });
});

describe('test hooks', () => {
  it('failNext fails the next matching request once; calls are logged', async () => {
    const { send, server, boardId } = setup();
    server.gate.fail({ method: 'GET', path: /\/stacks$/ }, 500);
    expect(await status(send({ api: 'rest', method: 'GET', path: `/boards/${boardId}/stacks` }))).toBe(500);
    expect(await status(send({ api: 'rest', method: 'GET', path: `/boards/${boardId}/stacks` }))).toBe(200);
    expect(server.calls).toEqual([`GET /boards/${boardId}/stacks`, `GET /boards/${boardId}/stacks`]);
  });

  it('tamper edits a card like another client and bumps lastModified', async () => {
    const { send, server, boardId, s1 } = setup();
    const id = server.addCard(s1, { title: 'mine' });
    const before = server.card(id)!.lastModified;
    server.tamper(id, { title: 'theirs' });
    const read = (await send({ api: 'rest', method: 'GET', path: cardPath(boardId, s1, id) })) as RawCard;
    expect(read.title).toBe('theirs');
    expect(read.lastModified).toBeGreaterThan(before);
  });

  it('hold() queues requests until release()', async () => {
    const { send, server } = setup();
    server.gate.hold();
    let done = false;
    const p = send({ api: 'rest', method: 'GET', path: '/boards' }).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 5));
    expect(done).toBe(false);
    server.gate.release();
    await p;
    expect(done).toBe(true);
  });

  it('hold(match) only holds matching requests', async () => {
    const { send, server, boardId } = setup();
    server.gate.hold({ method: 'PUT' });
    let put = false;
    const p = send({ api: 'rest', method: 'PUT', path: `/boards/${boardId}`, body: { title: 'B', color: '000000' } }).then(() => (put = true));
    await send({ api: 'rest', method: 'GET', path: '/boards' });
    expect(put).toBe(false);
    server.gate.release();
    await p;
    expect(put).toBe(true);
  });
});
