import { listFixture } from '../../__tests__/helpers/workspaceSource';
import { useListMeta } from '../useListMeta';

jest.mock('react', () => ({
  useState: (init: unknown) => [typeof init === 'function' ? init() : init, jest.fn()],
  useEffect: (effect: () => unknown) => effect(),
  useLayoutEffect: (effect: () => unknown) => effect(),
  useRef: (current: unknown) => ({ current }),
}));

test('delayed preferences keep gestures gated and do not write default metadata', async () => {
  const { meta, source: controller } = await listFixture([]);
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
  const { meta, source: controller, listId } = await listFixture([]);
  const dispatch = jest.spyOn(controller, 'dispatch');
  const local = useListMeta(meta, controller);
  await new Promise((resolve) => setTimeout(resolve, 0));
  local.preferences({ sort: 'due', showCompleted: true });
  expect(dispatch).toHaveBeenCalledWith({ type: 'setShowCompleted', value: true });
  await local.flush();
  expect(await meta.getListPrefs(listId)).toEqual({ sort: 'due', showCompleted: true });
});

test('preferences known without a read (loaded at launch or written since) apply at once', async () => {
  const { meta, source: controller, listId } = await listFixture([]);
  await meta.setListPrefs(listId, { sort: 'title', showCompleted: true });
  const read = jest.spyOn(meta, 'getListPrefs');
  const dispatch = jest.spyOn(controller, 'dispatch');
  const local = useListMeta(meta, controller);
  expect(local.ready).toBe(true);
  expect(local.sort).toBe('title');
  expect(dispatch).toHaveBeenCalledWith({ type: 'setShowCompleted', value: true });
  expect(read).not.toHaveBeenCalled();
});
