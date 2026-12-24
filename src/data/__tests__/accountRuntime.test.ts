import { createTodoIcs } from '../../model';
import { CalDavTodoStore } from '../caldav';
import { AuthError } from '../errors';
import { authHeader } from '../account';
import { AccountRuntime, expiryMessage } from '../accountRuntime';
import { createDemoDeckStore } from '../demo';
import { DeckBoardController } from '../deck';
import { boardKey, opKey } from '../deck/boardRecords';
import { LocalMeta, MemoryKeyValueStore } from '../local';
import { conflictId } from '../sync/conflicts';
import { ManualConnectivity } from '../sync/connectivity';
import { MemorySyncStore } from '../sync/store';

const account = { server: 'https://example.test', loginName: 'user', appPassword: 'first' };
const renewed = { ...account, appPassword: 'second' };
const url = account.server + '/tasks/';

function setup() {
  const local = new MemoryKeyValueStore();
  const storage = { local, meta: new LocalMeta(local) };
  const expire = jest.fn();
  const request = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const valid = new Headers(init?.headers).get('authorization') === authHeader(renewed);
    return valid ? new Response('[]', { headers: { etag: '"saved"' } }) : new Response(null, { status: 401 });
  });
  const runtime = new AccountRuntime(account, storage, expire, request);
  const controller = runtime.store.controllerFor(url);
  function add(title: string) {
    controller.dispatch({ type: 'addAtEnd' });
    const uid = controller.getSnapshot().ui.editingUid!;
    controller.dispatch({ type: 'blurEdit', uid, title });
  }
  return { runtime, controller, add, request, expire, storage };
}

it('retains the rejected edit and later edits, then drains both with renewed credentials', async () => {
  const { runtime, controller, add, request, expire } = setup();
  add('First');
  await new Promise(resolve => setImmediate(resolve));
  expect(expire).toHaveBeenCalledTimes(1);
  add('Second');
  const boards = expect(runtime.deck.listBoards()).rejects.toBeInstanceOf(AuthError);
  await new Promise(resolve => setImmediate(resolve));
  expect(request).toHaveBeenCalledTimes(1);
  expect(expiryMessage(runtime.pendingCount())).toBe('2 changes will sync after you sign in to this account.');
  expect(runtime.resume(renewed)).toBe(true);
  expect(runtime.store.controllerFor(url)).toBe(controller);
  await Promise.all([boards, runtime.store.flush()]);
  expect(runtime.pendingCount()).toBe(0);
  const writes = request.mock.calls.slice(1).filter(([, init]) => init?.method === 'PUT');
  expect(writes.map(([, init]) => init?.body)).toEqual([
    expect.stringContaining('SUMMARY:First'), expect.stringContaining('SUMMARY:Second'),
  ]);
  expect(expire).toHaveBeenCalledTimes(1);
});

it.each([{ loginName: 'other' }, { server: 'https://other.test' }])('isolates a different account %p', async change => {
  const { runtime, add, request, storage } = setup();
  add('Private');
  await new Promise(resolve => setImmediate(resolve));
  const other = { ...renewed, ...change };
  expect(runtime.resume(other)).toBe(false);
  runtime.dispose();
  const fresh = new AccountRuntime(other, storage, jest.fn(), request);
  expect(fresh.pendingCount()).toBe(0);
  expect(fresh.store.getSnapshot().tasks).toEqual([]);
  expect(runtime.resume(renewed)).toBe(false);
  await new Promise(resolve => setImmediate(resolve));
  expect(request).toHaveBeenCalledTimes(1);
});

