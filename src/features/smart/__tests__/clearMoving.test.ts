import { A, B, setup } from '../../../data/__tests__/helpers/account';
import { ManualConnectivity } from '../../../data/sync/connectivity';
import { MemorySyncStore } from '../../../data/sync/store';
import { clearCompleted } from '../clearCompleted';

/** C6: Clear Completed leaves a subtree a queued move takes away alone (it is locked, not the list's to clear). */
test('Clear Completed skips the completed tasks of a queued move', async () => {
  const network = new ManualConnectivity(true);
  const { store } = setup({ options: { records: new MemorySyncStore(), connectivity: network } });
  await store.refresh();
  network.set(false);
  expect((await store.moveTask(A, 'trip', B)).placement).toBe('queued');
  network.set(true);

  expect(await clearCompleted(store, 0)).toBeUndefined();
  expect(store.controllerFor(A).getSnapshot().ui.tasks.bags).toBeDefined();
  expect(store.controllerFor(A).getSnapshot().notice).toBeUndefined();
});
