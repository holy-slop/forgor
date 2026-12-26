import { createTodoIcs, parseTodo, type Task } from '../../model';
import { PreconditionFailedError } from '../caldav';
import { MemoryTodoStore } from '../memoryStore';
import { instrument } from './helpers/caldav';

const HOME = 'memory://test/';
const A = `${HOME}a/`;
const B = `${HOME}b/`;
const NOW = new Date('2026-12-15T12:00:00Z');

const ics = (uid: string, extra: Partial<Task> = {}) =>
  createTodoIcs({ uid, title: uid, tags: [], completed: false, sortOrder: 1024, ...extra }, NOW);

describe('MemoryTodoStore with several lists', () => {
  it('keeps lists apart; unknown lists are refused', async () => {
    const store = new MemoryTodoStore(A, [B]);
    store.seed('x', ics('x'));
    store.seed('y', ics('y'), B);
    expect((await store.listTodos(A)).map((o) => o.url)).toEqual([`${A}x.ics`]);
    expect((await store.listTodos(B)).map((o) => o.url)).toEqual([`${B}y.ics`]);
    expect(store.icsOf('y', B)).toContain('UID:y');
    await expect(store.listTodos(`${HOME}c/`)).rejects.toThrow(/Unknown list/);
    store.addList(`${HOME}c/`);
    await expect(store.listTodos(`${HOME}c/`)).resolves.toEqual([]);
  });

  it('ctag changes with every write to that list only', async () => {
    const store = new MemoryTodoStore(A, [B]);
    const a0 = store.ctag(A);
    const b0 = store.ctag(B);
    const { url, etag } = await store.createTodo(A, 'x', ics('x'));
    const a1 = store.ctag(A);
    expect(a1).not.toBe(a0);
    expect(store.ctag(B)).toBe(b0);
    await store.updateTodo({ url, etag: etag! }, ics('x', { title: 'changed' }));
    expect(store.ctag(A)).not.toBe(a1);
  });
});

describe('MemoryTodoStore.moveTodo (Sabre-like MOVE, Overwrite: F)', () => {
  async function setup() {
    const store = instrument(new MemoryTodoStore(A, [B]));
    const url = store.seed('x', ics('x', { parentUid: 'p' }));
    const [obj] = await store.listTodos(A);
    store.calls.length = 0;
    return { store, url, obj };
  }

  it('moves the object to the same file name in the target, keeping ETag and data', async () => {
    const { store, url, obj } = await setup();
    const before = { a: store.ctag(A), b: store.ctag(B) };
    const res = await store.moveTodo(obj, B);
    expect(res).toEqual({ url: `${B}x.ics`, etag: obj.etag });
    expect(store.objects.has(url)).toBe(false);
    const [moved] = await store.listTodos(B);
    expect(moved).toEqual({ url: `${B}x.ics`, etag: obj.etag, ics: obj.ics });
    expect(parseTodo(moved.ics)!.task.parentUid).toBe('p'); // RELATED-TO untouched
    expect(await store.listTodos(A)).toEqual([]);
    expect(store.calls).toEqual(['MOVE x.ics', 'REPORT', 'REPORT']);
    expect(store.ctag(A)).not.toBe(before.a);
    expect(store.ctag(B)).not.toBe(before.b);
  });

  it('412 when the target URL exists; 409 when the target holds the UID under another name', async () => {
    const { store, obj } = await setup();
    store.seed('x', ics('other'), B);
    await expect(store.moveTodo(obj, B)).rejects.toBeInstanceOf(PreconditionFailedError);

    const other = new MemoryTodoStore(A, [B]);
    other.seed('x', ics('x'));
    other.seed('renamed', ics('x'), B);
    const [o] = await other.listTodos(A);
    await expect(other.moveTodo(o, B)).rejects.toMatchObject({ name: 'HttpError', status: 409 });
    expect(other.objects.has(`${A}x.ics`)).toBe(true);
  });

  it('404 when the object is gone; 409 when the target list does not exist', async () => {
    const { store, obj } = await setup();
    await expect(store.moveTodo(obj, `${HOME}nope/`)).rejects.toMatchObject({ status: 409 });
    store.objects.delete(obj.url);
    await expect(store.moveTodo(obj, B)).rejects.toMatchObject({ name: 'HttpError', status: 404 });
  });

  it('a failure injected for one call leaves the store unchanged', async () => {
    const { store, obj } = await setup();
    store.failNext = (call) => call === 'MOVE x.ics';
    await expect(store.moveTodo(obj, B)).rejects.toThrow(/Injected/);
    expect(store.objects.has(obj.url)).toBe(true);
    await expect(store.moveTodo(obj, B)).resolves.toMatchObject({ url: `${B}x.ics` });
  });
});

