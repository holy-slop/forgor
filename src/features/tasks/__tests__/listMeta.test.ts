import { TaskListController } from '../../../data/taskListController';
import { MemoryTodoStore } from '../../../data/memoryStore';

import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { saveSections, useListMeta } from '../useListMeta';

test.each(['setSections', 'setMembership'] as const)(
  'failed %s retains section and members',
  async (method) => {
    const meta = new LocalMeta(new MemoryKeyValueStore());
    const old = [{ id: 'one', order: 1, name: 'One' }],
      map = { a: 'one' };
    await meta.setSections('list', old);
    await meta.setMembership('list', map);
    jest.spyOn(meta, method).mockRejectedValueOnce(new Error());
    await expect(saveSections(meta, 'list', old, [], map)).rejects.toThrow();
    expect(await meta.getSections('list')).toEqual(old);
    expect(await meta.getMembership('list')).toEqual(map);
    await saveSections(meta, 'list', old, [], map);
    expect(await meta.getMembership('list')).toEqual({});
  },
);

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
  await meta.setMembership(store.listUrl, { a: 'one', b: 'two' });
  const local = useListMeta(meta, controller);
  await new Promise((resolve) => setTimeout(resolve, 0));
  jest.spyOn(meta, 'setMembership').mockRejectedValueOnce(new Error());
  await expect(local.removeMoved('a')).rejects.toThrow();
  await meta.setMembership(store.listUrl, { a: 'one', b: 'three' });
  await local.removeMoved('a');
  expect(await meta.getMembership(store.listUrl)).toEqual({ b: 'three' });
});
