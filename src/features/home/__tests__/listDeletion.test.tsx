import { mockSync } from './helpers/sync';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { CollectionController } from '../../../data/collections';
import { MemoryListCollections } from '../../../data/demo';
import { HttpError } from '../../../data/errors';
import { BoardListController, PendingTagEdits, type DeckApi } from '../../../data/deck';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { ConflictCenter } from '../../../data/sync/conflicts';
import { MemorySyncStore } from '../../../data/sync/store';
import { createListDeletion, ListDeletionContext } from '../listDeletion';
import { useHome, type HomeServices } from '../useHome';

/** No tag edit is pending here: Home never needs a board controller. */
const noController = () => { throw new Error('no board controller in this test'); };

// Spec 26: List Settings inside a list deletes through Home's removal (ListRemoval, HomeQueue).
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup({ notify = true } = {}) {
  const lists = new MemoryListCollections(['a', 'b'].map((url, order) => ({ url, displayName: url, order, readOnly: false })));
  let snapshot = { lists: [] as unknown[], tasks: [], dueItems: [], listErrors: {}, keptLists: [], moving: false, groupsRevision: 0 };
  const listeners = new Set<() => void>();
  const meta = new LocalMeta(new MemoryKeyValueStore());
  // As the account store does: a list's local data goes when it is forgotten.
  const collections = new CollectionController({
    api: lists, records: new MemorySyncStore(), conflicts: new ConflictCenter(new MemorySyncStore()),
    tasks: {
      forget: async url => {
        await meta.removeList(url);
        if (!notify) return;
        snapshot = { ...snapshot, groupsRevision: snapshot.groupsRevision + 1 };
        listeners.forEach(l => l());
      },
    },
  });
  const store = {
    collections,
    subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    getSnapshot: () => snapshot,
    refresh: async () => {
      await collections.flush();
      collections.applyDiscovery(await lists.listTaskLists());
      snapshot = { ...snapshot, lists: [...collections.getSnapshot().lists] };
      listeners.forEach(l => l());
    },
    flush: async () => {},
    homeWrite: (write: () => Promise<void>) => write(),
    tagEdits: new PendingTagEdits(),
  };
  const deck = { listBoards: async () => [] } as unknown as DeckApi;
  const boards = new BoardListController({ api: deck });
  const services = { store, deck, meta, boards, sync: mockSync(store, boards) } as unknown as HomeServices;
  return { services, lists, meta, collections };
}

async function mount(services: HomeServices) {
  const deletion = createListDeletion();
  const root = createRoot();
  const view = {} as { home: ReturnType<typeof useHome> };
  function Home() {
    view.home = useHome(services, true, noController);
    return null;
  }
  await act(async () => { root.render(<ListDeletionContext.Provider value={deletion}><Home /></ListDeletionContext.Provider>); });
  await act(async () => { await tick(); });
  return { deletion, root, view };
}

test('Home registers its list removal: success resolves with no message and forgets the list', async () => {
  const { services, lists, meta } = setup();
  await meta.setIcon('a', 'star');
  const { deletion, root } = await mount(services);
  try {
    let result: string | undefined = 'pending';
    await act(async () => { result = await deletion.remove('a'); });
    expect(result).toBeUndefined();
    expect((await lists.listTaskLists()).map(l => l.url)).toEqual(['b']);
    expect(await meta.getIcon('a')).toBeNull();
  } finally {
    await act(async () => { root.unmount(); });
  }
  // Without Home there is nobody to remove the list.
  expect(await deletion.remove('b')).toBe('Could not delete the list. Try again.');
});

test('a refused removal resolves with the error to show', async () => {
  const { services, lists } = setup();
  jest.spyOn(lists, 'deleteList').mockRejectedValue(new HttpError('Forbidden', 403));
  const { deletion, root } = await mount(services);
  try {
    let result: string | undefined;
    await act(async () => { result = await deletion.remove('a'); });
    expect(result).toBe('The server refused the request (HTTP 403).');
    expect((await lists.listTaskLists()).map(l => l.url)).toEqual(['a', 'b']);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

test('a list forgotten later (its delete sent in the background) leaves Home\'s groups too', async () => {
  const { services, lists, meta, collections } = setup();
  await meta.setGroups([{ id: 'g', name: 'G', listUrls: ['a', 'b'] }]);
  const { deletion, root, view } = await mount(services);
  try {
    const offline = jest.spyOn(lists, 'deleteList').mockRejectedValue(new TypeError('Network request failed'));
    await act(async () => { await deletion.remove('a'); });
    const members = () => view.home.home.rows.flatMap(r => r.kind === 'group' ? [r.group.listUrls] : []);
    expect(members()).toEqual([['a', 'b']]); // queued: a kept delete (#29) would keep its group
    offline.mockRestore();
    await act(async () => { await collections.flush(); await tick(); });
    expect((await meta.getGroups()).map(g => g.listUrls)).toEqual([['b']]);
    expect(members()).toEqual([['b']]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

test('a group write Home computed before a list was forgotten does not put the list back', async () => {
  const { services, meta, collections } = setup({ notify: false }); // Home hasn't re-read yet
  await meta.setGroups([{ id: 'g', name: 'G', listUrls: ['b'] }, { id: 'h', name: 'H', listUrls: ['a'] }]);
  const { root, view } = await mount(services);
  try {
    collections.remove('a'); // e.g. a Delete List sent in the background
    await act(async () => { await collections.flush(); });
    expect((await meta.getGroups()).map(g => g.listUrls)).toEqual([['b'], []]);
    const g = view.home.home.rows.flatMap(r => r.kind === 'group' && r.group.id === 'g' ? [r.group] : [])[0];
    await act(async () => { await view.home.save({ kind: 'Group', item: g }, { name: 'Renamed', color: '', icon: '', listUrls: ['b'] }); });
    expect((await meta.getGroups()).map(x => [x.name, x.listUrls])).toEqual([['Renamed', ['b']], ['H', []]]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