it('counts Deck operations alongside tasks and retains the board cache', async () => {
  const { runtime, add, request } = setup();
  const deck = createDemoDeckStore();
  const [board] = await deck.listBoards();
  const controller = new DeckBoardController(runtime.deck, board);
  runtime.controllers.set(board.id, controller);
  // The delete reads the board first; every other request answers an empty list.
  const answer = request.getMockImplementation()!;
  request.mockImplementation(async (input, init) => {
    const response = await answer(input, init);
    if (response.ok && String(input).endsWith(`/boards/${board.id}`) && (init?.method ?? 'GET') === 'GET') return Response.json(board);
    return response;
  });
  add('Task');
  await new Promise(resolve => setImmediate(resolve));
  expect(expiryMessage(runtime.pendingCount())).toBe('1 change will sync after you sign in to this account.');
  controller.deleteBoard();
  await new Promise(resolve => setImmediate(resolve));
  expect(request).toHaveBeenCalledTimes(1);
  expect(runtime.pendingCount()).toBe(2);
  runtime.resume(renewed);
  expect(runtime.controllers.get(board.id)).toBe(controller);
  await Promise.all([controller.flush(), runtime.store.flush()]);
  expect(runtime.pendingCount()).toBe(0);
  expect(request.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
  expect(controller.getSnapshot().removed).toBe(true);
});

it('rejects a late 401 without expiring the replacement session', async () => {
  const { runtime, request, expire, add } = setup();
  let rejectOld!: () => void;
  request.mockImplementationOnce(() => new Promise(resolve => {
    rejectOld = () => resolve(new Response(null, { status: 401 }));
  }));
  const boards = expect(runtime.deck.listBoards()).rejects.toBeInstanceOf(AuthError);
  add('First');
  await new Promise(resolve => setImmediate(resolve));
  expect(expire).toHaveBeenCalledTimes(1);
  expect(runtime.resume(renewed)).toBe(true);
  rejectOld();
  await Promise.all([boards, runtime.store.flush()]);
  expect(expire).toHaveBeenCalledTimes(1);
  expect(runtime.pendingCount()).toBe(0);
});

const tick = () => new Promise(resolve => setImmediate(resolve));

async function setupBoard() {
  const env = setup();
  const deck = createDemoDeckStore();
  const [board] = await deck.listBoards();
  env.request.mockImplementation(async (input, init) => {
    const path = String(input).split('/v1.0')[1];
    const data = await deck.server.transport({
      api: 'rest', path, method: init?.method as 'GET' | 'PUT',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify(data));
  });
  const boardWorker = new DeckBoardController(env.runtime.deck, board);
  env.runtime.controllers.set(board.id, boardWorker);
  await boardWorker.refresh();
  env.request.mockClear();
  const card = boardWorker.getSnapshot().stacks.flatMap(s => s.cards)[0];
  return { ...env, deck, boardWorker, card };
}

it('rebuilds the full PUT after expiry using the latest description', async () => {
  const { runtime, request, deck, boardWorker, card } = await setupBoard();
  // The op's GET answers; its PUT finds the session expired, and the renewed session runs the whole op again.
  request.mockImplementationOnce(request.getMockImplementation()!)
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  boardWorker.updateCard(card.id, { title: 'Edited' });
  await tick();
  deck.server.tamper(card.id, { description: 'Remote' });
  expect(runtime.resume(renewed)).toBe(true);
  await boardWorker.flush();
  expect(request.mock.calls.map(([, i]) => i?.method)).toEqual(['GET', 'PUT', 'GET', 'PUT']);
  expect(boardWorker.card(card.id)).toMatchObject({ title: 'Edited', description: 'Remote' });
});

it.each([401, 997])('retains a comment deletion on OCS %i', async statuscode => {
  const { runtime, request, expire, boardWorker, card } = await setupBoard();
  const envelope = (status: string) => new Response(JSON.stringify({ ocs: { meta: { status, statuscode } } }));
  request.mockResolvedValueOnce(envelope('failure')).mockResolvedValueOnce(envelope('ok'));
  const saved = boardWorker.writeComment(card.id, { kind: 'delete', id: 1 });
  await tick();
  expect(expire).toHaveBeenCalledTimes(1);
  expect(runtime.pendingCount()).toBe(1);
  runtime.resume(renewed);
  expect(await saved).toBe(true);
  await boardWorker.flush();
  expect(runtime.pendingCount()).toBe(0);
  expect(request.mock.calls.filter(([, i]) => i?.method === 'DELETE')).toHaveLength(2);
  expect(new Headers(request.mock.calls[1][1]?.headers).get('authorization')).toBe(authHeader(renewed));
});

it('blocks queued deletion synchronously while confirmed discard clears Keychain', async () => {
  const { runtime, request, boardWorker } = await setupBoard();
  let finish!: () => void;
  request.mockImplementationOnce(request.getMockImplementation()!).mockImplementationOnce(() =>
    new Promise(resolve => { finish = () => resolve(new Response(JSON.stringify(boardWorker.getSnapshot().board))); }));
  boardWorker.updateBoard({ title: 'Updated', color: '123456' });
  boardWorker.deleteBoard();
  await tick();
  let clear!: () => void;
  const cleanup = runtime.discard(() => new Promise<void>(resolve => { clear = resolve; }));
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
  finish();
  await tick();
  expect(request.mock.calls.some(([, i]) => i?.method === 'DELETE')).toBe(false);
  clear();
  await cleanup;
});

it('counts the live board controllers\' queued ops once: in the waiting count and toward the Discard warning', async () => {
  const { runtime, request, boardWorker, card } = await setupBoard();
  request.mockRejectedValue(new TypeError('Network request failed'));
  boardWorker.updateCard(card.id, { title: 'Offline' });
  await boardWorker.flush();
  expect(boardWorker.getSnapshot().pending).toBe(1);
  expect(runtime.store.getSnapshot().waitingCount).toBe(1);
  expect(runtime.pendingCount()).toBe(1);
  runtime.controllers.delete(boardWorker.boardId); // its board went away
  expect(runtime.store.getSnapshot().waitingCount).toBe(0);
  expect(runtime.pendingCount()).toBe(0);
  runtime.dispose();
});

it('counts a Home creation through expiry until discard and counts queued moves', async () => {
  const { runtime, request } = setup();
  const creation = runtime.store.homeWrite(async () => {
    await runtime.deck.createBoard({ title: 'New', color: '123456' });
  });
  await tick();
  expect(runtime.pendingCount()).toBe(1);
  const move = runtime.store.moveTask(url, 'uid', url + 'other/');
  await tick();
  expect(runtime.pendingCount()).toBe(2);
  runtime.dispose();
  await Promise.allSettled([creation, move]);
  expect(request).toHaveBeenCalledTimes(1);
});

it('keeps bounded worker waiters across 30 renewals and aborts on disposal', async () => {
  const { runtime, controller, request, add } = setup();
  request.mockImplementationOnce((_, init) => new Promise((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  add('held');
  await tick();
  const worker = controller.flush();
  const then = jest.spyOn(worker, 'then');
  for (let i = 0; i < 30; i++) {
    const failed = expect(runtime.deck.listBoards()).rejects.toBeInstanceOf(AuthError);
    await tick();
    expect(runtime.resume({ ...account })).toBe(true);
    await failed;
  }
  expect(then.mock.calls.length).toBeLessThan(2);
  runtime.dispose();
  await worker;
});

it('kicks an idle dirty list once on renewal after an earlier offline failure', async () => {
  const { runtime, request, add } = setup();
  request.mockRejectedValueOnce(new TypeError('Network request failed'));
  add('Offline');
  await tick();
  await expect(runtime.deck.listBoards()).rejects.toBeInstanceOf(AuthError);
  // The failed write may have been out: the list is read (REPORT) before it is sent again.
  request.mockImplementationOnce(async () =>
    new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207, headers: { 'Content-Type': 'application/xml' } }));
  runtime.resume(renewed);
  await tick();
  await tick(); // the read, then the write
  expect(runtime.pendingCount()).toBe(0);
  expect(request).toHaveBeenCalledTimes(4);
  expect(request.mock.calls.map(([, init]) => init?.method).slice(-2)).toEqual(['REPORT', 'PUT']);
});

it('retries only the readback after a successful comment POST', async () => {
  const { runtime, request, boardWorker, card } = await setupBoard();
  const ok = (data: unknown) => new Response(JSON.stringify({ ocs: { data } }));
  // The card read (#50) answers from the server; then the listing, the user, the POST, and the readback expires.
  request.mockImplementationOnce(request.getMockImplementation()!)
    .mockResolvedValueOnce(ok([])).mockResolvedValueOnce(ok({ id: 'user' }))
    .mockResolvedValueOnce(ok({ id: 8, message: 'Hello', actorId: 'user' }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await boardWorker.writeComment(card.id, { kind: 'add', message: 'Hello' })).toBe(true);
  await tick();
  expect(runtime.pendingCount()).toBe(1);
  runtime.resume(renewed);
  await boardWorker.flush();
  expect(runtime.pendingCount()).toBe(0);
  expect(request.mock.calls.map(([, i]) => i?.method)).toEqual(['GET', 'GET', 'GET', 'POST', 'GET', 'GET']);
});

it('counts one move across MOVE and placement PUT, retrying only the failed step', async () => {
  const { runtime, request } = setup();
  const destination = account.server + '/other/';
  const listing = jest.spyOn(CalDavTodoStore.prototype, 'listTodos').mockImplementation(async list => {
    const uid = list === url ? 'moving' : 'existing';
    const ics = createTodoIcs({ uid, title: uid, sortOrder: 1, tags: [], completed: false }, new Date());
    return [{ url: list + uid + '.ics', etag: '"old"', ics }];
  });
  try {
    request.mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    const result = runtime.store.moveTask(url, 'moving', destination);
    await tick();
    expect(runtime.pendingCount()).toBe(1);
    expect(runtime.resume(renewed)).toBe(true);
    await tick();
    expect(request.mock.calls.map(([, i]) => i?.method)).toEqual(['MOVE', 'MOVE', 'PUT']);
    expect(runtime.pendingCount()).toBe(1);
    expect(runtime.resume(renewed)).toBe(true);
    expect((await result).placement).toBe('done');
    expect(runtime.pendingCount()).toBe(0);
  } finally {
    listing.mockRestore();
    runtime.dispose();
  }
});

it('resumes verification against the pre-POST baseline after a lost reply and expiry', async () => {
  const { runtime, request, boardWorker, card } = await setupBoard();
  const ok = (data: unknown) => new Response(JSON.stringify({ ocs: { data } }));
  const old = { id: 8, message: 'Hello', actorId: 'user' };
  request.mockImplementationOnce(request.getMockImplementation()!)
    .mockResolvedValueOnce(ok([old])).mockResolvedValueOnce(ok({ id: 'user' }))
    .mockRejectedValueOnce(new TypeError('Network request failed'))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(ok([old, { ...old, id: 9 }]));
  expect(await boardWorker.writeComment(card.id, { kind: 'add', message: 'Hello' })).toBe(true);
  await tick();
  expect(runtime.resume(renewed)).toBe(true);
  await boardWorker.flush();
  expect(request.mock.calls.filter(([, i]) => i?.method === 'POST')).toHaveLength(1);
  expect(boardWorker.getSnapshot().notice).toContain('may already be posted. Could not reach the server. A matching comment appeared.');
  expect(boardWorker.getSnapshot().refused).toHaveLength(1);
});

it('reloads an open board once after expiry', async () => {
  const { runtime, request, boardWorker } = await setupBoard();
  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  const read = expect(boardWorker.refresh()).resolves.toBeUndefined();
  await tick();
  expect(runtime.resume(renewed)).toBe(true);
  await read;
  expect(request).toHaveBeenCalledTimes(4);
  expect(boardWorker.getSnapshot().error).toBeUndefined();
});

it('reloads an open list once and preserves the active draft', async () => {
  const { runtime, request, controller } = setup();
  controller.dispatch({ type: 'addAtEnd' });
  const draft = controller.getSnapshot().ui.editingUid;
  request.mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207, headers: { 'Content-Type': 'application/xml' } }));
  const read = expect(controller.refresh()).resolves.toEqual(expect.any(Boolean));
  await tick();
  expect(runtime.resume(renewed)).toBe(true);
  await read;
  expect(request).toHaveBeenCalledTimes(2);
  expect(controller.getSnapshot()).toMatchObject({ loadedOnce: true, ui: { editingUid: draft } });
  expect(controller.getSnapshot().error).toBeUndefined();
});

it('counts placement once when an unrelated dirty target edit drains first', async () => {
  const { runtime, request } = setup();
  const destination = account.server + '/other/';
  const listing = jest.spyOn(CalDavTodoStore.prototype, 'listTodos').mockImplementation(async list => {
    const uid = list === url ? 'moving' : 'existing';
    const ics = createTodoIcs({ uid, title: uid, sortOrder: 1, tags: [], completed: false }, new Date());
    return [{ url: list + uid + '.ics', etag: '"old"', ics }];
  });
  try {
    const target = runtime.store.controllerFor(destination);
    await target.refresh();
    request.mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { headers: { etag: '"saved"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    target.dispatch({ type: 'rename', uid: 'existing', title: 'Edited' });
    await target.flush();
    const result = runtime.store.moveTask(url, 'moving', destination);
    await tick();
    expect(request.mock.calls.map(([, i]) => i?.method)).toEqual(['PUT', 'PUT', 'MOVE', 'PUT', 'PUT']);
    expect(target.getSnapshot().pending).toBe(1);
    expect(runtime.pendingCount()).toBe(1);
    expect(runtime.resume(renewed)).toBe(true);
    expect((await result).placement).toBe('done');
  } finally {
    listing.mockRestore();
    runtime.dispose();
  }
});

it('resumes the user lookup when the smart due feed falls back to assigned cards', async () => {
  const { runtime, request } = setup();
  const data = (body: unknown) => new Response(JSON.stringify(body));
  request.mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(data([{ id: 1, title: 'Board', labels: [] }]))
    .mockResolvedValueOnce(data([{ id: 2, cards: [{
      id: 3, title: 'Assigned', stackId: 2, duedate: '2026-01-02T10:00:00Z',
      assignedUsers: [{ participant: { uid: 'user' } }],
    }] }]))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(data({ ocs: { data: { id: 'user' } } }));
  const read = runtime.store.refreshDueItems();
  await tick();
  expect(runtime.resume(renewed)).toBe(true);
  await read;
  expect(runtime.store.getSnapshot().dueItems).toEqual([expect.objectContaining({ cardId: 3 })]);
  expect(runtime.store.getSnapshot().dueItemsError).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(5);
});

it('drops an older due fallback when a newer overview finishes first', async () => {
  const { runtime, request } = setup();
  const data = (body: unknown) => new Response(JSON.stringify(body));
  let finish!: () => void;
  request.mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(data([{ id: 1, title: 'Board', labels: [] }]))
    .mockResolvedValueOnce(data([{ id: 2, cards: [{
      id: 3, title: 'Assigned', stackId: 2, duedate: '2026-01-02T10:00:00Z',
      assignedUsers: [{ participant: { uid: 'user' } }],
    }] }]))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(data({ ocs: { data: { id: 'user' } } }));
    }));
  const read = runtime.store.refreshDueItems();
  await tick();
  expect(runtime.resume(renewed)).toBe(true);
  await tick();
  request.mockResolvedValueOnce(data({ ocs: { data: {} } }));
  await runtime.store.refreshDueItems();
  finish();
  await read;
  expect(runtime.store.getSnapshot().dueItems).toEqual([]);
  expect(runtime.store.getSnapshot().dueItemsError).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(6);
});

