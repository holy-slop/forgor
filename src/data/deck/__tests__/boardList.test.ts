import { AccountRuntime } from '../../accountRuntime';
import { HttpError } from '../../errors';
import { LocalMeta, MemoryKeyValueStore } from '../../local';
import { conflictId, ConflictCenter } from '../../sync/conflicts';
import { MemorySyncStore } from '../../sync/store';
import { DeckBoardController } from '../boardController';
import { BoardListController } from '../boardList';
import { boardKey, commentsKey, idsKey, opKey, opPrefix } from '../boardRecords';
import { MemoryDeckServer } from '../memoryServer';
import { MemoryDeckStore } from '../memoryStore';

/**
 * D5: the board list works offline (docs/conflicts.md decisions 8 and 11, #47 and #48;
 * docs/architecture.md, "Sync passes"). Boards are cached; a board created offline gets a
 * temporary id and its own queue waits until the create has its server id, then its records and
 * route follow; a full sync caches the stacks of every changed board; a board that lost the rights
 * its queued changes need waits on a readOnly conflict.
 */

const NOW = new Date('2026-12-24T12:00:00Z');
const account = { server: 'https://example.test', loginName: 'user', appPassword: 'secret' };

const settle = async (turns = 30) => {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
};

interface Fault {
  method: string;
  path: RegExp;
  /** An HTTP status, or 'lost': the server applies the request, then the answer never arrives. */
  fail: number | 'lost';
}

