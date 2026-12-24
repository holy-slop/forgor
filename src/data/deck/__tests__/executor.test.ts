import { AuthError, OfflineError } from '../../errors';
import { OpConflict } from '../conflicts';
import { runOp, SkipOp, UncertainPost, type ExecContext } from '../executor';
import { MemoryDeckStore } from '../memoryStore';
import { withOpId, type NewDeckOp } from '../ops';
import { findCard, type BoardState } from '../transforms';
import { gatedDeckServer } from './helpers/gates';

const NOW = new Date('2026-12-15T12:00:00Z');

async function setup() {
  const server = gatedDeckServer({ user: { uid: 'alice', displayName: 'Alice' }, now: () => NOW });
  const B = server.addBoard({ title: 'Board', color: '0082C9' });
  const todo = server.addStack(B, { title: 'To do', order: 0 });
  const doing = server.addStack(B, { title: 'Doing', order: 1 });
  const a = server.addCard(todo, { title: 'a', order: 0, description: 'A desc' });
  const b = server.addCard(todo, { title: 'b', order: 1 });
  const api = new MemoryDeckStore(server);
  const [board] = await api.listBoards();
  let confirmed: BoardState = { board, stacks: await api.listStacks(B) };
  const ids = new Map<number, number>();
  const created = jest.fn((temp: number, id: number) => { ids.set(temp, id); });
  const refreshLater = jest.fn();
  const ctx: ExecContext = {
    resolveId: (id) => (id < 0 ? (ids.get(id) ?? id) : id),
    confirmed: () => confirmed,
    now: () => NOW,
    created,
    refreshLater,
  };
  /** Runs the op, folds its commit into the confirmed state and returns the requests it made. */
  const run = async (body: NewDeckOp) => {
    const start = server.calls.length;
    const commit = await runOp(api, withOpId(body, 'op'), ctx);
    confirmed = commit(confirmed);
    return server.calls.slice(start);
  };
  const card = (id: number) => findCard(confirmed, id)!;
  const path = (stackId: number, cardId: number) => `/boards/${B}/stacks/${stackId}/cards/${cardId}`;
  const labels = board.labels;
  return { server, api, B, todo, doing, a, b, ctx, run, card, path, labels, created, refreshLater, state: () => confirmed };
}

const OCS = 'ocs:/apps/deck/api/v1.0';

