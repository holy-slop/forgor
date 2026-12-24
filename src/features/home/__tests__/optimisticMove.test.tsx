import { mockSync } from './helpers/sync';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { BoardListController, PendingTagEdits, type DeckApi } from '../../../data/deck';
import { MemorySyncStore } from '../../../data/sync/store';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { useHome, type HomeServices } from '../useHome';

/** No tag edit is pending here: Home never needs a board controller. */
const noController = () => { throw new Error('no board controller in this test'); };

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

// A server whose list orders change only when a queued order is sent.
function setup() {
  const orders: Record<string, number> = { a: 0, b: 1, c: 2 };
  const writes: { url: string; order: number }[] = [];
  const gates: ReturnType<typeof deferred>[] = [];
  let snapshot: any;
  const build = () => ({
    lists: Object.keys(orders).sort((x, y) => orders[x] - orders[y])
      .map(url => ({ url, displayName: url, order: orders[url], readOnly: false })),
    tasks: [], dueItems: [], listErrors: {}, keptLists: [], moving: false,
  });
  snapshot = build();
  const listeners = new Set<() => void>();
  // The lists' changes: queued locally by `update`, each sent through a gate by `flush`.
  const queued: { url: string; order: number }[] = [];
  const failures: Record<string, unknown> = {};
  const collections = {
    update: (url: string, { order }: { order: number }) => { queued.push({ url, order }); },
    flush: async () => {
      while (queued.length) {
        const next = queued.shift()!;
        const gate = deferred();
        gates.push(gate);
        try {
          await gate.promise;
        } catch (error) {
          failures[next.url] = error; // refused: the queued orders are given up
          queued.length = 0;
          return;
        }
        writes.push(next);
        orders[next.url] = next.order;
      }
    },
    failure: (url: string) => failures[url],
    current: (url: string) => url,
    forgotten: () => false,
  };
  const store = {
    collections,
    subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    getSnapshot: () => snapshot,
    refresh: async () => { snapshot = build(); listeners.forEach(l => l()); },
    flush: async () => {},
    homeWrite: (write: () => Promise<void>) => write(),
    tagEdits: new PendingTagEdits(),
  };
  const deck = { listBoards: async () => [] };
  const boards = new BoardListController({ api: deck as unknown as DeckApi });
  const services = { store, deck, meta: new LocalMeta(new MemoryKeyValueStore()), boards, sync: mockSync(store, boards) } as unknown as HomeServices;
  return { services, writes, gates };
}

