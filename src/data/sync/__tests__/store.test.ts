import { MemorySyncStore } from '../store';
import { syncStoreContract } from '../storeContract';

describe('MemorySyncStore', () => {
  it('does not let callers mutate stored state', async () => {
    const store = new MemorySyncStore();
    const value = { list: [1] };
    await store.batch([{ key: 'k', value }]);
    value.list.push(2);
    const read = (await store.get<{ list: number[] }>('k'))!;
    read.list.push(3);
    expect(await store.get('k')).toEqual({ list: [1] });
  });
});

syncStoreContract('MemorySyncStore', (namespace) => {
  if (!namespace || namespace.includes('/')) throw new Error('invalid');
  const stores = new Map<string, MemorySyncStore>();
  const open = (ns: string) => stores.get(ns) ?? stores.set(ns, new MemorySyncStore()).get(ns)!;
  // The memory store is one namespace; "raw" writes go through a private map hook.
  const store = open(namespace);
  return {
    store,
    other: open,
    raw: async (key, text) => {
      (store as unknown as { rows: Map<string, string> }).rows.set(key, text);
    },
  };
});
