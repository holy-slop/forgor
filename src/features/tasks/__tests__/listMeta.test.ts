import { TaskListController } from '../../../data/taskListController';
import { MemoryTodoStore } from '../../../data/memoryStore';

import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { useListMeta } from '../useListMeta';

test('section deletion and prune commit together even when all subsequent writes fail', async () => {
  const kv = new MemoryKeyValueStore();
  const meta = new LocalMeta(kv);
  const old = [{ id: 'one', order: 1, name: 'One' }],
    map = { a: 'one' };
  await kv.set('sections:list', JSON.stringify({ version: 1, value: old }));
  await kv.set('membership:list', JSON.stringify({ version: 1, value: map }));
  expect(await meta.getMembership('list')).toEqual(map);
  const write = kv.set.bind(kv);
  const writes = jest.spyOn(kv, 'set').mockRejectedValue(new Error());
  await expect(meta.setSections('list', [])).rejects.toThrow();
  expect(await meta.getSections('list')).toEqual(old);
  expect(await meta.getMembership('list')).toEqual(map);
  writes.mockClear().mockImplementationOnce(write);
  await meta.setSections('list', []);
  expect(writes).toHaveBeenCalledTimes(1);
  const reopened = new LocalMeta(kv);
  expect(await reopened.getSections('list')).toEqual([]);
  expect(await reopened.getMembership('list')).toEqual({});
});

jest.mock('react', () => ({
  useState: (init: unknown) => [init, jest.fn()],
  useEffect: (effect: () => unknown) => effect(),
  useRef: (current: unknown) => ({ current }),
}));

test('delayed preferences keep gestures gated and do not write default metadata', async () => {
  const meta = new LocalMeta(new MemoryKeyValueStore());
  const store = new MemoryTodoStore('memory://test/a/');
  const controller = new TaskListController(store, store.listUrl);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.spyOn(meta, 'getListPrefs').mockImplementation(async () => {
    await wait;
    return { sort: 'title', showCompleted: true };
  });
  const writes = jest.spyOn(meta, 'setMembership');
  const dispatch = jest.spyOn(controller, 'dispatch');
  const local = useListMeta(meta, controller);
  expect(local.ready).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(dispatch).toHaveBeenCalledWith({ type: 'setShowCompleted', value: true });
  expect(writes).not.toHaveBeenCalled();
});

test('verified move removes only its source mapping including on retry', async () => {
  const meta = new LocalMeta(new MemoryKeyValueStore());
  const store = new MemoryTodoStore('memory://test/a/');
  const controller = new TaskListController(store, store.listUrl);
  await meta.setMembership(store.listUrl, { a: 'one', child: 'one', b: 'two' });
  const local = useListMeta(meta, controller);
  await new Promise((resolve) => setTimeout(resolve, 0));
  jest.spyOn(meta, 'setMembership').mockRejectedValueOnce(new Error());
  await expect(local.removeMoved(['a', 'child'])).rejects.toThrow();
  await meta.setMembership(store.listUrl, { a: 'one', child: 'one', b: 'three' });
  await local.removeMoved(['a', 'child']);
  expect(await meta.getMembership(store.listUrl)).toEqual({ b: 'three' });
});

test('overlapping section and membership updates retain both values', async () => {
  const meta = new LocalMeta(new MemoryKeyValueStore());
  const sections = [{ id: 'one', order: 1, name: 'One' }];
  await Promise.all([meta.setSections('list', sections), meta.setMembership('list', { a: 'one' })]);
  expect(await meta.getSections('list')).toEqual(sections);
  expect(await meta.getMembership('list')).toEqual({ a: 'one' });
});
