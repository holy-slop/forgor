import type { ListCollections, TaskListInfo, TodoStore } from '../../../src/data/caldav';
import { MemoryTodoStore } from '../../../src/data/memoryStore';
import {
  assertTestList,
  assertTestName,
  createTestList,
  findTestList,
  OutsideTestScopeError,
  testScopedLists,
  testScopedStore,
} from '../testScope';

const HOME = 'https://cloud.test/remote.php/dav/calendars/u/';
const TEST = `${HOME}spike-test/`;
const THROWAWAY = `${HOME}spike-test-tmp/`;
const PERSONAL = `${HOME}personal/`;

/** Collections without a server display name; `displayName` is the slug fallback for the UI. */
const NAMELESS = `${HOME}Spike%20Test/`;
const BLANK = `${HOME}Spike%20Test%2042/`;

const LISTS: TaskListInfo[] = [
  { readOnly: false, url: TEST, displayName: 'Spike Test', serverDisplayName: 'Spike Test' },
  { readOnly: false, url: THROWAWAY, displayName: 'Spike Test 42', serverDisplayName: 'Spike Test 42' },
  { readOnly: false, url: PERSONAL, displayName: 'Personal', serverDisplayName: 'Personal' },
  { readOnly: false, url: NAMELESS, displayName: 'Spike Test' },
  { readOnly: false, url: BLANK, displayName: 'Spike Test 42', serverDisplayName: '   ' },
];

/** A store that records the exact arguments the guard forwards. */
function recordingStore() {
  const forwarded: unknown[][] = [];
  const store: TodoStore = {
    listTodos: async () => [],
    getTodo: async () => null,
    createTodo: async (collectionUrl, uid, ics) => {
      forwarded.push(['create', collectionUrl, uid, ics]);
      return { url: `${collectionUrl}${uid}.ics`, etag: '"1"' };
    },
    updateTodo: async (obj, ics) => {
      forwarded.push(['update', obj.url, obj.etag, ics]);
      return { etag: '"2"' };
    },
    deleteTodo: async (obj) => {
      forwarded.push(['delete', obj.url, obj.etag]);
    },
    moveTodo: async (obj, targetListUrl) => {
      forwarded.push(['move', obj.url, obj.etag, targetListUrl]);
      return { url: `${targetListUrl}${obj.url.split('/').pop()}`, etag: obj.etag };
    },
  };
  return { forwarded, store: testScopedStore(store, async () => LISTS) };
}

function setup(lists: () => TaskListInfo[] = () => LISTS) {
  const inner = new MemoryTodoStore(TEST, [THROWAWAY, PERSONAL]);
  const lookups: number[] = [];
  const store = testScopedStore(inner, async () => {
    lookups.push(1);
    return lists();
  });
  return { inner, store, lookups };
}

describe('assertTestName', () => {
  it.each(['Spike Test', 'Spike Test 42', 'Spike Test – board'])('accepts %p', (name) => {
    expect(() => assertTestName(name)).not.toThrow();
  });

  it.each(['Personal', 'spike test', ' Spike Test', 'My Spike Test', 'Spike', ''])('refuses %p', (name) => {
    expect(() => assertTestName(name)).toThrow(OutsideTestScopeError);
  });

  it('never puts the refused name into the message (list names can be personal)', () => {
    expect(() => assertTestName('Personal')).toThrow(expect.objectContaining({ message: expect.not.stringContaining('Personal') }));
  });
});

describe('findTestList', () => {
  it('finds the list whose server display name is "Spike Test"', () => {
    expect(findTestList(LISTS)?.url).toBe(TEST);
  });

  it('ignores a collection without a server display name, even if its slug reads "Spike Test"', () => {
    expect(findTestList([LISTS[3], LISTS[4]])).toBeUndefined();
  });
});

