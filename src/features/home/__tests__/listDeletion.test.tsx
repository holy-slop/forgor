import { act } from 'react';
import { createRoot } from 'test-renderer';
import { CollectionController } from '../../../data/collections';
import { MemoryListCollections } from '../../../data/demo';
import { HttpError } from '../../../data/errors';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { ConflictCenter } from '../../../data/sync/conflicts';
import { MemorySyncStore } from '../../../data/sync/store';
import { createListDeletion, ListDeletionContext } from '../listDeletion';
import { useHome, type HomeServices } from '../useHome';

// Spec 26: List Settings inside a list deletes through Home's removal (ListRemoval, HomeQueue).
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup() {
  const lists = new MemoryListCollections(['a', 'b'].map((url, order) => ({ url, displayName: url, order, readOnly: false })));
  let snapshot = { lists: [] as unknown[], tasks: [], dueItems: [], listErrors: {}, keptLists: [], moving: false };
  const listeners = new Set<() => void>();
  const meta = new LocalMeta(new MemoryKeyValueStore());
  // As the account store does: a list's local data goes when it is forgotten.
  const collections = new CollectionController({
    api: lists, records: new MemorySyncStore(), conflicts: new ConflictCenter(new MemorySyncStore()),
    tasks: { forget: url => meta.removeList(url) },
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
  };
  const services = { store, deck: { listBoards: async () => [] }, meta } as unknown as HomeServices;
  return { services, lists, meta };
}

async function mount(services: HomeServices) {
  const deletion = createListDeletion();
  const root = createRoot();
  const setBoards = jest.fn();
  function Home() {
    useHome(services, setBoards, true);
    return null;
  }
  await act(async () => { root.render(<ListDeletionContext.Provider value={deletion}><Home /></ListDeletionContext.Provider>); });
  await act(async () => { await tick(); });
  return { deletion, root };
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
