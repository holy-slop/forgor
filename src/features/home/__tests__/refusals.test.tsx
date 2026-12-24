import { instrument } from '../../../data/__tests__/helpers/caldav';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { AccountStore } from '../../../data/accountStore';
import { createDemoDeckStore, createDemoStore, DEMO_LISTS, MemoryListCollections } from '../../../data/demo';
import { HttpError } from '../../../data/errors';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { useHome } from '../useHome';

/** FX6: Home names a list with refused writes, and its explicit refresh sends them again. */
test('Home surfaces a refusal; pull-to-refresh resends it, the automatic refresh does not', async () => {
  const todos = instrument(createDemoStore());
  const lists = new MemoryListCollections(DEMO_LISTS);
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ local, todos, lists });
  const services = { store, lists, deck: createDemoDeckStore(), meta: new LocalMeta(local) };
  let home!: ReturnType<typeof useHome>;
  const setBoards = () => {};
  function Probe({ active }: { active: boolean }) {
    home = useHome(services, setBoards, active);
    return null;
  }
  const root = createRoot();
  await act(async () => root.render(<Probe active />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  const url = DEMO_LISTS[1].url;
  const [uid] = Object.keys(store.controllerFor(url).getSnapshot().ui.tasks);
  todos.failWhen = (call) => call === `PUT ${uid}.ics` && new HttpError('Forbidden', 403);
  await act(async () => {
    store.dispatch(url, { type: 'rename', uid, title: 'Refused' });
    await store.flush();
  });
  expect(home.snapshot.refusedLists.map((r) => r.message)).toEqual([
    `Couldn’t save 1 change in ‘${DEMO_LISTS[1].displayName}’. Open the list to retry or revert it.`,
  ]);
  todos.failWhen = undefined;
  todos.calls.length = 0;
  // Returning to Home flushes, which leaves a refusal for the user to decide.
  await act(async () => root.render(<Probe active={false} />));
  await act(async () => root.render(<Probe active />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(todos.calls).not.toContain(`PUT ${uid}.ics`);
  await act(async () => home.refresh());
  expect(todos.calls).toContain(`PUT ${uid}.ics`);
  expect(home.snapshot.refusedLists).toEqual([]);
  await act(async () => root.unmount());
  store.dispose();
});