it.each(['missing', 'read-only'])('retains a dirty %s list through discovery until its conflict is discarded', async kind => {
  const { runtime, controller, request, add } = setup();
  const { store } = runtime;
  const list = { url, displayName: 'Groceries', readOnly: false };
  const listing = jest.spyOn(runtime.lists, 'listTaskLists').mockResolvedValueOnce([list])
    .mockResolvedValue(kind === 'missing' ? [] : [{ ...list, readOnly: true }]);
  request.mockImplementation(async (_, init) => {
    if (init?.method === 'PUT') return new Response(null, { status: 404 });
    if (init?.method === 'REPORT') return new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207 });
    return new Response(JSON.stringify({ ocs: { data: {} } }));
  });
  await store.refresh();
  add('Milk');
  await store.flush();
  if (kind === 'missing') {
    listing.mockImplementationOnce(async () => {
      await runtime.deck.listBoards();
      return [];
    });
    request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  }
  const read = store.refresh();
  await tick();
  if (kind === 'missing') expect(runtime.resume(renewed)).toBe(true);
  await read;
  await store.flush();
  await store.refresh();
  expect(runtime.pendingCount()).toBe(1);
  expect(store.controllerFor(url)).toBe(controller);
  expect(Object.values(controller.getSnapshot().ui.tasks)[0].title).toBe('Milk');
  await store.collections.settled();
  const id = conflictId({ kind: 'collections' }, url, kind === 'missing' ? 'containerGone' : 'readOnly');
  expect(store.conflicts.getSnapshot().conflicts.find((c) => c.id === id)).toMatchObject({
    object: { title: 'Groceries' }, options: expect.arrayContaining([{ id: 'discard', label: 'Discard' }]),
  });
  await store.conflicts.resolve(id, { kind: 'option', option: 'discard' });
  expect(runtime.pendingCount()).toBe(0);
  expect(store.conflicts.has(id)).toBe(false);
  expect(controller.getSnapshot().ui.tasks).toEqual({});
  if (kind === 'missing') expect(store.controllerFor(url)).not.toBe(controller);
});

