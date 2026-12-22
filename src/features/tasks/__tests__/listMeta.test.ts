import { TaskListController } from '../../../data/taskListController';
import { MemoryTodoStore } from '../../../data/memoryStore';

import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { useListMeta } from '../useListMeta';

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
  const writes = jest.spyOn(meta, 'setListPrefs');
  const dispatch = jest.spyOn(controller, 'dispatch');
  const local = useListMeta(meta, controller);
  expect(local.ready).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(dispatch).toHaveBeenCalledWith({ type: 'setShowCompleted', value: true });
  expect(writes).not.toHaveBeenCalled();
});

test('preferences apply at once and are saved on this device', async () => {
  const meta = new LocalMeta(new MemoryKeyValueStore());
  const store = new MemoryTodoStore('memory://test/a/');
  const controller = new TaskListController(store, store.listUrl);
  const dispatch = jest.spyOn(controller, 'dispatch');
  const local = useListMeta(meta, controller);
  await new Promise((resolve) => setTimeout(resolve, 0));
  local.preferences({ sort: 'due', showCompleted: true });
  expect(dispatch).toHaveBeenCalledWith({ type: 'setShowCompleted', value: true });
  await local.flush();
  expect(await meta.getListPrefs(store.listUrl)).toEqual({ sort: 'due', showCompleted: true });
});
