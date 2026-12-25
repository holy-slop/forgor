import { localSync } from '../../../data/sync/scheduler';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { AccountStore } from '../../../data/accountStore';
import { BoardListController } from '../../../data/deck';
import { createDemoDeckStore, createDemoStore, DEMO_LISTS, MemoryListCollections } from '../../../data/demo';
import { HttpError } from '../../../data/errors';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { useHome } from '../useHome';
import { accountSourceFor } from '../../../accountStoreSource';
import { instrument } from '../../../data/__tests__/helpers/caldav';
import { conflictId } from '../../../data/sync/conflicts';

/** No tag edit is pending here: Home never needs a board controller. */
const noController = () => { throw new Error('no board controller in this test'); };

/** FX6: a list with refused writes has a conflict (Try Again, Discard); Home's explicit refresh sends them again. */
test('a refusal becomes the list\'s conflict; pull-to-refresh resends it, the automatic refresh does not', async () => {
  const todos = instrument(createDemoStore());
  const lists = new MemoryListCollections(DEMO_LISTS);
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ local, todos, lists });
  const deck = createDemoDeckStore();
  const boards = new BoardListController({ api: deck });
  const services = { store, account: accountSourceFor(store), deck, meta: new LocalMeta(local), boards, sync: localSync(store, boards) };
  let home!: ReturnType<typeof useHome>;
  function Probe({ active }: { active: boolean }) {
    home = useHome(services, active, noController);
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
  const refusal = async () => {
    await store.collections.settled();
    return store.conflicts.getSnapshot().conflicts.find((c) => c.id === conflictId({ kind: 'collections' }, url, 'readOnly'));
  };
  expect((await refusal())?.options?.map((o) => o.label)).toEqual(['Try Again', 'Discard']);
  todos.failWhen = undefined;
  todos.calls.length = 0;
  // Returning to Home flushes, which leaves a refusal for the user to decide.
  await act(async () => root.render(<Probe active={false} />));
  await act(async () => root.render(<Probe active />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(todos.calls).not.toContain(`PUT ${uid}.ics`);
  await act(async () => home.refresh());
  expect(todos.calls).toContain(`PUT ${uid}.ics`);
  expect(await refusal()).toBeUndefined();
  await act(async () => root.unmount());
  store.dispose();
});