/** The account's runtime over a memory Deck server, through its real HTTP client. */
function world(
  records = new MemorySyncStore(), server = new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' }, now: () => NOW }), log?: (message: string) => void,
) {
  const net = { offline: false, calls: [] as string[], faults: [] as Fault[], seen: undefined as ((call: string) => void) | undefined };
  const request = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const rest = url.split('/index.php/apps/deck/api/v1.0')[1];
    const path = rest ?? url.split('/ocs/v2.php')[1];
    const method = (init?.method ?? 'GET') as 'GET' | 'POST' | 'PUT' | 'DELETE';
    if (net.offline) throw new TypeError('Network request failed');
    net.calls.push(`${method} ${path}`);
    net.seen?.(`${method} ${path}`);
    const at = net.faults.findIndex((f) => f.method === method && f.path.test(path));
    const fault = at >= 0 ? net.faults.splice(at, 1)[0] : undefined;
    if (typeof fault?.fail === 'number') return new Response(JSON.stringify({ message: 'refused' }), { status: fault.fail });
    try {
      const data = await server.transport({
        api: rest !== undefined ? 'rest' : 'ocs', method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (fault?.fail === 'lost') throw new TypeError('Network request failed');
      return new Response(JSON.stringify(rest !== undefined ? data : { ocs: { meta: { status: 'ok' }, data } }));
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      return new Response(JSON.stringify({ message: err.message }), { status: err.status });
    }
  };
  const local = new MemoryKeyValueStore();
  const runtime = new AccountRuntime(account, { local, meta: new LocalMeta(local), records, log }, jest.fn(), request);
  const posts = () => net.calls.filter((c) => c.startsWith('POST'));
  return { runtime, server, net, records, posts, cloud: new MemoryDeckStore(server) };
}

const conflictsOf = (runtime: AccountRuntime) => runtime.store.conflicts.getSnapshot().conflicts;

describe('a board created offline', () => {
  test('its column and card are created after it, in order, with mapped ids; the board and its route follow the new id', async () => {
    const { runtime, net, records, posts, cloud } = world();
    await runtime.hydrate();
    net.offline = true;
    const temp = runtime.boards.create({ title: 'Trip', color: '#34C759' });
    expect(temp).toBeLessThan(0);
    expect(runtime.boards.getSnapshot().boards).toContainEqual(expect.objectContaining({ id: temp, title: 'Trip', color: '34C759' }));
    const board = runtime.boardController(temp);
    await board.refresh();
    expect(board.getSnapshot().loadedOnce).toBe(true);
    expect(board.getSnapshot().error).toBeUndefined();
    const column = board.createStack('To do');
    const card = board.createCard(column, 'Passport');
    await Promise.all([board.flush(), runtime.boards.flush()]);
    expect(net.calls).toEqual([]);
    // The board create and the board's own changes (its queue) wait: the status line counts all three.
    expect(runtime.store.getSnapshot().waitingCount).toBe(3);
    expect(runtime.pendingCount()).toBe(3);

    net.offline = false;
    // Online, but the board isn't created yet: its queue still waits.
    await board.flush();
    expect(posts()).toEqual([]);
    await runtime.boards.flush();
    await board.flush();
    const id = runtime.boards.current(temp);
    expect(id).toBeGreaterThan(0);
    expect(posts()).toEqual(['POST /boards', `POST /boards/${id}/stacks`, expect.stringMatching(new RegExp(`^POST /boards/${id}/stacks/\\d+/cards$`))]);
    const [stack] = await cloud.listStacks(id);
    expect(stack).toMatchObject({ title: 'To do', cards: [expect.objectContaining({ title: 'Passport' })] });
    // The route's controller is the same one, now under the server id.
    expect(runtime.boardController(temp)).toBe(board);
    expect(runtime.boardController(id)).toBe(board);
    expect(board.boardId).toBe(id);
    expect(board.card(card)?.title).toBe('Passport');
    expect(runtime.boards.getSnapshot().boards.map((b) => b.id)).toEqual([id]);
    expect(runtime.pendingCount()).toBe(0);
    expect(runtime.store.getSnapshot().waitingCount).toBe(0);
    await board.persisted();
    // Nothing is left under the temporary id; the board is cached under its own.
    expect([...(records as unknown as { rows: Map<string, string> }).rows.keys()].filter((k) => k.includes(String(temp)))).toEqual([]);
    expect(await records.get(boardKey(id))).toMatchObject({ board: { id, title: 'Trip' } });
  });

  test('it and its queue survive a restart, then go out once online', async () => {
    const records = new MemorySyncStore();
    const first = world(records);
    await first.runtime.hydrate();
    first.net.offline = true;
    const temp = first.runtime.boards.create({ title: 'Trip', color: '34C759' });
    const board = first.runtime.boardController(temp);
    board.createStack('To do');
    await board.flush();
    await Promise.all([board.persisted(), first.runtime.boards.persisted()]);
    first.runtime.dispose();

    const again = world(records, first.server);
    again.net.offline = true;
    await again.runtime.hydrate();
    expect(again.runtime.boards.getSnapshot().boards).toEqual([expect.objectContaining({ id: temp, title: 'Trip' })]);
    expect(again.runtime.pendingCount()).toBe(2);
    again.net.offline = false;
    await again.runtime.boards.flush();
    const id = again.runtime.boards.current(temp);
    await again.runtime.boardController(temp).flush();
    expect(again.posts()).toEqual(['POST /boards', `POST /boards/${id}/stacks`]);
    expect(await again.cloud.listStacks(id)).toEqual([expect.objectContaining({ title: 'To do' })]);
    expect(again.runtime.pendingCount()).toBe(0);
  });

  test('is stamped before its POST; a create whose answer was lost is adopted, not posted twice (decision 8)', async () => {
    // The device's clock and the server's agree (adoption allows them 15 minutes apart).
    const { runtime, net, records, posts, cloud } = world(new MemorySyncStore(), new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' } }));
    await runtime.hydrate();
    await runtime.boards.refresh();
    net.faults.push({ method: 'POST', path: /^\/boards$/, fail: 'lost' });
    // What the device had stored when the POST went out.
    let storedAtPost: string | undefined;
    net.seen = (call) => {
      if (call === 'POST /boards') storedAtPost ??= (records as unknown as { rows: Map<string, string> }).rows.get('boardcreates');
    };
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    await runtime.boards.flush();
    expect(posts()).toEqual(['POST /boards']);
    expect(storedAtPost).toContain('"sent"');
    const stored = await records.get<{ ops: { sent?: { at: string } }[] }>('boardcreates');
    expect(stored?.ops).toEqual([expect.objectContaining({ tempId: temp, sent: expect.objectContaining({ at: expect.any(String) }) })]);
    await runtime.boards.flush();
    expect(posts()).toEqual(['POST /boards']);
    const made = (await cloud.listBoards()).filter((b) => b.title === 'Trip');
    expect(made).toHaveLength(1);
    expect(runtime.boards.current(temp)).toBe(made[0].id);
    expect(runtime.boards.getSnapshot().pending).toBe(0);
  });

  test('its stored records and conflicts move to the server id with it', async () => {
    const records = new MemorySyncStore();
    const temp = -5000;
    const owner = { kind: 'board' as const, id: temp };
    const held = conflictId(owner, 'stack:-7', 'fields');
    await records.batch([
      { key: 'boardcreates', value: { ops: [{ kind: 'createBoard', tempId: temp, title: 'Trip', color: '34C759', opId: 'c', attempts: 0 }], moves: [] } },
      { key: opKey(temp, 1), value: { op: { kind: 'createStack', tempId: -7, title: 'a', order: 0, opId: 'x', attempts: 0 }, what: 'add the column "a"' } },
      { key: opKey(temp, 2), value: { op: { kind: 'renameStack', stackId: -7, base: 'a', title: 'b', opId: 'y', attempts: 0, hold: { conflict: held } }, what: 'rename' } },
      { key: idsKey(temp), value: { ids: [] } },
      { key: commentsKey(temp, -9), value: { draft: { text: 'Unsent', revision: 1 } } },
      {
        key: `conflict/${held}`,
        value: { id: held, owner, kind: 'fields', object: { type: 'stack', key: '-7', title: 'a', where: 'Trip' }, fields: [], detectedAt: NOW.toISOString() },
      },
    ]);
    const { runtime, server } = world(records);
    await runtime.hydrate();
    await runtime.boards.flush();
    const id = runtime.boards.current(temp);
    expect(id).toBeGreaterThan(0);
    const board = runtime.boardController(id);
    await board.flush();
    await board.persisted();
    const moved = conflictId({ kind: 'board', id }, 'stack:-7', 'fields');
    expect(conflictsOf(runtime)).toEqual([expect.objectContaining({ id: moved, owner: { kind: 'board', id } })]);
    expect(await records.scan(opPrefix(temp))).toEqual([]);
    expect((await records.scan(opPrefix(id))).map((r) => (r.value as { op: { opId: string; hold?: unknown } }).op))
      .toEqual([expect.objectContaining({ opId: 'y', hold: { conflict: moved } })]);
    expect(await records.get(commentsKey(id, -9))).toEqual({ draft: { text: 'Unsent', revision: 1 } });
    expect(await records.get(commentsKey(temp, -9))).toBeUndefined();
    // Still held on its (moved) conflict: the rename waits, the column went out.
    expect(board.getSnapshot().pending).toBe(1);
    expect(await new MemoryDeckStore(server).listStacks(id)).toEqual([expect.objectContaining({ title: 'a' })]);
  });

  test('refused by the server, it waits on a readOnly conflict: Try Again sends it again, Discard drops the board and its changes', async () => {
    const { runtime, net, records, posts } = world();
    await runtime.hydrate();
    net.faults.push({ method: 'POST', path: /^\/boards$/, fail: 403 }, { method: 'POST', path: /^\/boards$/, fail: 403 });
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    const board = runtime.boardController(temp);
    board.createStack('Ideas');
    await runtime.boards.flush();
    const [conflict] = conflictsOf(runtime);
    expect(conflict).toMatchObject({
      owner: { kind: 'boards' }, kind: 'readOnly', object: { type: 'board', title: 'Trip' },
      options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }],
      detail: { texts: expect.arrayContaining(['Trip']), reason: 'createRefused' },
    });
    expect(runtime.boards.getSnapshot()).toMatchObject({ pending: 1, boards: [expect.objectContaining({ id: temp })] });
    await runtime.store.conflicts.resolve(conflict.id, { kind: 'option', option: 'retry' });
    await runtime.boards.flush();
    expect(posts()).toEqual(['POST /boards', 'POST /boards']);
    const [again] = conflictsOf(runtime);
    await runtime.store.conflicts.resolve(again.id, { kind: 'option', option: 'discard' });
    await runtime.boards.flush();
    expect(runtime.boards.getSnapshot()).toMatchObject({ pending: 0, boards: [] });
    expect(conflictsOf(runtime)).toEqual([]);
    expect(runtime.pendingCount()).toBe(0);
    expect(await records.scan(opPrefix(temp))).toEqual([]);
    expect(await records.get('boardcreates')).toEqual({ ops: [], moves: [] });
  });
});