describe('assertTestList', () => {
  const lookup = async () => LISTS;

  it('resolves a test list by URL (trailing slash optional)', async () => {
    await expect(assertTestList(lookup, TEST)).resolves.toMatchObject({ displayName: 'Spike Test' });
    await expect(assertTestList(lookup, THROWAWAY.slice(0, -1))).resolves.toMatchObject({ displayName: 'Spike Test 42' });
  });

  it.each([
    ['another list', PERSONAL],
    ['a collection that is not a task list', `${HOME}spike-test-other/`],
    ['a path that climbs out of the test list', `${TEST}../personal/`],
    ['the same path on another host', 'https://evil.test/remote.php/dav/calendars/u/spike-test/'],
    ['a relative URL', 'spike-test/'],
    ['a collection without a server display name (slug "Spike%20Test")', NAMELESS],
    ['a collection with a blank server display name', BLANK],
    ['the test list URL with a query', `${TEST}?q`],
    ['the test list URL with an empty query', `${TEST}?`],
    ['the test list URL with a fragment', `${TEST}#f`],
  ])('refuses %s', async (_, url) => {
    await expect(assertTestList(lookup, url)).rejects.toBeInstanceOf(OutsideTestScopeError);
  });
});

describe('testScopedStore', () => {
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => {
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => {
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('passes writes to a "Spike Test" list through', async () => {
    const { inner, store } = setup();
    const created = await store.createTodo(TEST, 'a', 'ICS-1');
    const updated = await store.updateTodo({ url: created.url, etag: created.etag! }, 'ICS-2');
    await store.deleteTodo({ url: created.url, etag: updated.etag! });
    expect(inner.calls).toEqual(['PUT-new a', 'PUT a.ics', 'DELETE a.ics']);
  });

  it('passes reads through without a lookup', async () => {
    const { inner, store, lookups } = setup();
    const url = inner.seed('x', 'ICS');
    await store.listTodos(TEST);
    await store.getTodo(url);
    expect(inner.calls).toEqual(['REPORT', 'GET']);
    expect(lookups).toHaveLength(0);
  });

  it.each([
    ['another list', `${PERSONAL}x.ics`],
    ['a collection that is not a task list', `${HOME}spike-test-other/x.ics`],
    ['a path that climbs out of the test list', `${TEST}../personal/x.ics`],
    ['an object nested below the test list', `${TEST}sub/x.ics`],
    ['the same path on another host', 'https://evil.test/remote.php/dav/calendars/u/spike-test/x.ics'],
  ])('refuses to update or delete in %s, before any request', async (_, url) => {
    const { inner, store } = setup();
    await expect(store.updateTodo({ url, etag: '"1"' }, 'ICS')).rejects.toBeInstanceOf(OutsideTestScopeError);
    await expect(store.deleteTodo({ url, etag: '"1"' })).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(inner.calls).toEqual([]);
  });

  it.each([
    ['another list', PERSONAL],
    ['a collection without a server display name', NAMELESS],
    ['a collection with a blank server display name', BLANK],
    // Without the trailing slash the store would resolve "<uid>.ics" against the parent: a PUT
    // outside the test list.
    ['the test list with a query and no trailing slash', `${TEST.slice(0, -1)}?q`],
    ['the test list with a query', `${TEST}?q`],
    ['the test list with an empty query', `${TEST.slice(0, -1)}?`],
    ['the test list with a fragment and no trailing slash', `${TEST.slice(0, -1)}#f`],
    ['the test list with a fragment', `${TEST}#f`],
  ])('refuses to create in %s, before any request', async (_, collectionUrl) => {
    const { inner, store } = setup();
    await expect(store.createTodo(collectionUrl, 'a', 'ICS')).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(inner.calls).toEqual([]);
  });

  it.each([
    ['a query', `${TEST}x.ics?q`],
    ['a query that looks like a path', `${TEST}x.ics?/../../personal/x.ics`],
    ['an empty query', `${TEST}x.ics?`],
    ['a fragment', `${TEST}x.ics#f`],
    ['an encoded slash in the object name', `${TEST}..%2Fpersonal%2Fx.ics`],
    ['an encoded backslash in the object name', `${TEST}..%5Cpersonal%5Cx.ics`],
    ['encoded dot segments', `${TEST}%2e%2e/personal/x.ics`],
    ['no object name', TEST],
    ['an object in a collection without a server display name', `${NAMELESS}x.ics`],
  ])('refuses to update or delete an object URL with %s, before any request', async (_, url) => {
    const { inner, store } = setup();
    await expect(store.updateTodo({ url, etag: '"1"' }, 'ICS')).rejects.toBeInstanceOf(OutsideTestScopeError);
    await expect(store.deleteTodo({ url, etag: '"1"' })).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(inner.calls).toEqual([]);
  });

  it.each(['a/b', 'a\\b', '../personal/x', ''])('refuses to create with the uid %p, before any request', async (uid) => {
    const { inner, store } = setup();
    await expect(store.createTodo(TEST, uid, 'ICS')).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(inner.calls).toEqual([]);
  });

  it('forwards the checked, canonical collection URL to create (trailing slash added)', async () => {
    const { forwarded, store } = recordingStore();
    await store.createTodo(TEST.slice(0, -1), 'a', 'ICS');
    await store.createTodo(`${HOME}personal/../spike-test`, 'b', 'ICS');
    expect(forwarded).toEqual([
      ['create', TEST, 'a', 'ICS'],
      ['create', TEST, 'b', 'ICS'],
    ]);
  });

  it('forwards the checked, canonical object URL to update and delete', async () => {
    const { forwarded, store } = recordingStore();
    await store.updateTodo({ url: `${HOME}personal/../spike-test/x.ics`, etag: '"1"' }, 'ICS');
    await store.deleteTodo({ url: `${TEST}y.ics`, etag: '"2"' });
    expect(forwarded).toEqual([
      ['update', `${TEST}x.ics`, '"1"', 'ICS'],
      ['delete', `${TEST}y.ics`, '"2"'],
    ]);
  });

  it('passes a move between two "Spike Test" lists through', async () => {
    const { inner, store } = setup();
    const url = inner.seed('m', 'ICS');
    await expect(store.moveTodo({ url, etag: '"1"' }, THROWAWAY)).resolves.toMatchObject({ url: `${THROWAWAY}m.ics` });
    expect(inner.calls).toEqual(['MOVE m.ics']);
  });

  it.each([
    ['out of a test list into another list', `${TEST}m.ics`, PERSONAL],
    ['out of another list into a test list', `${PERSONAL}m.ics`, TEST],
    ['into a collection without a server display name', `${TEST}m.ics`, NAMELESS],
    ['into a target URL with a query', `${TEST}m.ics`, `${THROWAWAY}?q`],
    ['an object URL with an encoded slash', `${TEST}..%2Fpersonal%2Fm.ics`, THROWAWAY],
  ])('refuses a move %s, before any request', async (_, url, target) => {
    const { inner, store } = setup();
    await expect(store.moveTodo({ url, etag: '"1"' }, target)).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(inner.calls).toEqual([]);
  });

  it('forwards the checked, canonical object and target URLs to move', async () => {
    const { forwarded, store } = recordingStore();
    await store.moveTodo({ url: `${HOME}personal/../spike-test/x.ics`, etag: '"1"' }, THROWAWAY.slice(0, -1));
    expect(forwarded).toEqual([['move', `${TEST}x.ics`, '"1"', THROWAWAY]]);
  });

  it('looks the name up on every write: a list renamed away from "Spike Test" is refused', async () => {
    let name = 'Spike Test';
    const { inner, store } = setup(() => [{ readOnly: false, url: TEST, displayName: name, serverDisplayName: name }]);
    await store.createTodo(TEST, 'a', 'ICS');
    name = 'Groceries';
    await expect(store.createTodo(TEST, 'b', 'ICS')).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(inner.calls).toEqual(['PUT-new a']);
  });
});

describe('createTestList', () => {
  it('refuses a name outside the test scope before any request', async () => {
    const createTaskList = jest.fn();
    await expect(createTestList({ createTaskList }, 'Personal', 'personal')).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(createTaskList).not.toHaveBeenCalled();
  });

  it('creates a list whose name starts with "Spike Test"', async () => {
    const createTaskList = jest.fn(async () => THROWAWAY);
    await expect(createTestList({ createTaskList }, 'Spike Test 42', 'spike-test-tmp')).resolves.toBe(THROWAWAY);
    expect(createTaskList).toHaveBeenCalledWith('Spike Test 42', 'spike-test-tmp');
  });
});

describe('testScopedLists', () => {
  /** Collections that record every call they get (a write past the guard would show here). */
  function setup(lists: () => TaskListInfo[] = () => LISTS) {
    const calls: unknown[][] = [];
    const info = (url: string, displayName: string): TaskListInfo => ({ readOnly: false, url, displayName, serverDisplayName: displayName });
    const inner: ListCollections = {
      listTaskLists: async () => {
        calls.push(['list']);
        return lists();
      },
      createList: async (input, slug) => {
        calls.push(['create', input.displayName, slug]);
        return info(`${HOME}${slug ?? 'x'}/`, input.displayName);
      },
      updateList: async (url, patch) => {
        calls.push(['update', url, patch]);
        return info(url, patch.displayName ?? 'Spike Test');
      },
      deleteList: async (url) => void calls.push(['delete', url]),
    };
    const writes = () => calls.filter(([op]) => op !== 'list');
    return { calls, writes, lists: testScopedLists(inner, async () => lists()) };
  }

  it('passes the listing through', async () => {
    const { calls, lists } = setup();
    await expect(lists.listTaskLists()).resolves.toEqual(LISTS);
    expect(calls).toEqual([['list']]);
  });

  it('creates a list with a test name at a plain slug', async () => {
    const { writes, lists } = setup();
    await lists.createList({ displayName: 'Spike Test 7', color: '#FF0000' }, 'spike-test-7');
    await lists.createList({ displayName: 'Spike Test 8', color: '#FF0000' });
    expect(writes()).toEqual([['create', 'Spike Test 7', 'spike-test-7'], ['create', 'Spike Test 8', undefined]]);
  });

  it.each([
    ['a name outside the test scope', 'Groceries', 'groceries'],
    ['an empty slug', 'Spike Test 7', ''],
    ['a dot slug', 'Spike Test 7', '..'],
    ['a slug with a slash', 'Spike Test 7', 'a/b'],
    ['a slug with a backslash', 'Spike Test 7', 'a\\b'],
  ])('refuses a create with %s, before any request', async (_, name, slug) => {
    const { writes, lists } = setup();
    await expect(lists.createList({ displayName: name, color: '#FF0000' }, slug)).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(writes()).toEqual([]);
  });

  it('updates and deletes a "Spike Test" list at its checked, canonical URL', async () => {
    const { writes, lists } = setup();
    await lists.updateList(THROWAWAY.slice(0, -1), { color: '#00FF00' });
    await lists.updateList(`${HOME}personal/../spike-test-tmp/`, { displayName: 'Spike Test 43' });
    await lists.deleteList(THROWAWAY);
    expect(writes()).toEqual([
      ['update', THROWAWAY, { color: '#00FF00' }],
      ['update', THROWAWAY, { displayName: 'Spike Test 43' }],
      ['delete', THROWAWAY],
    ]);
  });

  it.each([
    ['another list', PERSONAL],
    ['a collection without a server display name', NAMELESS],
    ['a blank server display name', BLANK],
    ['a URL with a query', `${THROWAWAY}?q`],
    ['a URL that is not listed', `${HOME}unknown/`],
  ])('refuses an update or delete of %s, before any request', async (_, url) => {
    const { writes, lists } = setup();
    await expect(lists.updateList(url, { color: '#00FF00' })).rejects.toBeInstanceOf(OutsideTestScopeError);
    await expect(lists.deleteList(url)).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(writes()).toEqual([]);
  });

  it('refuses a rename of a test list to a name outside the test scope', async () => {
    const { writes, lists } = setup();
    await expect(lists.updateList(THROWAWAY, { displayName: 'Groceries' })).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(writes()).toEqual([]);
  });

  it('looks the list up on every write: one renamed away from "Spike Test" is refused', async () => {
    let name = 'Spike Test 42';
    const { writes, lists } = setup(() => [{ readOnly: false, url: THROWAWAY, displayName: name, serverDisplayName: name }]);
    await lists.updateList(THROWAWAY, { color: '#00FF00' });
    name = 'Groceries';
    await expect(lists.deleteList(THROWAWAY)).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(writes()).toEqual([['update', THROWAWAY, { color: '#00FF00' }]]);
  });
});
