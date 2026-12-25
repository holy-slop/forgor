import { act } from 'react';
import { createRoot } from 'test-renderer';
import { AccountStore } from '../../../data/accountStore';
import { BoardListController } from '../../../data/deck';
import { createDemoDeckStore, createDemoStore, DEMO_LISTS, MemoryListCollections } from '../../../data/demo';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { localSync } from '../../../data/sync/scheduler';
import { useHome } from '../useHome';
import { accountSourceFor } from '../../../accountStoreSource';

/**
 * E1 review M2: Home's first paint waits for the lists, not for the whole sync pass (board
 * listing and caching, board queues, due items).
 */

const noController = () => { throw new Error('no board controller in this test'); };

test('Home shows its lists once they are read, while the pass still reads the boards', async () => {
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ local, todos: createDemoStore(), lists: new MemoryListCollections(DEMO_LISTS) });
  const deck = createDemoDeckStore();
  let open!: () => void;
  const listing = new Promise<void>((resolve) => (open = resolve));
  const listBoards = deck.listBoards.bind(deck);
  deck.listBoards = async () => {
    await listing;
    return listBoards();
  };
  const boards = new BoardListController({ api: deck });
  const services = { store, account: accountSourceFor(store), deck, meta: new LocalMeta(local), boards, sync: localSync(store, boards) };
  let home!: ReturnType<typeof useHome>;
  function Probe() {
    home = useHome(services, true, noController);
    return null;
  }
  const root = createRoot();
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(home.snapshot.lists.length).toBeGreaterThan(0);
    expect(home.loaded).toBe(true);
  } finally {
    await act(async () => {
      open();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  expect(home.loaded).toBe(true);
  await act(async () => root.unmount());
});