describe('the board cache (decision 11)', () => {
  function seeded() {
    const server = new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' }, now: () => NOW });
    const a = server.addBoard({ title: 'Home', color: '0082C9', labels: [{ title: 'Plans', color: '00FF00' }] });
    const plans = server.board(a)!.labels[0].id;
    const todo = server.addStack(a, { title: 'To do', order: 0 });
    server.addCard(todo, { title: 'Paint', labelIds: [plans] });
    const b = server.addBoard({ title: 'Work', color: 'FF9500' });
    server.addStack(b, { title: 'Doing', order: 0 });
    return { server, a, b, todo };
  }
  const stackReads = (calls: string[]) => calls.filter((c) => /^GET \/boards\/\d+\/stacks$/.test(c));

  test('a full refresh fetches the stacks of the boards that changed only; a plain one fetches none', async () => {
    const { server, a, b, todo } = seeded();
    const { runtime, net, records, cloud } = world(new MemorySyncStore(), server);
    await runtime.hydrate();
    await runtime.boards.refresh({ full: true });
    expect(stackReads(net.calls).sort()).toEqual([`GET /boards/${a}/stacks`, `GET /boards/${b}/stacks`].sort());
    expect(await records.get(boardKey(b))).toMatchObject({ board: { id: b }, stacks: [expect.objectContaining({ title: 'Doing' })] });

    net.calls.length = 0;
    await runtime.boards.refresh({ full: true });
    expect(stackReads(net.calls)).toEqual([]);

    await cloud.createCard(a, todo, { title: 'Sand', order: 1 }); // another device
    await runtime.boards.refresh();
    expect(stackReads(net.calls)).toEqual([]);
    await runtime.boards.refresh({ full: true });
    expect(stackReads(net.calls)).toEqual([`GET /boards/${a}/stacks`]);
  });

  test('a full listing removes the cached cards and comments of boards no longer listed, unless something still needs them', async () => {
    const { server, a, b } = seeded();
    const gone = server.addBoard({ title: 'Gone', color: '0082C9' });
    const held = server.addBoard({ title: 'Held', color: '0082C9' });
    const queued = server.addBoard({ title: 'Queued', color: '0082C9' });
    for (const id of [gone, held, queued]) server.addStack(id, { title: 'To do', order: 0 });
    const { runtime, records, cloud } = world(new MemorySyncStore(), server);
    await runtime.hydrate();
    await runtime.boards.refresh({ full: true });
    const comments = { comments: [], draft: '' };
    await records.batch([a, b, gone, held, queued].map((id) => ({ key: commentsKey(id, 1), value: comments })));
    // Still needed: a queued change (of a board whose controller isn't live), a conflict.
    await records.batch([{ key: opKey(queued, 1), value: { nope: true } }]);
    await runtime.store.conflicts.record({
      id: conflictId({ kind: 'board', id: held }, '1', 'fields'), owner: { kind: 'board', id: held }, kind: 'fields',
      object: { type: 'card', key: '1', title: 'Card', where: 'Held' }, fields: [],
    });
    for (const id of [b, gone, held, queued]) await cloud.deleteBoard(id);

    await runtime.boards.refresh(); // not a full listing: nothing goes
    expect(await records.get(boardKey(gone))).toBeDefined();
    await runtime.boards.refresh({ full: true });
    for (const id of [b, gone]) {
      expect(await records.get(boardKey(id))).toBeUndefined();
      expect(await records.get(commentsKey(id, 1))).toBeUndefined();
    }
    for (const id of [a, held, queued]) {
      expect(await records.get(boardKey(id))).toBeDefined();
      expect(await records.get(commentsKey(id, 1))).toBeDefined();
    }
  });

  test('pruning a board no longer listed keeps the comment records with an unsent draft', async () => {
    const { server, b } = seeded();
    const { runtime, records, cloud } = world(new MemorySyncStore(), server);
    await runtime.hydrate();
    await runtime.boards.refresh({ full: true });
    await records.batch([
      { key: commentsKey(b, 1), value: { comments: [], draft: { text: 'Call the plumber', revision: 3 } } },
      { key: commentsKey(b, 2), value: { comments: [], draft: { text: '  ', revision: 1 } } },
      { key: commentsKey(b, 3), value: { comments: [] } },
    ]);
    await cloud.deleteBoard(b);

    await runtime.boards.refresh({ full: true });
    expect(await records.get(boardKey(b))).toBeUndefined();
    expect(await records.get(commentsKey(b, 1))).toEqual({ comments: [], draft: { text: 'Call the plumber', revision: 3 } });
    expect(await records.get(commentsKey(b, 2))).toBeUndefined();
    expect(await records.get(commentsKey(b, 3))).toBeUndefined();
  });

  test('a tag view works offline on a board never opened: the boards and its cards come from the cache', async () => {
    const { server, a } = seeded();
    const records = new MemorySyncStore();
    const first = world(records, server);
    await first.runtime.hydrate();
    await first.runtime.boards.refresh({ full: true });
    first.runtime.dispose();

    const again = world(records, server);
    again.net.offline = true;
    await again.runtime.hydrate();
    const boards = again.runtime.boards.getSnapshot().boards;
    expect(boards.map((x) => x.title)).toEqual(['Home', 'Work']);
    // The tag view asks each board's controller for its cards (`controllerFor(board)`).
    const home = again.runtime.boardController(a, boards.find((x) => x.id === a));
    await home.hydrate();
    const tagged = home.getSnapshot().stacks.flatMap((s) => s.cards).filter((c) => c.labels.some((l) => l.title === 'Plans'));
    expect(tagged.map((c) => c.title)).toEqual(['Paint']);
    expect(again.net.calls).toEqual([]);
  });
});

