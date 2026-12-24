import { act } from 'react';
import { createRoot } from 'test-renderer';
import { createTodoIcs, type Task } from '../../../model';
import { AccountStore } from '../../../data/accountStore';
import { DeckBoardController, MemoryDeckServer, MemoryDeckStore, type DeckBoard } from '../../../data/deck';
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

async function setup() {
  const todos = new MemoryTodoStore(A);
  todos.seed('one', createTodoIcs(task('one', ['work'])));
  const lists = { listTaskLists: async () => [{ url: A, displayName: 'A', readOnly: false }] };
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ local, todos, lists });
  const server = new MemoryDeckServer();
  const own = server.addBoard({ title: 'Own', color: '0082C9', labels: [{ title: 'work', color: 'FF0000' }] });
  const shared = server.addBoard({ title: 'Shared', color: '0082C9', canManage: false, labels: [{ title: 'work', color: 'FF0000' }] });
  const deck = new MemoryDeckStore(server);
  const services = { store, lists, deck, meta: new LocalMeta(local) } as unknown as HomeServices;
  const root = createRoot();
  const box = { view: undefined as unknown as ReturnType<typeof useHome>, boards: [] as DeckBoard[] };
  // Stable, as on Home: a new callback each render would reload again and again.
  const setBoards = (boards: DeckBoard[]) => { box.boards = boards; };
  function Home() {
    box.view = useHome(services, setBoards, true);
    return null;
  }
  await act(async () => { root.render(<Home />); });
  await act(async () => { await tick(); });
  return { root, box, server, own, shared, deck };
}

it('a tag edit skips a board the user cannot manage and reports no failure', async () => {
  const { root, box, server, own, shared, deck } = await setup();
  try {
    expect(box.boards.find(b => b.id === shared)?.canManage).toBe(false);
    server.calls.length = 0;
    let message: string | undefined;
    await act(async () => { message = await box.view.editTag('work', 'Office', box.boards, (b) => new DeckBoardController(deck, b)); });
    expect(message).toBe('');
    expect(box.view.error).toBe('');
    expect(server.board(own)!.labels.map(l => l.title)).toEqual(['Office']);
    expect(server.board(shared)!.labels.map(l => l.title)).toEqual(['work']);
    expect(server.calls.filter(c => c.includes(`/boards/${shared}/`))).toEqual([]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