describe('cards', () => {
  it('createCard posts at the bottom of the confirmed stack and reports the server id', async () => {
    const { run, B, todo, created, server, state } = await setup();
    const calls = await run({ kind: 'createCard', tempId: -1, stackId: todo, title: 'new', order: 0, fields: { description: 'd' } });
    expect(calls).toEqual([`POST /boards/${B}/stacks/${todo}/cards`]);
    const id = created.mock.calls[0][1] as number;
    expect(created).toHaveBeenCalledWith(-1, id);
    expect(server.card(id)).toMatchObject({ title: 'new', description: 'd', order: 2 });
    expect(findCard(state(), id)).toMatchObject({ title: 'new', stackId: todo });
  });

  it('editCard reads the card, merges and writes the result with one full PUT', async () => {
    const { run, a, todo, path, card, server } = await setup();
    const calls = await run({ kind: 'editCard', cardId: a, base: card(a), fields: { title: 'renamed' } });
    // The PUT goes over the read the merge made: no second GET.
    expect(calls).toEqual([`GET ${path(todo, a)}`, `PUT ${path(todo, a)}`]);
    expect(server.card(a)).toMatchObject({ title: 'renamed', description: 'A desc' });
    expect(card(a).title).toBe('renamed');
  });

  it('editCard merges over a change made elsewhere; an overlap is a conflict and writes nothing', async () => {
    const { run, a, card, server } = await setup();
    const base = card(a);
    server.tamper(a, { title: 'elsewhere' });
    await run({ kind: 'editCard', cardId: a, base, fields: { description: 'mine' } });
    expect(server.card(a)).toMatchObject({ title: 'elsewhere', description: 'mine' });
    const err = await run({ kind: 'editCard', cardId: a, base: card(a), fields: { description: 'again' }, openedDescription: 'older' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpConflict);
    expect((err as OpConflict).draft).toMatchObject({ kind: 'fields', fields: [{ field: 'description', base: 'older', mine: 'again', cloud: 'mine' }] });
    expect(server.card(a)!.description).toBe('mine');
  });

  it('editCard hands the client the whole merged field set over its read', async () => {
    const { run, api, a, card, server } = await setup();
    const base = card(a);
    server.tamper(a, { description: 'theirs' });
    const update = jest.spyOn(api, 'updateCard');
    await run({ kind: 'editCard', cardId: a, base, fields: { title: 'renamed' } });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].card).toMatchObject({ id: a, description: 'theirs' });
    expect(update.mock.calls[0][1]).toEqual({ title: 'renamed', description: 'theirs', duedate: null, done: null });
  });

  it('editCard: an auth renewal runs the whole op again from its read, so a change made meanwhile is merged', async () => {
    const { a, card, ctx, api, server, todo, path } = await setup();
    const base = card(a);
    // A session that renews once: the cloud changes while the user signs in again.
    const session = {
      run: jest.fn(async <T>(op: () => Promise<T>) => {
        try {
          return await op();
        } catch (err) {
          if (!(err instanceof AuthError)) throw err;
          server.tamper(a, { description: 'Remote' });
          return op();
        }
      }),
    };
    const sessioned = Object.assign(Object.create(api) as typeof api, { session });
    server.gate.fail({ method: 'PUT' }, new AuthError());
    const start = server.calls.length;
    await runOp(sessioned, withOpId({ kind: 'editCard', cardId: a, base, fields: { title: 'Edited' } }, 'op'), ctx);
    // The refused PUT, then the whole op again: a fresh read and the PUT over it.
    expect(server.calls.slice(start)).toEqual([`GET ${path(todo, a)}`, `PUT ${path(todo, a)}`, `GET ${path(todo, a)}`, `PUT ${path(todo, a)}`]);
    expect(server.card(a)).toMatchObject({ title: 'Edited', description: 'Remote' });
    expect(session.run).toHaveBeenCalledTimes(1);
  });

  it('editCard writes nothing when the cloud has the result already', async () => {
    const { run, a, todo, path, card, server } = await setup();
    const base = card(a);
    server.tamper(a, { title: 'same' });
    expect(await run({ kind: 'editCard', cardId: a, base, fields: { title: 'same' } })).toEqual([`GET ${path(todo, a)}`]);
  });

  it('editCard done completes and reopens through the card PUT', async () => {
    const { run, a, todo, path, card, server } = await setup();
    expect(await run({ kind: 'editCard', cardId: a, base: card(a), fields: { done: NOW.toISOString() } }))
      .toEqual([`GET ${path(todo, a)}`, `PUT ${path(todo, a)}`]);
    expect(server.card(a)!.done).toBe('2026-12-15T12:00:00+00:00');
    await run({ kind: 'editCard', cardId: a, base: card(a), fields: { done: null } });
    expect(server.card(a)!.done).toBeNull();
  });

  it('editCard labels assigns and removes against the base; the tags it knows need no readback', async () => {
    const { run, a, todo, path, card, labels, server } = await setup();
    const [first, second] = labels;
    const assign = await run({ kind: 'editCard', cardId: a, base: card(a), fields: { labels: [first.id] } });
    // No board listing per assign (a deleted tag shows in the assign's answer); the client's assign checks the card.
    expect(assign).toEqual([`GET ${path(todo, a)}`, `GET ${path(todo, a)}`, `PUT ${path(todo, a)}/assignLabel`]);
    expect(card(a).labels).toEqual([first]);
    const swap = await run({ kind: 'editCard', cardId: a, base: card(a), fields: { labels: [second.id] } });
    expect(swap).toEqual([
      `GET ${path(todo, a)}`, `GET ${path(todo, a)}`, `PUT ${path(todo, a)}/assignLabel`, `PUT ${path(todo, a)}/removeLabel`,
    ]);
    expect(server.card(a)!.labelIds).toEqual([second.id]);
    expect(card(a).labels.map((l) => l.id)).toEqual([second.id]);
  });

  it('editCard: a tag the cloud deleted shows in its assign and asks before the card PUT (#36)', async () => {
    const { run, api, a, B, todo, path, card, labels, server } = await setup();
    const base = card(a);
    await api.deleteLabel(B, labels[0].id);
    const start = server.calls.length;
    const err = await run({ kind: 'editCard', cardId: a, base, fields: { title: 'renamed', labels: [labels[0].id] } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpConflict);
    expect((err as OpConflict).draft).toMatchObject({ kind: 'labelGone', hold: { label: { id: labels[0].id } } });
    expect(server.calls.slice(start)).toEqual([
      `GET ${path(todo, a)}`, `GET ${path(todo, a)}`, `PUT ${path(todo, a)}/assignLabel`, `GET /boards/${B}`,
    ]);
    expect(server.card(a)!.title).toBe('a');
  });

  it('editCard labels are relative to the labels shown when the op carries them', async () => {
    const { run, a, card, labels, server } = await setup();
    const [first, second] = labels;
    await run({ kind: 'editCard', cardId: a, base: card(a), fields: { labels: [first.id] } });
    // Base: an older confirmed card without labels; shown: the first label.
    const base = { ...card(a), labels: [] };
    await run({ kind: 'editCard', cardId: a, base, fields: { labels: [second.id] }, shownLabels: [first.id] });
    expect(server.card(a)!.labelIds).toEqual([second.id]);
  });

  it('editCard: the whole op runs in one session run', async () => {
    const { a, card, labels, ctx, api } = await setup();
    let inSession = false;
    const session = {
      run: jest.fn(async <T>(op: () => Promise<T>) => {
        inSession = true;
        try {
          return await op();
        } finally {
          inSession = false;
        }
      }),
    };
    const sessioned = Object.assign(Object.create(api) as typeof api, { session });
    const seen: string[] = [];
    for (const name of ['readCard', 'updateCard', 'assignLabel'] as const) {
      const original = api[name].bind(api) as (...args: unknown[]) => Promise<unknown>;
      jest.spyOn(sessioned, name).mockImplementation((...args: unknown[]) => {
        seen.push(`${name}${inSession ? ' (session)' : ''}`);
        return original(...args) as never;
      });
    }
    await runOp(sessioned, withOpId({
      kind: 'editCard', cardId: a, base: card(a), fields: { title: 'x', done: NOW.toISOString(), labels: [labels[0].id] },
    }, 'op'), ctx);
    // Done goes with the card PUT; the tag's assign is checked by its answer, not read back.
    expect(seen).toEqual(['readCard (session)', 'assignLabel (session)', 'updateCard (session)']);
    expect(session.run).toHaveBeenCalledTimes(1);
  });

  it('moveCard reorders into the target stack and takes the server stacks', async () => {
    const { run, a, b, todo, doing, B, card, server, state } = await setup();
    const calls = await run({ kind: 'moveCard', cardId: a, base: card(a), stackId: doing, index: 'end', at: NOW.toISOString() });
    expect(calls).toEqual([`GET /boards/${B}/stacks/${todo}/cards/${a}`, `GET /boards/${B}/stacks`, `PUT ${OCS}/cards/${a}/reorder`, `GET /boards/${B}/stacks`]);
    expect(server.card(a)!.stackId).toBe(doing);
    expect(state().stacks.map((s) => s.cards.map((c) => c.id))).toEqual([[b], [a]]);
    await run({ kind: 'moveCard', cardId: b, base: card(b), stackId: doing, index: 0, at: NOW.toISOString() });
    expect(state().stacks[1].cards.map((c) => c.id)).toEqual([b, a]);
  });

  it('moveCard into a stack that is gone is a conflict (#41)', async () => {
    const { run, a, card } = await setup();
    const err = await run({ kind: 'moveCard', cardId: a, base: card(a), stackId: 999, index: 0, at: NOW.toISOString() }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpConflict);
    expect((err as OpConflict).draft).toMatchObject({ kind: 'containerGone', options: [{ id: 'recreate' }, { id: 'discard' }] });
  });

  it('archiveCard and deleteCard remove the card', async () => {
    const { run, a, b, todo, path, card, server, state } = await setup();
    expect(await run({ kind: 'archiveCard', cardId: a, base: card(a) })).toEqual([`GET ${path(todo, a)}`, `PUT ${path(todo, a)}/archive`]);
    expect(await run({ kind: 'deleteCard', cardId: b, base: card(b) })).toEqual([`GET ${path(todo, b)}`, `DELETE ${path(todo, b)}`]);
    expect(server.card(a)!.archived).toBe(true);
    expect(server.card(b)!.deletedAt).toBeGreaterThan(0);
    expect(state().stacks[0].cards).toEqual([]);
  });
});

