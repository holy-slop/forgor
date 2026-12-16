import { Alert } from 'react-native';
import { AccountRuntime } from '../../../data/accountRuntime';
import { MemoryKeyValueStore, LocalMeta } from '../../../data/local';
import { confirmDiscard } from '../signOut';

it('warns for a Home POST alone, keeps it on Cancel and discards without sending on confirmation', async () => {
  const local = new MemoryKeyValueStore();
  const send = jest.fn(async () => new Response(null, { status: 401 }));
  const runtime = new AccountRuntime({ server: 'https://example.test', loginName: 'user', appPassword: 'a' },
    { local, meta: new LocalMeta(local) }, jest.fn(), send);
  const post = runtime.store.homeWrite(async () => {
    await runtime.deck.createBoard({ title: 'Board', color: '123456' });
  });
  await new Promise(resolve => setImmediate(resolve));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const cleanup = jest.fn(async () => {});
  const discard = async () => { await runtime.discard(cleanup); return true; };
  const cancel = confirmDiscard(runtime, discard);
  expect(alert.mock.calls[0][1]).toBe('Signing out will discard 1 pending change.');
  expect(alert.mock.calls[0][2]![1].text).toBe('Sign out');
  alert.mock.calls[0][2]![0].onPress?.();
  expect(await cancel).toBe(false);
  expect(runtime.pendingCount()).toBe(1);
  const confirm = confirmDiscard(runtime, discard);
  alert.mock.calls[1][2]![1].onPress?.();
  expect(cleanup).toHaveBeenCalledTimes(1);
  await expect(post).rejects.toThrow();
  expect(await confirm).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  alert.mockRestore();
});