describe('MemoryTodoStore fault injection', () => {
  it('failWhen fails every matching call until cleared (e.g. offline)', async () => {
    const store = instrument(new MemoryTodoStore(A));
    store.failWhen = () => new TypeError('Network request failed');
    await expect(store.listTodos(A)).rejects.toThrow(TypeError);
    await expect(store.listTodos(A)).rejects.toThrow(TypeError);
    store.failWhen = undefined;
    await expect(store.listTodos(A)).resolves.toEqual([]);
  });

  it('the gate holds matching calls until released and fails the next match once', async () => {
    const store = instrument(new MemoryTodoStore(A));
    store.gate.hold((call) => call === 'REPORT');
    let answered = false;
    const pending = store.listTodos(A).then(() => (answered = true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answered).toBe(false);
    store.gate.release();
    await pending;
    store.gate.fail((call) => call === 'GET', new TypeError('Network request failed'));
    await expect(store.getTodo(`${A}x.ics`)).rejects.toThrow(TypeError);
    await expect(store.getTodo(`${A}x.ics`)).resolves.toBeNull();
  });

  it('failAfter applies the call, then fails it once (a lost response)', async () => {
    const store = instrument(new MemoryTodoStore(A, [B]));
    store.seed('x', ics('x'));
    const [obj] = await store.listTodos(A);
    store.failAfter = (call) => (call === 'MOVE x.ics' ? new TypeError('Network request failed') : false);
    await expect(store.moveTodo(obj, B)).rejects.toThrow(TypeError);
    expect(store.objects.has(`${B}x.ics`)).toBe(true);
    expect(store.failAfter).toBeUndefined();
  });

  it('MOVE answers without an ETag when returnEtags is false', async () => {
    const store = new MemoryTodoStore(A, [B]);
    store.seed('x', ics('x'));
    const [obj] = await store.listTodos(A);
    store.returnEtags = false;
    await expect(store.moveTodo(obj, B)).resolves.toEqual({ url: `${B}x.ics`, etag: undefined });
  });
});

/** The demo's hooks (the Demo menu's Fail Next Move, data/demo/server.ts): product code, unlike the test instrumentation above. */
describe('MemoryTodoStore demo hooks', () => {
  it('failNextMove fails the next MOVE once, leaving the object where it was', async () => {
    const store = new MemoryTodoStore(A, [B]);
    store.seed('x', ics('x'));
    const [obj] = await store.listTodos(A);
    const failure = new Error('Moving the task failed');
    store.failNextMove = failure;
    await expect(store.moveTodo(obj, B)).rejects.toBe(failure);
    expect(store.objects.has(`${A}x.ics`)).toBe(true);
    expect(store.failNextMove).toBeUndefined();
    await expect(store.moveTodo(obj, B)).resolves.toMatchObject({ url: `${B}x.ics` });
  });

  it('failNextMove survives a test seam assigned later', async () => {
    const store = instrument(new MemoryTodoStore(A, [B]));
    store.seed('x', ics('x'));
    const [obj] = await store.listTodos(A);
    store.failNextMove = new Error('Moving the task failed');
    store.beforeRequest = () => undefined;
    await expect(store.moveTodo(obj, B)).rejects.toThrow('Moving the task failed');
  });

  it('tamperDelete deletes as another client does (the ctag changes)', () => {
    const store = new MemoryTodoStore(A);
    const url = store.seed('x', ics('x'));
    const before = store.ctag(A);
    store.tamperDelete(url);
    expect(store.objects.has(url)).toBe(false);
    expect(store.ctag(A)).not.toBe(before);
  });
});