describe('stacks', () => {
  it.each([
    { kind: 'createCard', title: 'new', order: 0, fields: {} },
    { kind: 'createStack', title: 'new', order: 0 },
    { kind: 'createLabel', title: 'new', color: 'abcdef' },
    { kind: 'createBoard', title: 'new', color: 'abcdef' },
  ] as const)('$kind whose temporary id already has a server id adopts it without a request', async (body) => {
    const { ctx, api, server, todo, refreshLater, created, state } = await setup();
    const resolve = ctx.resolveId;
    ctx.resolveId = (id) => (id === -5 ? 42 : resolve(id));
    const before = state();
    const start = server.calls.length;
    const commit = await runOp(api, withOpId({ ...body, tempId: -5, ...(body.kind === 'createCard' ? { stackId: todo } : {}) } as NewDeckOp, 'op'), ctx);
    expect(server.calls.slice(start)).toEqual([]);
    expect(commit(before)).toBe(before);
    expect(refreshLater).toHaveBeenCalled();
    expect(created).not.toHaveBeenCalled();
  });

  it('createStack posts after the last stack and reports the server id', async () => {
    const { run, B, created, state } = await setup();
    expect(await run({ kind: 'createStack', tempId: -2, title: 'Later', order: 0 })).toEqual([`POST /boards/${B}/stacks`]);
    const id = created.mock.calls[0][1] as number;
    expect(state().stacks.map((s) => `${s.id === id ? 'new' : s.title}:${s.order}`)).toEqual(['To do:0', 'Doing:1', 'new:2']);
  });

  it('renameStack, moveStack (only changed stacks) and deleteStack', async () => {
    const { run, B, todo, doing, state } = await setup();
    expect(await run({ kind: 'renameStack', stackId: doing, base: 'Doing', title: 'In progress' }))
      .toEqual([`GET /boards/${B}/stacks`, `GET /boards/${B}/stacks/${doing}`, `PUT /boards/${B}/stacks/${doing}`]);
    expect(state().stacks[1].title).toBe('In progress');
    const moves = await run({ kind: 'moveStack', stackId: doing, index: 0 });
    expect(moves.filter((c) => c.startsWith('PUT')).sort()).toEqual([`PUT /boards/${B}/stacks/${doing}`, `PUT /boards/${B}/stacks/${todo}`].sort());
    expect(state().stacks.map((s) => s.title)).toEqual(['In progress', 'To do']);
    expect((await run({ kind: 'deleteStack', stackId: todo, base: state().stacks[1] })).at(-1)).toBe(`DELETE /boards/${B}/stacks/${todo}`);
    expect(state().stacks.map((s) => s.title)).toEqual(['In progress']);
  });
});