it('keeps unsent text for a card omitted by a resumed refresh without posting', async () => {
  const { runtime, request, deck, boardWorker, card } = await setupBoard();
  boardWorker.setCommentDraft(card.id, ' Unsent text ');
  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  const read = boardWorker.refresh();
  await tick();
  expect(boardWorker.card(card.id)).toBeDefined();
  await deck.deleteCard({ boardId: boardWorker.getSnapshot().board.id, stackId: card.stackId, cardId: card.id });
  expect(runtime.resume(renewed)).toBe(true);
  await read;
  expect(boardWorker.card(card.id)).toBeUndefined();
  expect(boardWorker.commentDraft(card.id)).toBe(' Unsent text ');
  expect(boardWorker.commentDraft(card.id + 1)).toBe('');
  expect(request.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('counts placement once while verification waits for renewal', async () => {
  const { runtime, request } = setup();
  const destination = account.server + '/other/';
  const listing = jest.spyOn(CalDavTodoStore.prototype, 'listTodos').mockImplementation(async list => {
    const uid = list === url ? 'moving' : 'existing';
    const ics = createTodoIcs({ uid, title: uid, sortOrder: 1, tags: [], completed: false }, new Date());
    return [{ url: list + uid + '.ics', etag: '"old"', ics }];
  });
  try {
    request.mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockImplementationOnce(async () => {
        listing.mockImplementationOnce(async () => {
          await runtime.deck.listBoards();
          return [];
        });
        throw new TypeError('Network request failed');
      });
    const counts: number[] = [];
    runtime.store.subscribe(() => counts.push(runtime.pendingCount()));
    const result = runtime.store.moveTask(url, 'moving', destination);
    await tick();
    expect(runtime.store.controllerFor(destination).getSnapshot().pending).toBe(1);
    expect(runtime.pendingCount()).toBe(1);
    expect(Math.max(...counts)).toBe(1);
    runtime.resume(renewed);
    await result;
  } finally {
    listing.mockRestore();
    runtime.dispose();
  }
});

it('FX6 breaker ruling: the expiry prompt never counts kept titles as changes that will sync', async () => {
  const { runtime, controller, add } = setup();
  add('Queued');
  await new Promise(resolve => setImmediate(resolve)); // its PUT got 401: waits for sign-in
  const uid = Object.keys(controller.getSnapshot().ui.tasks)[0];
  controller.watchInput(() => ({ [uid]: 'Typed once' }));
  controller.setReadOnly(true, { preservePending: true }); // the list went away while typing
  controller.stageInput();
  controller.watchInput(() => ({ [uid]: 'Typed twice' }));
  controller.stageInput();
  expect(runtime.pendingCount()).toBe(3); // still unsaved work (sign-out warns about it)
  expect(runtime.keptCount()).toBe(2);
  expect(expiryMessage(runtime.pendingCount(), runtime.keptCount())).toBe(
    '1 change will sync after you sign in to this account. ' +
      '2 unsaved titles are kept on this device for copying; they won’t sync.',
  );
  controller.discardKept(controller.getSnapshot().kept[0].id);
  expect(expiryMessage(1, runtime.keptCount())).toBe(
    'Sign in again to continue syncing. 1 unsaved title is kept on this device for copying; it won’t sync.',
  );
  expect(expiryMessage(0, 0)).toBe('Sign in again to continue syncing.');
});

describe('the account records (C7)', () => {
  const list = { url, displayName: 'Tasks', readOnly: false };
  const multistatus = () =>
    new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207, headers: { 'Content-Type': 'application/xml' } });

  /** A store that can be made to fail its writes. */
  class FlakyStore extends MemorySyncStore {
    failing = false;
    override async batch(puts: { key: string; value: unknown }[], deletes?: string[]) {
      if (this.failing) throw new Error('disk full');
      return super.batch(puts, deletes);
    }
    get size() {
      return (this as unknown as { rows: Map<string, string> }).rows.size;
    }
  }

  function signIn(records: FlakyStore, connectivity = new ManualConnectivity(true), log?: (message: string) => void) {
    const local = new MemoryKeyValueStore();
    const storage = { local, meta: new LocalMeta(local), records, connectivity, log };
    let offline = false;
    let expired = false;
    const request = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (offline) throw new TypeError('Network request failed');
      if (expired) return new Response(null, { status: 401 });
      if (init?.method === 'REPORT') return multistatus();
      return new Response('[]', { headers: { etag: '"saved"' } });
    });
    const runtime = new AccountRuntime(renewed, storage, jest.fn(), request);
    jest.spyOn(runtime.lists, 'listTaskLists').mockResolvedValue([list]);
    const controller = runtime.store.controllerFor(url);
    return { runtime, controller, request, goOffline: () => (offline = true), expire: (on = true) => (expired = on), storage };
  }

  function add(controller: ReturnType<AccountRuntime['store']['controllerFor']>, title: string) {
    controller.dispatch({ type: 'addAtEnd' });
    const uid = controller.getSnapshot().ui.editingUid!;
    controller.dispatch({ type: 'blurEdit', uid, title });
  }

  it('a same-account sign-in resumes the unsent work from the records', async () => {
    const records = new FlakyStore();
    const first = signIn(records);
    await first.runtime.store.refresh();
    first.goOffline();
    add(first.controller, 'Offline');
    await first.runtime.store.flush();
    await first.controller.persisted();
    expect(first.runtime.pendingCount()).toBe(1);
    first.runtime.dispose(); // the app closed: nothing was discarded

    const again = signIn(records);
    again.goOffline();
    await again.runtime.hydrate();
    expect(again.runtime.pendingCount()).toBe(1);
    expect(Object.values(again.runtime.store.controllerFor(url).getSnapshot().ui.tasks).map((t) => t.title)).toEqual(['Offline']);
  });

  it('Discard clears the records; a retry that was waiting writes nothing back', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    try {
      const records = new FlakyStore();
      const connectivity = Object.assign(new ManualConnectivity(true), { dispose: jest.fn() });
      const { runtime, controller } = signIn(records, connectivity);
      await runtime.store.refresh();
      expect(records.size).toBeGreaterThan(0);
      records.failing = true;
      add(controller, 'Unsaved');
      await tick(); // its record failed: a retry is scheduled
      await runtime.discard(async () => {});
      expect(records.size).toBe(0);
      expect(connectivity.dispose).toHaveBeenCalledTimes(1);
      records.failing = false;
      jest.advanceTimersByTime(10 * 60_000);
      await tick();
      expect(records.size).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a failed clear rejects Discard (logged by category) and can be tried again', async () => {
    const records = new FlakyStore();
    const log = jest.fn();
    const { runtime } = signIn(records, undefined, log);
    await runtime.store.refresh();
    jest.spyOn(records, 'clear').mockRejectedValueOnce(new Error('disk full at /secret/path'));
    await expect(runtime.discard(async () => {})).rejects.toThrow();
    expect(log).toHaveBeenCalledWith("clearing the account's records failed: error");
    expect(log.mock.calls.flat().join()).not.toContain('secret');
    expect(records.size).toBeGreaterThan(0);
    await runtime.clearRecords();
    expect(records.size).toBe(0);
  });

  it('a board shows from its cache, and its queued changes come back at start (D2)', async () => {
    const records = new FlakyStore();
    const board = { id: 7, title: 'Board', color: '0082C9', archived: false, labels: [], canManage: true };
    const card = {
      id: 70, title: 'Card', description: '', stackId: 71, order: 0, duedate: null, done: null, archived: false,
      labels: [], commentsCount: 0, lastModified: 1, ownerUid: 'user',
    };
    await records.batch([{ key: boardKey(7), value: { board, stacks: [{ id: 71, title: 'To do', order: 0, cards: [card] }] } }]);
    const first = signIn(records);
    first.goOffline();
    const controller = first.runtime.boardController(7);
    expect(first.runtime.boardController(7)).toBe(controller);
    await controller.hydrate();
    expect(controller.getSnapshot()).toMatchObject({ loadedOnce: true, board: { title: 'Board' } });
    controller.updateCard(70, { title: 'Offline' });
    await controller.flush();
    await controller.persisted();
    expect(first.runtime.pendingCount()).toBe(1);
    first.runtime.dispose();

    const again = signIn(records);
    again.goOffline();
    await again.runtime.hydrate();
    expect(again.runtime.pendingCount()).toBe(1);
    expect(again.runtime.controllers.get(7)?.card(70)?.title).toBe('Offline');
    again.runtime.dispose();
  });

  it('at start a board hold whose conflict is missing is released; one whose conflict is there stays (D3)', async () => {
    const records = new FlakyStore();
    const board = { id: 7, title: 'Board', color: '0082C9', archived: false, labels: [], canManage: true };
    const card = (id: number) => ({
      id, title: `Card ${id}`, description: '', stackId: 71, order: id, duedate: null, done: null, archived: false,
      labels: [], commentsCount: 0, lastModified: 1, ownerUid: 'user',
    });
    const owner = { kind: 'board' as const, id: 7 };
    const kept = conflictId(owner, 'card:70', 'fields');
    const edit = (cardId: number, conflict: string, opId: string) => ({
      op: { kind: 'editCard', opId, attempts: 0, cardId, base: card(cardId), fields: { title: 'Mine' }, hold: { conflict } },
      what: 'save "Mine"',
    });
    await records.batch([
      { key: boardKey(7), value: { board, stacks: [{ id: 71, title: 'To do', order: 0, cards: [card(70), card(72)] }] } },
      { key: opKey(7, 1), value: edit(70, kept, 'a') },
      { key: opKey(7, 2), value: edit(72, conflictId(owner, 'card:72', 'fields'), 'b') },
      {
        key: `conflict/${kept}`,
        value: {
          id: kept, owner, kind: 'fields', object: { type: 'card', key: '70', title: 'Card 70', where: 'Board' },
          fields: [{ field: 'title', label: 'Title', type: 'text', base: 'Card 70', mine: 'Mine', cloud: 'Theirs' }],
          detectedAt: '2026-12-15T12:00:00.000Z',
        },
      },
    ]);
    const { runtime, goOffline } = signIn(records);
    goOffline();
    await runtime.hydrate();
    await tick();
    expect(runtime.controllers.get(7)?.getSnapshot().held).toEqual([70]);
    runtime.dispose();
  });

  it('board failures wait for the screen that presents them', () => {
    const { runtime } = signIn(new FlakyStore());
    const controller = runtime.boardController(7);
    const options = (controller as unknown as { options: { onWriteFailure(message: string): void } }).options;
    options.onWriteFailure('early');
    const seen: string[] = [];
    const stop = runtime.presentBoards({ onWriteFailure: (message) => seen.push(message) });
    options.onWriteFailure('late');
    stop();
    options.onWriteFailure('after');
    expect(seen).toEqual(['early', 'late']);
    runtime.dispose();
  });

  it('a renewed sign-in of the same account keeps the records', async () => {
    const records = new FlakyStore();
    const { runtime, expire } = signIn(records);
    await runtime.store.refresh();
    const before = records.size;
    expect(before).toBeGreaterThan(0);
    expire();
    await expect(runtime.deck.listBoards()).rejects.toBeInstanceOf(AuthError);
    expire(false);
    expect(runtime.resume({ ...renewed, appPassword: 'third' })).toBe(true);
    expect(records.size).toBe(before);
    runtime.dispose();
  });
});

