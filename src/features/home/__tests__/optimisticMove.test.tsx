import { act } from 'react';
import { createRoot } from 'test-renderer';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { useHome, type HomeServices } from '../useHome';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

// A server whose list orders change only when updateList succeeds.
function setup() {
  const orders: Record<string, number> = { a: 0, b: 1, c: 2 };
  const writes: { url: string; order: number }[] = [];
  const gates: ReturnType<typeof deferred>[] = [];
  let snapshot: any;
  const build = () => ({
    lists: Object.keys(orders).sort((x, y) => orders[x] - orders[y])
      .map(url => ({ url, displayName: url, order: orders[url], readOnly: false })),
    tasks: [], dueItems: [], listErrors: {}, blockedLists: [], refusedLists: [], moving: false,
  });
  snapshot = build();
  const listeners = new Set<() => void>();
  const store = {
    subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    getSnapshot: () => snapshot,
    refresh: async () => { snapshot = build(); listeners.forEach(l => l()); },
    flush: async () => {},
    homeWrite: (write: () => Promise<void>) => write(),
  };
  const lists = {
    updateList: async (url: string, { order }: { order: number }) => {
      const gate = deferred();
      gates.push(gate);
      await gate.promise;
      writes.push({ url, order });
      orders[url] = order;
    },
  };
  const deck = { listBoards: async () => [] };
  const services = { store, lists, deck, meta: new LocalMeta(new MemoryKeyValueStore()) } as unknown as HomeServices;
  return { services, writes, gates };
}

async function mount(services: HomeServices) {
  const root = createRoot();
  const setBoards = jest.fn();
  const box = { view: undefined as unknown as ReturnType<typeof useHome> };
  function Home() {
    box.view = useHome(services, setBoards, true);
    return null;
  }
  await act(async () => { root.render(<Home />); });
  await act(async () => { await tick(); });
  return { box, root };
}
const keys = (v: ReturnType<typeof useHome>) => v.rows.map(r => r.key);

it('shows the dropped order at once and computes a second drag against it', async () => {
  const { services, writes, gates } = setup();
  const { box, root } = await mount(services);
  try {
    expect(keys(box.view)).toEqual(['list:a', 'list:b', 'list:c']);
    await act(async () => { box.view.move([0], 2); await tick(); });
    expect(keys(box.view)).toEqual(['list:b', 'list:a', 'list:c']);
    await act(async () => { box.view.move([2], 0); await tick(); });
    expect(keys(box.view)).toEqual(['list:c', 'list:b', 'list:a']);
    for (let i = 0; i < 5; i++) await act(async () => { gates.forEach(g => g.resolve()); await tick(); });
    expect(writes).toEqual([
      { url: 'b', order: 0 }, { url: 'a', order: 1 },
      { url: 'c', order: 0 }, { url: 'b', order: 1 }, { url: 'a', order: 2 },
    ]);
    expect(keys(box.view)).toEqual(['list:c', 'list:b', 'list:a']);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('rolls back a failed move, skips the move queued behind it and keeps the error', async () => {
  const { services, writes, gates } = setup();
  const { box, root } = await mount(services);
  try {
    await act(async () => { box.view.move([0], 2); await tick(); });
    await act(async () => { box.view.move([2], 0); await tick(); });
    await act(async () => { gates[0].reject(new Error('boom')); await tick(); });
    expect(keys(box.view)).toEqual(['list:a', 'list:b', 'list:c']);
    for (let i = 0; i < 5; i++) await act(async () => { gates.forEach(g => g.resolve()); await tick(); });
    expect(writes).toEqual([]);
    expect(keys(box.view)).toEqual(['list:a', 'list:b', 'list:c']);
    expect(box.view.error).not.toBe('');
  } finally {
    await act(async () => { root.unmount(); });
  }
});