describe('lost rights on a board (#48)', () => {
  async function boardWithChange(change: (ctl: ReturnType<AccountRuntime['boardController']>, card: number) => void) {
    const server = new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' }, now: () => NOW });
    const id = server.addBoard({ title: 'Shared', color: '0082C9' });
    const stack = server.addStack(id, { title: 'To do', order: 0 });
    const card = server.addCard(stack, { title: 'Card' });
    const env = world(new MemorySyncStore(), server);
    await env.runtime.hydrate();
    const board = env.runtime.boardController(id);
    await board.refresh();
    env.net.offline = true;
    change(board, card);
    await board.flush();
    env.net.offline = false;
    env.net.calls.length = 0;
    return { ...env, id, board, card };
  }

  test('lost edit rights: the queue waits on a readOnly conflict (Try Again, Discard; texts to Copy); Discard rolls it back', async () => {
    const { runtime, server, id, board, card, net } = await boardWithChange((ctl, c) => ctl.updateCard(c, { title: 'Mine' }));
    server.setRights(id, { canEdit: false });
    await runtime.boards.refresh();
    await settle();
    const [conflict] = conflictsOf(runtime);
    expect(conflict).toMatchObject({
      owner: { kind: 'board', id }, kind: 'readOnly', object: { type: 'board', title: 'Shared' },
      options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }],
      detail: { texts: ['Mine'] },
    });
    await board.flush();
    expect(net.calls.filter((c) => !c.startsWith('GET'))).toEqual([]);
    expect(board.getSnapshot().pending).toBe(1);
    // The next listing doesn't ask again.
    await runtime.boards.refresh();
    await settle();
    expect(conflictsOf(runtime)).toHaveLength(1);
    await runtime.store.conflicts.resolve(conflict.id, { kind: 'option', option: 'discard' });
    expect(board.getSnapshot().pending).toBe(0);
    expect(board.card(card)?.title).toBe('Card');
    expect(conflictsOf(runtime)).toEqual([]);
  });

  test('lost manage rights hold a column change; a card edit needs only edit rights and goes out', async () => {
    const column = await boardWithChange((ctl) => ctl.createStack('Later'));
    column.server.setRights(column.id, { canManage: false });
    await column.runtime.boards.refresh();
    await settle();
    expect(conflictsOf(column.runtime)).toEqual([expect.objectContaining({ kind: 'readOnly', owner: { kind: 'board', id: column.id } })]);

    const edit = await boardWithChange((ctl, c) => ctl.updateCard(c, { title: 'Mine' }));
    edit.server.setRights(edit.id, { canManage: false });
    await edit.runtime.boards.refresh();
    await settle();
    expect(conflictsOf(edit.runtime)).toEqual([]);
    await edit.board.flush();
    expect(edit.server.card(edit.card)?.title).toBe('Mine');
  });

  test('Try Again sends the change again once the rights are back', async () => {
    const { runtime, server, id, board, card } = await boardWithChange((ctl, c) => ctl.updateCard(c, { title: 'Mine' }));
    server.setRights(id, { canEdit: false });
    await runtime.boards.refresh();
    await settle();
    server.setRights(id, { canEdit: true });
    await runtime.store.conflicts.resolve(conflictsOf(runtime)[0].id, { kind: 'option', option: 'retry' });
    await board.flush();
    expect(server.card(card)?.title).toBe('Mine');
    expect(board.getSnapshot().pending).toBe(0);
  });
});

test('without records (the demo) a board created here keeps its queue in memory until it has its id', async () => {
  const server = new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' }, now: () => NOW });
  const api = new MemoryDeckStore(server);
  const boards = new BoardListController({ api });
  const controllers = new Map<number, DeckBoardController>();
  boards.attach({
    created: async (temp, id, _board, done) => {
      const controller = controllers.get(temp);
      if (controller) await boards.moveController(controllers, controller, temp, id, done);
    },
    discarded: async () => {},
  });
  let answer!: () => void;
  const post = api.createBoard.bind(api);
  jest.spyOn(api, 'createBoard').mockImplementationOnce(async (input) => {
    await new Promise<void>((resolve) => { answer = resolve; });
    return post(input);
  });
  const spy = jest.spyOn(api, 'createStack');
  const temp = boards.create({ title: 'Trip', color: '34C759' });
  const board = new DeckBoardController(api, boards.board(temp)!);
  controllers.set(temp, board);
  board.createStack('To do');
  await board.flush();
  expect(spy).not.toHaveBeenCalled();
  await settle();
  answer();
  await boards.flush();
  await board.flush();
  const id = boards.current(temp);
  expect(controllers.get(id)).toBe(board);
  expect(spy).toHaveBeenCalledWith(id, 'To do', expect.any(Number));
  expect(board.getSnapshot().pending).toBe(0);
});

/** Every batch the store is given (keys, and the `boardcreates` row it writes), from now on. */
function batchesOf(records: MemorySyncStore) {
  const seen: { puts: { key: string; value: unknown }[]; deletes: string[] }[] = [];
  const batch = records.batch.bind(records);
  const spy = jest.spyOn(records, 'batch').mockImplementation(async (puts, deletes) => {
    seen.push({ puts: [...puts], deletes: [...(deletes ?? [])] });
    return batch(puts, deletes);
  });
  return { seen, spy, batch };
}