it('keeps a tag edit made without a board listing across a restart, counts it as waiting, replays it after a listing and clears it at Discard', async () => {
  const local = new MemoryKeyValueStore();
  const records = new MemorySyncStore();
  const storage = { local, meta: new LocalMeta(local), records };
  const request = jest.fn(async () => new Response('[]'));
  const first = new AccountRuntime(account, storage, jest.fn(), request);
  await first.hydrate();
  await first.store.tagEdits.add({ from: 'work', to: 'Job' }, { planned: false });
  expect(first.store.getSnapshot().waitingCount).toBe(1);
  first.dispose();

  const second = new AccountRuntime(account, storage, jest.fn(), request);
  await second.hydrate();
  expect(second.store.getSnapshot().waitingCount).toBe(1);
  expect(second.pendingCount()).toBe(1);
  // A listing arrived: the edit is planned again (here no board has the tag) and forgotten.
  expect(await second.replayPendingTagEdits({ boards: [], since: 0 })).toBe(0);
  expect(second.store.getSnapshot().waitingCount).toBe(0);
  expect(await records.scan('tagedit/')).toEqual([]);

  await second.store.tagEdits.add({ from: 'home', to: null }, { planned: false });
  expect(await records.scan('tagedit/')).toHaveLength(1);
  await second.discard(async () => {});
  expect(await records.scan('tagedit/')).toEqual([]);
});

