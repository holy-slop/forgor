import { AccountRuntime } from '../../accountRuntime';
import { HttpError } from '../../errors';
import { LocalMeta, MemoryKeyValueStore } from '../../local';
import { conflictId } from '../../sync/conflicts';
import { MemorySyncStore } from '../../sync/store';
import { DeckBoardController } from '../boardController';
import { BoardListController, moveController } from '../boardList';
import { boardKey, commentsKey, idsKey, opKey, opPrefix } from '../boardRecords';
import { MemoryDeckServer } from '../memoryServer';
import { MemoryDeckStore } from '../memoryStore';

/**
 * D5: the board list works offline (spec decisions 8 and 11, "Connectivity and scheduling",
 * catalogue #47 and #48). Boards are cached; a board created offline gets a temporary id and its
 * own queue waits until the create has its server id, then its records and route follow; a full
 * sync caches the stacks of every changed board; a board that lost the rights its queued changes
 * need waits on a readOnly conflict.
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
function world(records = new MemorySyncStore(), server = new MemoryDeckServer({ user: { uid: 'user', displayName: 'User' }, now: () => NOW })) {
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
  const runtime = new AccountRuntime(account, { local, meta: new LocalMeta(local), records }, jest.fn(), request);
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
    // The board create waits (status line); the board's own changes wait in its queue.
    expect(runtime.store.getSnapshot().waitingCount).toBe(1);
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
      detail: { texts: expect.arrayContaining(['Trip']) },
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
    created: async (temp, id) => {
      const controller = controllers.get(temp);
      if (controller) await moveController(controllers, controller, temp, id);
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