describe('moving a created board to its id is atomic and idempotent', () => {
  test('the move is forgotten in the same batch that moves the board\'s records', async () => {
    const { runtime, net, records } = world();
    await runtime.hydrate();
    net.offline = true;
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    const board = runtime.boardController(temp);
    board.createStack('To do');
    await Promise.all([board.flush(), runtime.boards.flush()]);
    await Promise.all([board.persisted(), runtime.boards.persisted()]);
    net.offline = false;
    const { seen } = batchesOf(records);
    await runtime.boards.flush();
    const id = runtime.boards.current(temp);
    expect(id).toBeGreaterThan(0);
    const move = seen.find((b) => b.deletes.some((k) => k.startsWith(opPrefix(temp))));
    expect(move?.puts.map((p) => p.key)).toEqual(expect.arrayContaining([opKey(id, 1), 'boardcreates']));
    expect(move?.puts.find((p) => p.key === 'boardcreates')?.value).toEqual({ ops: [], moves: [] });
  });

  test('a restart after the records moved but before the move was forgotten finishes it: one controller, the queue goes out', async () => {
    const server = new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' }, now: () => NOW });
    const id = server.addBoard({ title: 'Trip', color: '34C759' });
    const records = new MemorySyncStore();
    const temp = -5000;
    await records.batch([
      { key: 'boardcreates', value: { ops: [], moves: [{ temp, id, title: 'Trip', color: '34C759' }] } },
      { key: opKey(id, 1), value: { op: { kind: 'createStack', tempId: -7, title: 'a', order: 0, opId: 'x', attempts: 0 }, what: 'add the column "a"' } },
    ]);
    const { runtime, cloud } = world(records, server);
    await runtime.hydrate();
    await runtime.boards.flush();
    await settle();
    const board = runtime.boardController(id);
    expect(runtime.boardController(temp)).toBe(board);
    expect([...runtime.controllers.keys()]).toEqual([id]);
    await board.flush();
    board.createStack('b');
    await board.flush();
    expect((await cloud.listStacks(id)).map((s) => s.title)).toEqual(['a', 'b']);
    expect(board.getSnapshot().pending).toBe(0);
    await runtime.boards.persisted();
    expect(await records.get('boardcreates')).toEqual({ ops: [], moves: [] });
  });

  test('a restart before the records moved moves them then', async () => {
    const server = new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' }, now: () => NOW });
    const id = server.addBoard({ title: 'Trip', color: '34C759' });
    const records = new MemorySyncStore();
    const temp = -5000;
    await records.batch([
      { key: 'boardcreates', value: { ops: [], moves: [{ temp, id, title: 'Trip', color: '34C759' }] } },
      { key: opKey(temp, 1), value: { op: { kind: 'createStack', tempId: -7, title: 'a', order: 0, opId: 'x', attempts: 0 }, what: 'add the column "a"' } },
    ]);
    const { runtime, cloud } = world(records, server);
    await runtime.hydrate();
    await runtime.boards.flush();
    const board = runtime.boardController(id);
    expect(runtime.boardController(temp)).toBe(board);
    await board.flush();
    expect((await cloud.listStacks(id)).map((s) => s.title)).toEqual(['a']);
    expect(await records.scan(opPrefix(temp))).toEqual([]);
  });

  test('the moved conflicts can be resolved the moment they show under the server id', async () => {
    const records = new MemorySyncStore();
    const temp = -5000;
    const owner = { kind: 'board' as const, id: temp };
    const held = conflictId(owner, `board:${temp}`, 'readOnly');
    await records.batch([
      { key: 'boardcreates', value: { ops: [{ kind: 'createBoard', tempId: temp, title: 'Trip', color: '34C759', opId: 'c', attempts: 0 }], moves: [] } },
      { key: opKey(temp, 1), value: { op: { kind: 'createStack', tempId: -7, title: 'a', order: 0, opId: 'x', attempts: 0, hold: { conflict: held, board: true } }, what: 'add the column "a"' } },
      {
        key: `conflict/${held}`,
        value: {
          id: held, owner, kind: 'readOnly', object: { type: 'board', key: String(temp), title: 'Trip', where: 'Boards' },
          options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }], detectedAt: NOW.toISOString(),
        },
      },
    ]);
    const { runtime } = world(records);
    await runtime.hydrate();
    const failures: unknown[] = [];
    let tried = false;
    runtime.store.conflicts.subscribe(() => {
      const moved = conflictsOf(runtime).find((c) => c.owner.kind === 'board' && c.owner.id > 0);
      if (!moved || tried) return;
      tried = true;
      runtime.store.conflicts.resolve(moved.id, { kind: 'option', option: 'discard' }).catch((err) => failures.push(err));
    });
    await runtime.boards.flush();
    await settle();
    expect(tried).toBe(true);
    expect(failures).toEqual([]);
    expect(conflictsOf(runtime)).toEqual([]);
    expect(runtime.boardController(temp).getSnapshot().pending).toBe(0);
  });

  test('waits while the conflicts couldn\'t be read: nothing moves, the board stays pending', async () => {
    const records = new MemorySyncStore();
    const scan = records.scan.bind(records);
    jest.spyOn(records, 'scan').mockImplementation((prefix, options) =>
      prefix.startsWith('conflict/') ? Promise.reject(new Error('disk')) : scan(prefix, options));
    const { runtime, net } = world(records);
    await runtime.hydrate();
    expect(runtime.store.conflictsLoaded()).toBe(false);
    net.offline = true;
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    const board = runtime.boardController(temp);
    board.createStack('To do');
    await Promise.all([board.flush(), runtime.boards.flush()]);
    await board.persisted();
    net.offline = false;
    await runtime.boards.flush();
    expect(runtime.boards.current(temp)).toBe(temp);
    expect(board.boardId).toBe(temp);
    expect(await records.scan(opPrefix(temp))).toHaveLength(1);
    expect(runtime.boards.getSnapshot().boards).toEqual([expect.objectContaining({ id: temp })]);
  });

  test('the board\'s view preferences follow it to its id', async () => {
    const { runtime, net } = world();
    await runtime.hydrate();
    net.offline = true;
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    await runtime.meta.setBoardPrefs(temp, { view: 'columns' });
    net.offline = false;
    await runtime.boards.flush();
    const id = runtime.boards.current(temp);
    expect(id).toBeGreaterThan(0);
    expect(await runtime.meta.getBoardPrefs(id)).toEqual({ view: 'columns' });
    expect(await runtime.meta.getBoardPrefs(temp)).toBeNull();
  });
});

