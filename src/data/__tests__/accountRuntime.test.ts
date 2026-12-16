import { authHeader } from '../account';
import { AccountRuntime, expiryMessage } from '../accountRuntime';
import { createDemoDeckStore } from '../demo';
import { DeckBoardController } from '../deck';
import { LocalMeta, MemoryKeyValueStore } from '../local';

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

it('pauses the rejected PUT and later edits, then drains both with renewed credentials', async () => {
  const { runtime, controller, add, request, expire } = setup();
  add('First');
  await new Promise(resolve => setImmediate(resolve));
  expect(expire).toHaveBeenCalledTimes(1);
  add('Second');
  const boards = runtime.deck.listBoards();
  await new Promise(resolve => setImmediate(resolve));
  expect(request).toHaveBeenCalledTimes(1);
  expect(expiryMessage(runtime.pending())).toBe('2 changes will sync after you sign in to this account.');
  expect(runtime.resume(renewed)).toBe(true);
  expect(runtime.store.controllerFor(url)).toBe(controller);
  await Promise.all([boards, runtime.store.flush()]);
  expect(runtime.pending()).toBe(0);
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
  expect(fresh.pending()).toBe(0);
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
  add('Task');
  await new Promise(resolve => setImmediate(resolve));
  expect(expiryMessage(runtime.pending())).toBe('1 change will sync after you sign in to this account.');
  controller.deleteBoard();
  await new Promise(resolve => setImmediate(resolve));
  expect(request).toHaveBeenCalledTimes(1);
  expect(runtime.pending()).toBe(2);
  runtime.resume(renewed);
  expect(runtime.controllers.get(board.id)).toBe(controller);
  await Promise.all([controller.flush(), runtime.store.flush()]);
  expect(runtime.pending()).toBe(0);
  expect(request.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
  expect(controller.getSnapshot().removed).toBe(true);
});

it('retries a late 401 without expiring the replacement session', async () => {
  const { runtime, request, expire, add } = setup();
  let rejectOld!: () => void;
  request.mockImplementationOnce(() => new Promise(resolve => {
    rejectOld = () => resolve(new Response(null, { status: 401 }));
  }));
  const boards = runtime.deck.listBoards();
  add('First');
  await new Promise(resolve => setImmediate(resolve));
  expect(expire).toHaveBeenCalledTimes(1);
  expect(runtime.resume(renewed)).toBe(true);
  rejectOld();
  await Promise.all([boards, runtime.store.flush()]);
  expect(expire).toHaveBeenCalledTimes(1);
  expect(runtime.pending()).toBe(0);
});