it('counts a remembered tag edit once: only while no board has its changes (a planned one counts as its boards’ ops)', async () => {
  const local = new MemoryKeyValueStore();
  const storage = { local, meta: new LocalMeta(local), records: new MemorySyncStore() };
  const runtime = new AccountRuntime(account, storage, jest.fn(), jest.fn(async () => new Response('[]')));
  await runtime.hydrate();
  // Planned onto a board: its queued ops count there, so the record adds nothing.
  await runtime.store.tagEdits.add({ from: 'work', to: 'Job' }, { planned: true });
  expect(runtime.store.getSnapshot().waitingCount).toBe(0);
  expect(runtime.pendingCount()).toBe(0);
  // Planned onto no board: only the record holds it.
  await runtime.store.tagEdits.add({ from: 'home', to: null }, { planned: false });
  expect(runtime.store.getSnapshot().waitingCount).toBe(1);
  expect(runtime.pendingCount()).toBe(1);
  expect(expiryMessage(runtime.pendingCount())).toBe('1 change will sync after you sign in to this account.');
  runtime.dispose();
});

it('makes no board controller after dispose', async () => {
  const { runtime, request } = setup();
  runtime.dispose();
  const calls = request.mock.calls.length;
  const controller = runtime.boardController(7);
  expect(runtime.controllers.size).toBe(0);
  controller.createStack('x');
  await controller.flush();
  expect(controller.getSnapshot().pending).toBe(0);
  expect(request.mock.calls.length).toBe(calls);
});