describe('a board created here and dropped again', () => {
  test('Discard is one batch with the create\'s removal; a failed batch keeps the board, its changes and its conflict', async () => {
    const { runtime, net, records } = world();
    await runtime.hydrate();
    net.faults.push({ method: 'POST', path: /^\/boards$/, fail: 403 });
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    const board = runtime.boardController(temp);
    board.createStack('Ideas');
    await runtime.boards.flush();
    await Promise.all([board.persisted(), runtime.boards.persisted()]);
    const [conflict] = conflictsOf(runtime);
    const { seen, spy, batch } = batchesOf(records);
    spy.mockImplementationOnce(() => Promise.reject(new Error('disk full')));
    await expect(runtime.store.conflicts.resolve(conflict.id, { kind: 'option', option: 'discard' })).rejects.toThrow();
    expect(runtime.boards.getSnapshot()).toMatchObject({ pending: 1, boards: [expect.objectContaining({ id: temp })] });
    expect(await records.scan(opPrefix(temp))).toHaveLength(1);
    expect(conflictsOf(runtime)).toHaveLength(1);
    expect((await records.get<{ ops: unknown[] }>('boardcreates'))?.ops).toHaveLength(1);
    // Its open screen keeps a live controller.
    expect(runtime.boardController(temp)).toBe(board);
    board.createStack('More');
    expect(board.getSnapshot().pending).toBe(2);
    await board.persisted();

    spy.mockImplementation(async (puts, deletes) => {
      seen.push({ puts: [...puts], deletes: [...(deletes ?? [])] });
      return batch(puts, deletes);
    });
    await runtime.store.conflicts.resolve(conflict.id, { kind: 'option', option: 'discard' });
    const clear = seen.find((b) => b.deletes.some((k) => k.startsWith(opPrefix(temp))));
    expect(clear?.puts).toContainEqual({ key: 'boardcreates', value: { ops: [], moves: [] } });
    expect(runtime.boards.getSnapshot()).toMatchObject({ pending: 0, boards: [] });
    expect(await records.scan(opPrefix(temp))).toEqual([]);
  });

  test('a start clears the records of a board no create knows (a discard an older build cut short) and logs it', async () => {
    const records = new MemorySyncStore();
    const temp = -5000;
    await records.batch([
      { key: 'boardcreates', value: { ops: [], moves: [] } },
      { key: opKey(temp, 1), value: { op: { kind: 'createStack', tempId: -7, title: 'a', order: 0, opId: 'x', attempts: 0 }, what: 'add the column "a"' } },
      { key: idsKey(temp), value: { ids: [] } },
    ]);
    const log = jest.fn();
    const { runtime } = world(records, undefined, log);
    await runtime.hydrate();
    expect(await records.scan(opPrefix(temp))).toEqual([]);
    expect(await records.get(idsKey(temp))).toBeUndefined();
    expect([...runtime.controllers.keys()]).toEqual([]);
    expect(runtime.pendingCount()).toBe(0);
    expect(log).toHaveBeenCalledWith('boards: cleared the records of a board no create knows');
  });

  test.each(['deleteBoard', 'archiveBoard'] as const)('%s on a board not created yet cancels its create and its queue', async (removal) => {
    const { runtime, net, records, posts } = world();
    await runtime.hydrate();
    net.offline = true;
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    const board = runtime.boardController(temp);
    board.createStack('To do');
    board[removal]();
    await settle();
    expect(runtime.boards.getSnapshot()).toMatchObject({ pending: 0, boards: [] });
    expect(runtime.pendingCount()).toBe(0);
    net.offline = false;
    await runtime.boards.flush();
    await runtime.boards.persisted();
    expect(posts()).toEqual([]);
    expect(await records.scan(opPrefix(temp))).toEqual([]);
    expect(await records.get('boardcreates')).toEqual({ ops: [], moves: [] });
  });
});

describe('the board list\'s own troubles', () => {
  test('unreadable creates: a new board is refused with the reason, and the account\'s status line shows it', async () => {
    const records = new MemorySyncStore();
    await records.batch([{ key: 'boardcreates', value: { nonsense: true } }]);
    const { runtime } = world(records);
    await runtime.hydrate();
    expect(() => runtime.boards.create({ title: 'Trip', color: '34C759' })).toThrow("Boards created on this device couldn't be read.");
    expect(runtime.store.getSnapshot().storageError).toBe("Boards created on this device couldn't be read.");
    expect(runtime.boards.getSnapshot().boards).toEqual([]);
  });

  test('a create waiting on server trouble stalls the account (the sync backoff retries) until it is sent', async () => {
    const { runtime, net } = world();
    await runtime.hydrate();
    expect(runtime.boards.stalled()).toBe(false);
    await runtime.boards.refresh(); // a listing: the create is stamped over it
    net.faults.push({ method: 'POST', path: /^\/boards$/, fail: 503 });
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    await runtime.boards.flush();
    expect(runtime.boards.current(temp)).toBe(temp);
    expect(runtime.boards.stalled()).toBe(true);
    expect(runtime.stalled()).toBe(true);
    await runtime.boards.flush();
    expect(runtime.boards.current(temp)).toBeGreaterThan(0);
    expect(runtime.boards.stalled()).toBe(false);
    expect(runtime.stalled()).toBe(false);
  });

  test('a create is stamped only over a live listing: a board with its title and colour made elsewhere is not adopted', async () => {
    const server = new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' } });
    const other = server.addBoard({ title: 'Trip', color: '34C759' });
    const { runtime, cloud } = world(new MemorySyncStore(), server);
    await runtime.hydrate();
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    await runtime.boards.flush();
    const id = runtime.boards.current(temp);
    expect(id).toBeGreaterThan(0);
    expect(id).not.toBe(other);
    expect((await cloud.listBoards()).filter((b) => b.title === 'Trip')).toHaveLength(2);
  });
});