describe('labels and the board', () => {
  it('createLabel, updateLabel and deleteLabel', async () => {
    const { run, B, created, state, a, card } = await setup();
    // The board's tags are read first: one with the same name is adopted (#45).
    expect(await run({ kind: 'createLabel', tempId: -3, title: 'Green', color: '00ff00' })).toEqual([`GET /boards/${B}`, `POST /boards/${B}/labels`]);
    const id = created.mock.calls[0][1] as number;
    expect(state().board.labels.at(-1)).toMatchObject({ id, title: 'Green' });
    await run({ kind: 'editCard', cardId: a, base: card(a), fields: { labels: [id] } });
    expect(await run({ kind: 'updateLabel', labelId: -3, base: state().board.labels.at(-1)!, patch: { title: 'Lime' } }))
      .toEqual([`GET /boards/${B}`, `PUT /boards/${B}/labels/${id}`]);
    expect(card(a).labels).toEqual([expect.objectContaining({ id, title: 'Lime' })]);
    expect(await run({ kind: 'deleteLabel', labelId: id })).toEqual([`DELETE /boards/${B}/labels/${id}`]);
    expect(state().board.labels.some((l) => l.id === id)).toBe(false);
    expect(card(a).labels).toEqual([]);
  });

  it('updateBoard, archiveBoard and deleteBoard', async () => {
    const { run, B, state, server } = await setup();
    expect(await run({ kind: 'updateBoard', base: state().board, patch: { title: 'Renamed' } }))
      .toEqual([`GET /boards/${B}`, `PUT /boards/${B}`]);
    expect(state().board.title).toBe('Renamed');
    expect(await run({ kind: 'archiveBoard', base: state().board })).toEqual([`GET /boards/${B}`, `PUT /boards/${B}`]);
    expect(server.board(B)!.archived).toBe(true);
    expect(state()).toMatchObject({ removed: true, board: { archived: true } });
  });

  it('deleteBoard deletes it', async () => {
    const { run, B, state } = await setup();
    expect(await run({ kind: 'deleteBoard', base: state().board })).toEqual([`GET /boards/${B}`, `DELETE /boards/${B}`]);
    expect(state().removed).toBe(true);
  });

  it('deleteBoard of a board the cloud deleted already is done without a DELETE', async () => {
    const { run, api, B, state } = await setup();
    const base = state().board;
    await api.deleteBoard(B);
    expect(await run({ kind: 'deleteBoard', base })).toEqual([`GET /boards/${B}`]);
    expect(state().removed).toBe(true);
  });

  it('a createBoard sent before whose answer was lost adopts the board the re-list finds (decision 8)', async () => {
    const { run, created, server, B } = await setup();
    const id = server.addBoard({ title: 'Other', color: 'ABCDEF' });
    const calls = await run({ kind: 'createBoard', tempId: -4, title: 'Other', color: '#abcdef', sent: { at: NOW.toISOString(), known: [B] } } as NewDeckOp);
    expect(calls).toEqual(['GET /boards?details=true']);
    expect(created).toHaveBeenCalledWith(-4, id);
    // A board known before the POST is someone else's: the op posts its own.
    const again = await run({ kind: 'createBoard', tempId: -6, title: 'Other', color: 'abcdef', sent: { at: NOW.toISOString(), known: [B, id] } } as NewDeckOp);
    expect(again).toEqual(['GET /boards?details=true', 'POST /boards']);
  });

  it('a board much older than the createBoard stamp is not the lost one', async () => {
    const { run, server, B } = await setup();
    server.addBoard({ title: 'Other', color: 'ABCDEF' }); // made at NOW
    const later = new Date(NOW.getTime() + 3600_000).toISOString();
    const calls = await run({ kind: 'createBoard', tempId: -4, title: 'Other', color: 'abcdef', sent: { at: later, known: [B] } } as NewDeckOp);
    expect(calls).toEqual(['GET /boards?details=true', 'POST /boards']);
  });

  it('createBoard posts a board and reports its id', async () => {
    const { run, created, server } = await setup();
    expect(await run({ kind: 'createBoard', tempId: -4, title: 'Other', color: 'abcdef' })).toEqual(['POST /boards']);
    expect(server.board(created.mock.calls[0][1] as number)).toMatchObject({ title: 'Other' });
  });
});

