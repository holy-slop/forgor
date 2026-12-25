import { accountSourceFor } from '../accountStoreSource';
import { A, B, setup } from '../data/__tests__/helpers/account';

test('the adapter over the old account store moves a task and reads the account', async () => {
  const { store } = setup();
  await store.refresh();
  const account = accountSourceFor(store);
  expect(account.lists()).toBe(store.getSnapshot().lists);
  expect(account.listSource(A)).toBe(store.controllerFor(A));
  expect(await account.moveTask(A, 'trip', B)).toEqual({ uid: 'trip' });
  expect(account.task(B, 'trip')).toBeDefined();
});

test('a move that did not complete rejects with the store\'s notice, which it takes', async () => {
  const { store } = setup();
  await store.refresh();
  const account = accountSourceFor(store);
  jest.spyOn(store, 'moveTask').mockResolvedValueOnce({ placement: 'none', moved: [], remaining: ['trip'], failed: { message: 'Refused' } });
  await expect(account.moveTask(A, 'trip', B)).rejects.toThrow('Refused');
  expect(store.getSnapshot().notice).toBeUndefined();
});