test('a controller asked for while its board moves to its id is the moving one (the demo, without records)', async () => {
  const server = new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' }, now: () => NOW });
  const api = new MemoryDeckStore(server);
  const boards = new BoardListController({ api });
  const controllers = new Map<number, DeckBoardController>();
  const make = (id: number) => {
    const at = boards.controllerId(id);
    let controller = controllers.get(at);
    if (!controller) controllers.set(at, controller = new DeckBoardController(api, { ...boards.board(id)!, id: at }));
    return controller;
  };
  let release!: () => void;
  let during: DeckBoardController | undefined;
  boards.attach({
    created: async (temp, id, _board, done) => {
      const controller = controllers.get(temp)!;
      const created = controller.boardCreated.bind(controller);
      jest.spyOn(controller, 'boardCreated').mockImplementationOnce(async (to, batch) => {
        during = make(temp);
        await new Promise<void>((resolve) => { release = resolve; });
        return created(to, batch);
      });
      await boards.moveController(controllers, controller, temp, id, done);
    },
    discarded: async () => {},
  });
  const temp = boards.create({ title: 'Trip', color: '34C759' });
  const board = make(temp);
  const flushed = boards.flush();
  await settle();
  release();
  await flushed;
  expect(during).toBe(board);
  expect(controllers.get(boards.current(temp))).toBe(board);
});

describe('fix round 2', () => {
  test('a cancel whose batch fails stops the worker and says so; the next flush tries once more', async () => {
    const { runtime, net, records } = world();
    await runtime.hydrate();
    net.offline = true;
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    const board = runtime.boardController(temp);
    board.createStack('To do');
    await settle();
    await board.persisted();
    const batch = records.batch.bind(records);
    let failing = true;
    let failed = 0;
    jest.spyOn(records, 'batch').mockImplementation(async (puts, deletes) => {
      if (failing && (deletes ?? []).some((k) => k.startsWith(opPrefix(temp)))) {
        failed++;
        throw new Error('disk full');
      }
      return batch(puts, deletes);
    });
    board.deleteBoard();
    await settle(100);
    expect(failed).toBeGreaterThan(0);
    expect(failed).toBeLessThan(3);
    expect(runtime.boards.getSnapshot().storage).toBe("Changes couldn't be saved on this device.");
    expect(runtime.store.getSnapshot().storageError).toBe("Changes couldn't be saved on this device.");
    const before = failed;
    await runtime.boards.flush();
    await settle(100);
    expect(failed - before).toBe(1);
    failing = false;
    await runtime.boards.flush();
    await settle();
    expect(runtime.boards.getSnapshot()).toMatchObject({ pending: 0, boards: [] });
    expect(runtime.boards.getSnapshot().storage).toBeUndefined();
    expect(await records.scan(opPrefix(temp))).toEqual([]);
  });

  test('a temporary board whose records can\'t be read doesn\'t move: they survive a restart', async () => {
    const records = new MemorySyncStore();
    const temp = -5000;
    await records.batch([
      { key: 'boardcreates', value: { ops: [{ kind: 'createBoard', tempId: temp, title: 'Trip', color: '34C759', opId: 'c', attempts: 0 }], moves: [] } },
      { key: opKey(temp, 2), value: { op: { kind: 'createStack', tempId: -7, title: 'a', order: 0, opId: 'x', attempts: 0 }, what: 'add the column "a"' } },
    ]);
    // The store replaces its row map on every batch: read it afresh.
    const raw = () => (records as unknown as { rows: Map<string, string> }).rows;
    raw().set(opKey(temp, 1), '{nope');
    const first = world(records);
    await first.runtime.hydrate();
    await first.runtime.boards.flush();
    await settle();
    expect(first.runtime.boards.getSnapshot().boards).toEqual([expect.objectContaining({ id: temp })]);
    expect((await records.get<{ moves: unknown[] }>('boardcreates'))?.moves).toHaveLength(1);
    await first.runtime.boards.persisted();
    first.runtime.dispose();

    const again = world(records, first.server);
    await again.runtime.hydrate();
    await again.runtime.boards.flush();
    await settle();
    expect(raw().get(opKey(temp, 1))).toBe('{nope');
    expect(await records.get(opKey(temp, 2))).toBeDefined();
  });

  test('a Discard and a move at the same time: every row stored leaves the discarded create out', async () => {
    const server = new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' }, now: () => NOW });
    const api = new MemoryDeckStore(server);
    const records = new MemorySyncStore();
    const center = new ConflictCenter(records);
    const boards = new BoardListController({ api, records, conflicts: center });
    const rows: unknown[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    boards.attach({
      created: async (_temp, _id, _board, done) => {
        await held;
        rows.push(done.puts[0]?.value);
        await records.batch(done.puts, done.deletes);
      },
      discarded: async (_temp, done) => {
        rows.push(done.puts[0]?.value);
        await records.batch(done.puts, done.deletes);
      },
    });
    await boards.hydrate();
    const post = api.createBoard.bind(api);
    jest.spyOn(api, 'createBoard')
      .mockImplementationOnce(() => Promise.reject(new HttpError('refused', 403)))
      .mockImplementation(post);
    const refused = boards.create({ title: 'B', color: '0082C9' });
    boards.create({ title: 'A', color: '34C759' });
    const flushed = boards.flush();
    await settle();
    const [conflict] = center.getSnapshot().conflicts;
    expect(conflict).toBeDefined();
    const discarding = center.resolve(conflict.id, { kind: 'option', option: 'discard' });
    await settle();
    release();
    await Promise.all([flushed, discarding]);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.at(-1)).toEqual({ ops: [], moves: [] });
    expect(boards.getSnapshot().boards.map((b) => b.id)).not.toContain(refused);
  });
});

