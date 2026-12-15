import type { TaskListInfo } from '../../../src/data/caldav';
import { MemoryTodoStore } from '../../../src/data/memoryStore';
import {
  assertTestList,
  assertTestName,
  createTestList,
  OutsideTestScopeError,
  testScopedStore,
} from '../testScope';

const HOME = 'https://cloud.test/remote.php/dav/calendars/u/';
const TEST = `${HOME}spike-test/`;
const THROWAWAY = `${HOME}spike-test-tmp/`;
const PERSONAL = `${HOME}personal/`;

const LISTS: TaskListInfo[] = [
  { url: TEST, displayName: 'Spike Test' },
  { url: THROWAWAY, displayName: 'Spike Test 42' },
  { url: PERSONAL, displayName: 'Personal' },
];

function setup(lists: () => TaskListInfo[] = () => LISTS) {
  const inner = new MemoryTodoStore(TEST);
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

  it('refuses to create in another list, before any request', async () => {
    const { inner, store } = setup();
    await expect(store.createTodo(PERSONAL, 'a', 'ICS')).rejects.toBeInstanceOf(OutsideTestScopeError);
    expect(inner.calls).toEqual([]);
  });

  it('looks the name up on every write: a list renamed away from "Spike Test" is refused', async () => {
    let name = 'Spike Test';
    const { inner, store } = setup(() => [{ url: TEST, displayName: name }]);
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
