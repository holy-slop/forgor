import { localSync } from '../../../data/sync/scheduler';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { createTodoIcs, type Task } from '../../../model';
import { AccountStore } from '../../../data/accountStore';
import { BoardListController, DeckBoardController, MemoryDeckServer, MemoryDeckStore, type DeckBoard } from '../../../data/deck';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { useHome, type HomeServices } from '../useHome';

/**
 * A board shared without MANAGE carries the tag: Deck refuses label changes there on every try, so
 * a tag edit skips it, and Home shows no failure banner (useHome's message stays empty).
 */

const A = 'memory://t/a/';
const tick = () => new Promise(resolve => setImmediate(resolve));
const task = (uid: string, tags: string[]): Task => ({ uid, title: uid, tags, completed: false, sortOrder: 1024 });

async function setup(before?: (store: AccountStore) => Promise<void>) {
  const todos = new MemoryTodoStore(A);
  todos.seed('one', createTodoIcs(task('one', ['work'])));
  const lists = { listTaskLists: async () => [{ url: A, displayName: 'A', readOnly: false }] };
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ local, todos, lists });
  const server = new MemoryDeckServer();
  const own = server.addBoard({ title: 'Own', color: '0082C9', labels: [{ title: 'work', color: 'FF0000' }] });
  const shared = server.addBoard({ title: 'Shared', color: '0082C9', canManage: false, labels: [{ title: 'work', color: 'FF0000' }] });
  const deck = new MemoryDeckStore(server);
  await before?.(store);
  const boards = new BoardListController({ api: deck });
  // The scheduler's passes plan the tag edits made without a board listing again (as the runtime's do).
  const sync = localSync(store, boards, { replay: (listing) => store.tagEdits.replay(listing, boardController) });
  const services = { store, lists, deck, meta: new LocalMeta(local), boards, sync } as unknown as HomeServices;
  const root = createRoot();
  // Home's boards are the board list's (Root shows them).
  const box = {
    view: undefined as unknown as ReturnType<typeof useHome>,
    get boards() { return services.boards.getSnapshot().boards; },
  };
  const controllers = new Map<number, DeckBoardController>();
  const boardController = (b: DeckBoard) => {
    if (!controllers.has(b.id)) controllers.set(b.id, new DeckBoardController(deck, b));
    return controllers.get(b.id)!;
  };
  function Home() {
    box.view = useHome(services, true, boardController);
    return null;
  }
  await act(async () => { root.render(<Home />); });
  await act(async () => { await tick(); });
  return { root, box, server, own, shared, store };
}

it('a tag edit skips a board the user cannot manage and reports no failure', async () => {
  const { root, box, server, own, shared } = await setup();
  try {
    expect(box.boards.find(b => b.id === shared)?.canManage).toBe(false);
    server.calls.length = 0;
    let message: string | undefined;
    await act(async () => { message = await box.view.editTag('work', 'Office', box.boards); });
    expect(message).toBe('');
    expect(box.view.error).toBe('');
    expect(server.board(own)!.labels.map(l => l.title)).toEqual(['Office']);
    expect(server.board(shared)!.labels.map(l => l.title)).toEqual(['work']);
    expect(server.calls.filter(c => c.includes(`/boards/${shared}/`))).toEqual([]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('Home’s board listing plans a tag edit made without one again (then it is forgotten)', async () => {
  const { root, server, own, store } = await setup(async (store) => { await store.tagEdits.add({ from: 'work', to: 'Office' }, { planned: false }); });
  try {
    for (let i = 0; i < 5 && server.board(own)!.labels[0].title !== 'Office'; i++) await act(async () => { await tick(); });
    expect(server.board(own)!.labels.map(l => l.title)).toEqual(['Office']);
    expect(store.tagEdits.count).toBe(0);
    expect(store.pendingCount()).toBe(0);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