describe('fix round 3', () => {
  test('a board whose records can\'t be read doesn\'t hold up later creates; it shows, counts, and Discard clears it', async () => {
    const records = new MemorySyncStore();
    const temp = -5000;
    await records.batch([
      { key: 'boardcreates', value: { ops: [{ kind: 'createBoard', tempId: temp, title: 'Trip', color: '34C759', opId: 'c', attempts: 0 }], moves: [] } },
      { key: opKey(temp, 2), value: { op: { kind: 'createStack', tempId: -7, title: 'a', order: 0, opId: 'x', attempts: 0 }, what: 'add the column "a"' } },
    ]);
    // The store replaces its row map on every batch: read it afresh.
    const raw = () => (records as unknown as { rows: Map<string, string> }).rows;
    raw().set(opKey(temp, 1), '{nope');
    const { runtime, posts } = world(records);
    await runtime.hydrate();
    await runtime.boards.flush();
    await settle();
    const second = runtime.boards.create({ title: 'Second', color: '0082C9' });
    await runtime.boards.flush();
    await settle();
    expect(posts()).toEqual(['POST /boards', 'POST /boards']);
    expect(runtime.boards.current(second)).toBeGreaterThan(0);
    const stuck = runtime.boards.current(temp);
    expect(stuck).toBe(temp);
    expect(runtime.boards.getSnapshot().storage).toMatch(/couldn't be read/);
    expect(runtime.boards.getSnapshot().pending).toBe(1);
    expect(runtime.store.getSnapshot().storageError).toMatch(/couldn't be read/);
    const [conflict] = conflictsOf(runtime);
    expect(conflict).toMatchObject({
      owner: { kind: 'boards' }, kind: 'readOnly', object: { type: 'board', title: 'Trip' },
      options: [{ id: 'discard', label: 'Discard' }], detail: { texts: expect.arrayContaining(['Trip']), reason: 'unreadable' },
    });

    await runtime.store.conflicts.resolve(conflict.id, { kind: 'option', option: 'discard' });
    await runtime.boards.persisted();
    expect(raw().has(opKey(temp, 1))).toBe(false);
    expect(await records.scan(opPrefix(temp))).toEqual([]);
    expect(runtime.boards.getSnapshot()).toMatchObject({ pending: 0, storage: undefined });
    expect(runtime.boards.getSnapshot().boards.map((b) => b.id)).not.toContain(temp);
    expect((await records.get<{ moves: unknown[] }>('boardcreates'))?.moves).toEqual([]);
    expect(conflictsOf(runtime)).toEqual([]);
  });

  async function heldAndFailedDrop() {
    const env = world();
    await env.runtime.hydrate();
    env.net.faults.push({ method: 'POST', path: /^\/boards$/, fail: 403 });
    const temp = env.runtime.boards.create({ title: 'Trip', color: '34C759' });
    const board = env.runtime.boardController(temp);
    board.createStack('Ideas');
    await env.runtime.boards.flush();
    await Promise.all([board.persisted(), env.runtime.boards.persisted()]);
    const batch = env.records.batch.bind(env.records);
    const spy = jest.spyOn(env.records, 'batch').mockImplementation(async (puts, deletes) => {
      if ((deletes ?? []).some((k) => k.startsWith(opPrefix(temp)))) throw new Error('disk full');
      return batch(puts, deletes);
    });
    board.deleteBoard();
    await settle(60);
    expect(env.runtime.boards.getSnapshot().storage).toBe("Changes couldn't be saved on this device.");
    spy.mockImplementation(batch);
    return { ...env, temp };
  }

  test('a held create whose drop failed: Discard clears the storage trouble', async () => {
    const { runtime } = await heldAndFailedDrop();
    const [conflict] = conflictsOf(runtime);
    await runtime.store.conflicts.resolve(conflict.id, { kind: 'option', option: 'discard' });
    expect(runtime.boards.getSnapshot()).toMatchObject({ pending: 0, boards: [], storage: undefined });
  });

  test('a held create whose drop failed is dropped by the next flush', async () => {
    const { runtime, records, temp } = await heldAndFailedDrop();
    await runtime.boards.flush();
    await settle();
    expect(runtime.boards.getSnapshot()).toMatchObject({ pending: 0, boards: [], storage: undefined });
    expect(conflictsOf(runtime)).toEqual([]);
    expect(await records.scan(opPrefix(temp))).toEqual([]);
  });

  test('a controller made for the board while its Discard is stored is disposed with it', async () => {
    const { runtime, net, records } = world();
    await runtime.hydrate();
    net.faults.push({ method: 'POST', path: /^\/boards$/, fail: 403 });
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    await runtime.boards.flush();
    await runtime.boards.persisted();
    const [conflict] = conflictsOf(runtime);
    const batch = records.batch.bind(records);
    let release!: () => void;
    let made: DeckBoardController | undefined;
    jest.spyOn(records, 'batch').mockImplementation(async (puts, deletes) => {
      // The Discard's batch: the board list without the create.
      if (!made && puts.some((p) => p.key === 'boardcreates' && (p.value as { ops: unknown[] }).ops.length === 0)) {
        made = runtime.boardController(temp);
        await new Promise<void>((resolve) => { release = resolve; });
      }
      return batch(puts, deletes);
    });
    const discarding = runtime.store.conflicts.resolve(conflict.id, { kind: 'option', option: 'discard' });
    await settle();
    expect(made).toBeDefined();
    release();
    await discarding;
    expect(runtime.controllers.has(temp)).toBe(false);
    expect(await made!.stored()).toBe(false);
  });

  test('Discard doesn\'t wait for a board controller whose own writes keep failing', async () => {
    const { runtime, net, records } = world();
    await runtime.hydrate();
    net.faults.push({ method: 'POST', path: /^\/boards$/, fail: 403 });
    const temp = runtime.boards.create({ title: 'Trip', color: '34C759' });
    const board = runtime.boardController(temp);
    await runtime.boards.flush();
    await Promise.all([board.persisted(), runtime.boards.persisted()]);
    const batch = records.batch.bind(records);
    jest.spyOn(records, 'batch').mockImplementation(async (puts, deletes) => {
      if (puts.some((p) => p.key.startsWith(opPrefix(temp)))) throw new Error('disk full');
      return batch(puts, deletes);
    });
    board.createStack('Ideas');
    await settle();
    const [conflict] = conflictsOf(runtime);
    let done = false;
    const discarding = runtime.store.conflicts.resolve(conflict.id, { kind: 'option', option: 'discard' }).then(() => { done = true; });
    await settle(60);
    expect(done).toBe(true);
    await discarding;
    expect(runtime.boards.getSnapshot()).toMatchObject({ pending: 0, boards: [] });
    expect(await records.scan(opPrefix(temp))).toEqual([]);
    runtime.dispose();
  });
});