describe('comments', () => {
  it('addComment reads the card (#50), lists (to spot duplicates) and posts; the count follows without a readback', async () => {
    const { run, a, todo, path, card, ctx } = await setup();
    const commented = jest.fn();
    ctx.commented = commented;
    const calls = await run({ kind: 'addComment', cardId: a, message: 'hi', draftRev: 1 });
    expect(calls.filter((c) => !c.includes('/cloud/user'))).toEqual([
      `GET ${path(todo, a)}`, `GET ${OCS}/cards/${a}/comments?limit=50&offset=0`, `POST ${OCS}/cards/${a}/comments`,
    ]);
    expect(card(a).commentsCount).toBe(1);
    expect(commented).toHaveBeenCalledWith(a, { added: expect.objectContaining({ message: 'hi', isOwn: true }) });
  });

  it('addComment reads the card back when its count and the listing disagree (another comment came meanwhile)', async () => {
    const { run, api, a, todo, path, card, server } = await setup();
    const list = api.listComments.bind(api);
    jest.spyOn(api, 'listComments').mockImplementationOnce(async (ref) => {
      server.addComment(a, { message: 'elsewhere' });
      return list(ref);
    });
    const calls = await run({ kind: 'addComment', cardId: a, message: 'hi', draftRev: 1 });
    expect(calls.filter((c) => !c.includes('/cloud/user')).at(-1)).toBe(`GET ${path(todo, a)}`);
    expect(card(a).commentsCount).toBe(2);
  });

  it('editComment lists, merges and writes; deleteComment deletes and reads the count back', async () => {
    const { run, a, todo, path, server } = await setup();
    const id = server.addComment(a, { message: 'one' });
    const edit = await run({ kind: 'editComment', cardId: a, commentId: id, base: 'one', message: 'two' });
    expect(edit.filter((c) => !c.includes('/cloud/user'))).toEqual([
      `GET ${OCS}/cards/${a}/comments?limit=50&offset=0`, `PUT ${OCS}/cards/${a}/comments/${id}`,
    ]);
    expect(await run({ kind: 'deleteComment', cardId: a, commentId: id }))
      .toEqual([`DELETE ${OCS}/cards/${a}/comments/${id}`, `GET ${path(todo, a)}`]);
  });

  it('an edit the cloud already has writes nothing', async () => {
    const { run, a, server } = await setup();
    const id = server.addComment(a, { message: 'two' });
    const calls = await run({ kind: 'editComment', cardId: a, commentId: id, base: 'one', message: 'two' });
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([]);
  });

  it('never retries a POST whose delivery is uncertain', async () => {
    const { run, a, server } = await setup();
    server.gate.fail({ method: 'POST' }, 'offline');
    await expect(run({ kind: 'addComment', cardId: a, message: 'hi', draftRev: 1 })).rejects.toThrow(UncertainPost);
    expect(server.calls.filter((c) => c.startsWith('POST'))).toHaveLength(1);
  });

  it('an add to a card that was never created asks with its text (#50), posting nothing', async () => {
    const { run, server } = await setup();
    await expect(run({ kind: 'addComment', cardId: -7, message: 'hi', draftRev: 1 })).rejects.toMatchObject({
      draft: { kind: 'containerGone', object: { type: 'comment' }, detail: { texts: ['hi'] } },
    });
    expect(server.calls.filter((c) => c.startsWith('POST'))).toEqual([]);
  });

  it('a failed read before the POST is no uncertain delivery: the op can wait', async () => {
    const { run, a, server } = await setup();
    server.gate.fail({ method: 'GET' }, 'offline');
    await expect(run({ kind: 'addComment', cardId: a, message: 'hi', draftRev: 1 })).rejects.toBeInstanceOf(OfflineError);
    expect(server.calls.filter((c) => c.startsWith('POST'))).toEqual([]);
  });

  it('a failed readback after a landed comment asks for a refresh instead of failing', async () => {
    const { run, a, todo, path, server, refreshLater, state } = await setup();
    const before = state();
    server.gate.fail({ method: 'GET', path: new RegExp(`${path(todo, a)}$`) }, 500);
    await run({ kind: 'deleteComment', cardId: a, commentId: server.addComment(a, { message: 'x' }) });
    expect(refreshLater).toHaveBeenCalled();
    expect(state()).toBe(before);
  });
});

describe('ids', () => {
  it('skips an op whose temporary id never got a server id', async () => {
    const { run, card, a } = await setup();
    await expect(run({ kind: 'editCard', cardId: -7, base: card(a), fields: { title: 'x' } })).rejects.toBeInstanceOf(SkipOp);
    await expect(run({ kind: 'renameStack', stackId: -8, base: 'x', title: 'y' })).rejects.toBeInstanceOf(SkipOp);
  });

  it('uses the server id once the creation ran', async () => {
    const { run, todo, card, created, server } = await setup();
    await run({ kind: 'createCard', tempId: -1, stackId: todo, title: 'new', order: 0, fields: {} });
    const id = created.mock.calls[0][1] as number;
    await run({ kind: 'editCard', cardId: -1, base: card(id), fields: { title: 'renamed' } });
    expect(server.card(id)!.title).toBe('renamed');
  });

  it('archiving a card the cloud no longer has is done already', async () => {
    const { run, a, card, server } = await setup();
    const calls = await run({ kind: 'archiveCard', cardId: 999, base: card(a) });
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([]);
    expect(server.card(a)!.archived).toBe(false);
  });
});

