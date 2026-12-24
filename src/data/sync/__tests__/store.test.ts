import { ClosableSyncStore, MemorySyncStore, StoreClosedError } from '../store';
import { syncStoreContract } from './helpers/storeContract';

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

describe('ClosableSyncStore', () => {
  it('passes everything through until closed; then writes are refused and reads still work', async () => {
    const inner = new MemorySyncStore();
    const store = new ClosableSyncStore(inner);
    await store.batch([{ key: 'a', value: 1 }]);
    expect(await store.get('a')).toBe(1);
    store.close();
    await expect(store.batch([{ key: 'b', value: 2 }])).rejects.toBeInstanceOf(StoreClosedError);
    await expect(store.clear()).rejects.toBeInstanceOf(StoreClosedError);
    expect(await inner.get('b')).toBeUndefined();
    expect(await store.scan('')).toEqual([{ key: 'a', value: 1 }]);
    await inner.clear(); // the owner of the inner store can still clear it
    expect(await store.get('a')).toBeUndefined();
  });
});

syncStoreContract('MemorySyncStore', (namespace) => {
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