async function mount(services: HomeServices) {
  const root = createRoot();
  const box = { view: undefined as unknown as ReturnType<typeof useHome> };
  function Home() {
    box.view = useHome(services, true, noController);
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

// Task 2 carry-forward: group edits are placed against the queued order, not the last server rows.
// Rows: a, b, g (c). Stored groups carry their root position.
const stored = { id: 'g', name: 'G', listUrls: ['c'], position: 2 };
it('a group saved while moves are queued keeps the moved positions', async () => {
  const { services, gates } = setup();
  await services.meta.setGroups([stored]);
  const { box, root } = await mount(services);
  try {
    expect(keys(box.view)).toEqual(['list:a', 'list:b', 'group:g', 'list:c']);
    await act(async () => { box.view.move([0], 2); await tick(); });
    await act(async () => { box.view.move([2], 0); await tick(); });
    expect(keys(box.view)).toEqual(['group:g', 'list:c', 'list:b', 'list:a']);
    const row = box.view.rows[0];
    if (row.kind !== 'group') throw new Error('expected the group first');
    let saved: Promise<boolean> | undefined;
    await act(async () => {
      saved = box.view.save({ kind: 'Group', item: row.group }, { name: 'H', color: '', icon: '', listUrls: ['c'] });
      await tick();
    });
    for (let i = 0; i < 5; i++) await act(async () => { gates.forEach(g => g.resolve()); await tick(); });
    expect(await saved).toBe(true);
    expect(await services.meta.getGroups()).toEqual([{ id: 'g', name: 'H', listUrls: ['c'], position: 0 }]);
    expect(keys(box.view)).toEqual(['group:g', 'list:c', 'list:b', 'list:a']);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('a group saved behind a move that fails asks to try again instead of guessing the order', async () => {
  const { services, gates } = setup();
  await services.meta.setGroups([stored]);
  const { box, root } = await mount(services);
  try {
    await act(async () => { box.view.move([0], 2); await tick(); });
    const row = box.view.rows.find(r => r.kind === 'group');
    if (row?.kind !== 'group') throw new Error('expected a group');
    let saved: Promise<boolean> | undefined;
    await act(async () => {
      saved = box.view.save({ kind: 'Group', item: row.group }, { name: 'H', color: '', icon: '', listUrls: ['c'] });
      await tick();
    });
    await act(async () => { gates[0].reject(new Error('boom')); await tick(); });
    for (let i = 0; i < 5; i++) await act(async () => { gates.forEach(g => g.resolve()); await tick(); });
    expect(await saved).toBe(false);
    expect(await services.meta.getGroups()).toEqual([{ id: 'g', name: 'G', listUrls: ['c'], position: 2 }]);
    expect(box.view.error).toBe('The order of your lists changed. Try again.');
  } finally {
    await act(async () => { root.unmount(); });
  }
});

// Byte-for-byte rule: an untouched settings sheet writes nothing; a change writes only its field.
it('list and board settings write only what changed against what the sheet opened with', async () => {
  const { services, gates } = setup();
  const updateBoard = jest.fn(async () => ({}));
  (services.deck as unknown as { updateBoard: typeof updateBoard }).updateBoard = updateBoard;
  const setIcon = jest.spyOn(services.meta, 'setIcon');
  const { box, root } = await mount(services);
  try {
    const list = { url: 'a', displayName: 'a', order: 0, readOnly: false };
    const shown = { name: 'a', color: '#007AFF', icon: 'list.bullet' };
    let saved: Promise<boolean> | undefined;
    await act(async () => {
      saved = box.view.save({ kind: 'List', item: list }, { ...shown, listUrls: [], initial: shown });
      await tick();
    });
    // A write would wait at a gate here.
    expect(gates).toHaveLength(0);
    for (let i = 0; i < 5; i++) await act(async () => { gates.forEach(g => g.resolve()); await tick(); });
    expect(await saved).toBe(true);
    expect(setIcon).not.toHaveBeenCalled();
    const board = { id: 4, title: 'Plan', color: '0082c9', labels: [], archived: false, canManage: true };
    const opened = { name: 'Plan', color: '#0082C9', icon: '' };
    await act(async () => { await box.view.save({ kind: 'Board', item: board }, { ...opened, color: '#0082c9ff', listUrls: [], initial: opened }); });
    expect(updateBoard).not.toHaveBeenCalled();
    await act(async () => { await box.view.save({ kind: 'Board', item: board }, { ...opened, name: 'Launch', listUrls: [], initial: opened }); });
    expect(updateBoard.mock.calls).toEqual([[4, { title: 'Launch' }]]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

// D5: the boards created on this device couldn't be read: a new board is refused with the reason.
it('New Board says why when the boards created here could not be read', async () => {
  const { services } = setup();
  const records = new MemorySyncStore();
  await records.batch([{ key: 'boardcreates', value: { nonsense: true } }]);
  const boards = new BoardListController({ api: services.deck, records });
  await boards.hydrate();
  const { box, root } = await mount({ ...services, boards });
  try {
    let saved: boolean | undefined;
    await act(async () => { saved = await box.view.save({ kind: 'Board' }, { name: 'Trip', color: '#34C759', icon: '', listUrls: [] }); });
    expect(saved).toBe(false);
    expect(box.view.error).toBe("Boards created on this device couldn't be read.");
    expect(boards.getSnapshot().boards).toEqual([]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
