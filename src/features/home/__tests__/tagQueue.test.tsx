import { mockSync } from './helpers/sync';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { BoardListController, PendingTagEdits, type DeckApi } from '../../../data/deck';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { useHome, type HomeServices } from '../useHome';

/**
 * A tag rename or deletion runs through Home's write queue: one at a time, behind moves and
 * settings saves, and the reload after it starts once its writes are done.
 */

const mockEdit = jest.fn<Promise<number>, [unknown, unknown, string, string | null]>();
jest.mock('../tagEdit', () => ({
  ...jest.requireActual('../tagEdit'),
  editTagEverywhere: (...args: [unknown, unknown, string, string | null]) => mockEdit(...args),
}));

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(res => { resolve = res; });
  return { promise, resolve };
};

function setup() {
  const orders: Record<string, number> = { a: 0, b: 1 };
  const gates: ReturnType<typeof deferred>[] = [];
  const build = () => ({
    lists: Object.keys(orders).sort((x, y) => orders[x] - orders[y])
      .map(url => ({ url, displayName: url, order: orders[url], readOnly: false })),
    tasks: [], dueItems: [], listErrors: {}, keptLists: [], moving: false,
  });
  let snapshot = build();
  const listeners = new Set<() => void>();
  // A refresh can be held open (`hold`) to stand for a pull that is still reading.
  let hold: Promise<void> | undefined;
  const refreshes: { full?: boolean; fresh?: boolean }[] = [];
  const queued: { url: string; order: number }[] = [];
  const collections = {
    update: (url: string, { order }: { order: number }) => { queued.push({ url, order }); },
    flush: async () => {
      while (queued.length) {
        const next = queued.shift()!;
        const gate = deferred();
        gates.push(gate);
        await gate.promise;
        orders[next.url] = next.order;
      }
    },
    failure: () => undefined,
    current: (url: string) => url,
    forgotten: () => false,
  };
  const store = {
    collections,
    subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    getSnapshot: () => snapshot,
    refresh: async (options?: { full?: boolean; fresh?: boolean }) => {
      refreshes.push(options ?? {});
      await hold;
      snapshot = build();
      listeners.forEach(l => l());
    },
    flush: async () => {},
    homeWrite: (write: () => Promise<void>) => write(),
    tagEdits: new PendingTagEdits(),
  };
  let labels = ['work'];
  const deck = { listBoards: async () => [{ id: 1, title: 'Board', labels: labels.map((title, id) => ({ id, title })) }] };
  const boards = new BoardListController({ api: deck as unknown as DeckApi });
  const services = { store, deck, meta: new LocalMeta(new MemoryKeyValueStore()), boards, sync: mockSync(store, boards) } as unknown as HomeServices;
  return {
    services, gates, refreshes,
    holdRefresh(gate: Promise<void> | undefined) { hold = gate; },
    setLabels(next: string[]) { labels = next; },
  };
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

/** Never called: `editTagEverywhere` is mocked here, and no tag edit is pending. */
const noController = () => { throw new Error('no board controller in this test'); };

beforeEach(() => mockEdit.mockReset());

it('two quick tag edits run one after the other, never interleaved', async () => {
  const { services } = setup();
  const { box, root } = await mount(services);
  const log: string[] = [];
  const first = deferred();
  mockEdit.mockImplementation(async (_s, _b, from, to) => {
    log.push('start ' + from);
    if (from === 'work') await first.promise;
    log.push('end ' + from + ' -> ' + to);
    return 0;
  });
  try {
    let a: Promise<string> | undefined;
    let b: Promise<string> | undefined;
    await act(async () => {
      a = box.view.editTag('work', 'Job', []);
      b = box.view.editTag('home', null, []);
      await tick();
    });
    expect(log).toEqual(['start work']);
    await act(async () => { first.resolve(); await tick(); });
    expect(await a).toBe('');
    expect(await b).toBe('');
    expect(log).toEqual(['start work', 'end work -> Job', 'start home', 'end home -> null']);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('a tag edit asked for while a move is saving waits for the move', async () => {
  const { services, gates } = setup();
  const { box, root } = await mount(services);
  mockEdit.mockResolvedValue(0);
  try {
    await act(async () => { box.view.move([0], 2); await tick(); });
    let edited: Promise<string> | undefined;
    await act(async () => { edited = box.view.editTag('work', 'Job', []); await tick(); });
    expect(gates.length).toBeGreaterThan(0);
    expect(mockEdit).not.toHaveBeenCalled();
    for (let i = 0; i < 5; i++) await act(async () => { gates.forEach(g => g.resolve()); await tick(); });
    expect(await edited).toBe('');
    expect(mockEdit).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('says it is editing tags while an edit is queued or running', async () => {
  const { services } = setup();
  const { box, root } = await mount(services);
  const gate = deferred();
  mockEdit.mockImplementation(async () => { await gate.promise; return 2; });
  try {
    expect(box.view.tagging).toBe(false);
    let edited: Promise<string> | undefined;
    await act(async () => { edited = box.view.editTag('work', null, []); await tick(); });
    expect(box.view.tagging).toBe(true);
    await act(async () => { gate.resolve(); await tick(); });
    expect(await edited).toBe('2 lists or boards couldn’t be updated. Pull to refresh to retry.');
    expect(box.view.tagging).toBe(false);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('a failing edit reports its message instead of a Home error', async () => {
  const { services } = setup();
  const { box, root } = await mount(services);
  mockEdit.mockRejectedValue(new Error('boom'));
  try {
    let message = '';
    await act(async () => { message = await box.view.editTag('work', null, []); });
    expect(message).not.toBe('');
    expect(box.view.error).toBe('');
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('the reload after a tag edit starts after its writes, not joined to a refresh already reading', async () => {
  const { services, holdRefresh, setLabels } = setup();
  const { box, root } = await mount(services);
  mockEdit.mockImplementation(async (_s, _b, _from, to) => { setLabels([to ?? '']); return 0; });
  try {
    // A pull is still reading (it has read the boards' old labels) when the rename is confirmed.
    const reading = deferred();
    holdRefresh(reading.promise);
    let pulled: Promise<void> | undefined;
    await act(async () => { pulled = box.view.refresh(); await tick(); });
    holdRefresh(undefined);
    let edited: Promise<string> | undefined;
    await act(async () => { edited = box.view.editTag('work', 'Job', []); await tick(); });
    await act(async () => { reading.resolve(); await tick(); });
    await act(async () => { await pulled; expect(await edited).toBe(''); await tick(); });
    const last = services.boards.getSnapshot().boards;
    expect(last[0].labels.map((l: { title: string }) => l.title)).toEqual(['Job']);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('the pass after a write or a pull starts after it (full); only returning to Home joins one already running', async () => {
  const { services } = setup();
  const run = jest.spyOn(services.sync, 'run');
  const { box, root } = await mount(services);
  expect(run).toHaveBeenCalledWith({ full: false, join: true });
  mockEdit.mockResolvedValue(0);
  try {
    run.mockClear();
    await act(async () => { await box.view.editTag('work', 'Job', []); await tick(); });
    expect(run.mock.calls).toEqual([[{ full: true, join: false }]]);
    run.mockClear();
    await act(async () => { await box.view.refresh(); await tick(); });
    expect(run.mock.calls).toEqual([[{ full: true, join: false }]]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
