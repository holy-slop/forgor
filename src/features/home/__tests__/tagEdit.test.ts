import { createTodoIcs, parseTodo, type Task } from '../../../model';
import { AccountStore } from '../../../data/accountStore';
import { DeckBoardController, liveListing, MemoryDeckStore, type DeckApi, type DeckBoard } from '../../../data/deck';
import { gatedDeckServer } from '../../../data/deck/__tests__/helpers/gates';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { MemorySyncStore } from '../../../data/sync/store';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { editTagEverywhere, tagConfirmText, tagFailureText, tagScope } from '../tagEdit';
import { instrument } from '../../../data/__tests__/helpers/caldav';
import { accountSourceFor } from '../../../accountStoreSource';

/** The old account store's reminders (through Root's adapter) and its pending tag edits. */
const old = (store: AccountStore, meta: LocalMeta) => ({ account: accountSourceFor(store, meta), tagEdits: store.tagEdits });

const A = 'memory://t/a/';
const RO = 'memory://t/ro/';
const task = (uid: string, tags: string[], extra: Partial<Task> = {}): Task =>
  ({ uid, title: uid, tags, completed: false, sortOrder: 1024, ...extra });

async function setup({ records = undefined as MemorySyncStore | undefined } = {}) {
  const todos = instrument(new MemoryTodoStore(A, [RO]));
  todos.seed('one', createTodoIcs(task('one', ['Work'])));
  todos.seed('two', createTodoIcs(task('two', ['work', 'home'], { completed: true })));
  todos.seed('three', createTodoIcs(task('three', ['home'])));
  todos.seed('ro', createTodoIcs(task('ro', ['WORK'])), RO);
  const lists = { listTaskLists: async () => [
    { url: A, displayName: 'A', readOnly: false }, { url: RO, displayName: 'Shared', readOnly: true },
  ] };
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ local, todos, lists, records });
  await store.refresh();
  const server = gatedDeckServer();
  const board = server.addBoard({ title: 'Board', color: '0082C9', labels: [{ title: 'work', color: 'FF0000' }] });
  server.addBoard({ title: 'Other', color: '0082C9', labels: [{ title: 'Bug', color: 'FF0000' }] });
  // Shared without MANAGE: its labels cannot be changed, so tag edits leave it alone.
  const shared = server.addBoard({ title: 'Shared', color: '0082C9', canManage: false, labels: [{ title: 'Work', color: 'FF0000' }] });
  const deck = new MemoryDeckStore(server);
  const meta = new LocalMeta(local);
  // The account's board controllers, made on first use (the tag's label ops go into their queues).
  const controllers = new Map<number, DeckBoardController>();
  const boardController = (b: DeckBoard) => {
    if (!controllers.has(b.id)) controllers.set(b.id, new DeckBoardController(deck, b));
    return controllers.get(b.id)!;
  };
  return { todos, store, server, board, shared, deck, meta, boardController, controllers, boards: await deck.listBoards() };
}

test('the scope counts writable reminders (completed too), editable boards and skipped lists and boards', async () => {
  const { store, boards } = await setup();
  expect(tagScope(' WORK ', store.getSnapshot(), boards)).toEqual({ tasks: 2, boards: 1, readOnly: 1, skippedBoards: 1 });
  expect(tagScope('home', store.getSnapshot(), boards)).toEqual({ tasks: 2, boards: 0, readOnly: 0, skippedBoards: 0 });
  expect(tagScope('bug', store.getSnapshot(), boards)).toEqual({ tasks: 0, boards: 1, readOnly: 0, skippedBoards: 0 });
});

test('the confirmation and failure copy', () => {
  expect(tagConfirmText('rename', 'Work', { tasks: 3, boards: 2, readOnly: 0, skippedBoards: 0 }, 'Job'))
    .toBe('Rename ‘Work’ to ‘Job’ on 3 reminders and 2 boards?');
  expect(tagConfirmText('delete', 'Work', { tasks: 3, boards: 2, readOnly: 1, skippedBoards: 0 }))
    .toBe('Delete ‘Work’ from 3 reminders and 2 boards? 1 read-only lists or boards are skipped.');
  // Skipped lists and boards are counted together.
  expect(tagConfirmText('rename', 'Work', { tasks: 3, boards: 1, readOnly: 1, skippedBoards: 2 }, 'Job'))
    .toBe('Rename ‘Work’ to ‘Job’ on 3 reminders and 1 boards? 3 read-only lists or boards are skipped.');
  expect(tagConfirmText('delete', 'Work', { tasks: 0, boards: 0, readOnly: 0, skippedBoards: 1 }))
    .toBe('Delete ‘Work’ from 0 reminders and 0 boards? 1 read-only lists or boards are skipped.');
  expect(tagFailureText(2)).toBe('2 lists or boards couldn’t be updated. Pull to refresh to retry.');
});

test('editTagEverywhere renames in lists, on boards and in the recent tags', async () => {
  const { todos, store, server, board, shared, deck, meta, boardController, boards } = await setup();
  await meta.noteTagsUsed(['work', 'home']);
  await meta.noteLabelsUsed(['work']);
  expect(await editTagEverywhere({ ...old(store, meta), deck, boardController }, boards, 'Work', 'Job')).toBe(0);
  expect(parseTodo(todos.icsOf('one')!)!.task.tags).toEqual(['Job']);
  expect(parseTodo(todos.icsOf('two')!)!.task.tags).toEqual(['Job', 'home']);
  expect(parseTodo(todos.icsOf('ro', RO)!)!.task.tags).toEqual(['WORK']);
  expect(server.board(board)!.labels.map(l => l.title)).toEqual(['Job']);
  expect(server.board(shared)!.labels.map(l => l.title)).toEqual(['Work']);
  expect(await meta.getRecentTags()).toEqual(['home', 'Job']);
  expect(await meta.getRecentLabels()).toEqual(['Job']);
});

test('editTagEverywhere counts the boards that failed (refused by the server); a list\'s refusal is its own', async () => {
  const { todos, store, server, deck, meta, boardController, boards } = await setup();
  todos.failWhen = (call) => call === 'PUT one.ics' && new Error('boom');
  server.gate.fail({ method: 'DELETE' }, 400);
  expect(await editTagEverywhere({ ...old(store, meta), deck, boardController }, boards, 'work', null)).toBe(1);
});

test('without pending tag edits (the device store) only the account is asked; it renames the boards itself', async () => {
  const editTag = jest.fn(async () => ({ changed: 3 }));
  const deck = { listBoards: jest.fn() } as unknown as DeckApi;
  expect(await editTagEverywhere({ account: { editTag }, deck, boardController: jest.fn() }, [], 'Work', ' #Job ')).toBe(0);
  expect(editTag).toHaveBeenCalledWith('Work', 'Job');
  expect(deck.listBoards).not.toHaveBeenCalled();
});

test('editTagEverywhere: offline the boards\' changes wait in their queues (not failures) and go once online', async () => {
  const { store, server, board, deck, meta, boardController, controllers, boards } = await setup();
  // The board listing and the label op's read find no connection.
  for (let i = 0; i < 2; i++) server.gate.fail({}, 'offline');
  await editTagEverywhere({ ...old(store, meta), deck, boardController }, boards, 'work', 'Job');
  const queued = controllers.get(board)!;
  expect(queued.getSnapshot()).toMatchObject({ pending: 1, refused: [] });
  expect(queued.getSnapshot().board.labels.map(l => l.title)).toEqual(['Job']);
  expect(server.board(board)!.labels.map(l => l.title)).toEqual(['work']);
  await queued.flush();
  expect(server.board(board)!.labels.map(l => l.title)).toEqual(['Job']);
});

test('editTagEverywhere cleans the new name like the tag field, in lists and on boards', async () => {
  const { todos, store, server, board, deck, meta, boardController, boards } = await setup();
  expect(await editTagEverywhere({ ...old(store, meta), deck, boardController }, boards, 'work', ' #Day  Job, ')).toBe(0);
  expect(parseTodo(todos.icsOf('one')!)!.task.tags).toEqual(['Day-Job']);
  expect(parseTodo(todos.icsOf('two')!)!.task.tags).toEqual(['Day-Job', 'home']);
  expect(server.board(board)!.labels.map(l => l.title)).toEqual(['Day-Job']);
});

test('editTagEverywhere writes nothing when the new name cleans to the tag or to nothing', async () => {
  const { todos, store, server, board, deck, meta, boardController, boards } = await setup();
  todos.calls.length = 0;
  server.calls.length = 0;
  for (const to of ['#work', 'work,', ' # ', '']) {
    expect(await editTagEverywhere({ ...old(store, meta), deck, boardController }, boards, 'work', to)).toBe(0);
  }
  expect(todos.calls.filter(c => !c.startsWith('GET') && !c.startsWith('REPORT'))).toEqual([]);
  expect(server.calls.filter(c => !c.startsWith('GET'))).toEqual([]);
  expect(server.board(board)!.labels.map(l => l.title)).toEqual(['work']);
});

test('editTagEverywhere: a case-only rename renames', async () => {
  const { todos, store, server, board, deck, meta, boardController, boards } = await setup();
  expect(await editTagEverywhere({ ...old(store, meta), deck, boardController }, boards, 'work', 'WORK')).toBe(0);
  expect(parseTodo(todos.icsOf('one')!)!.task.tags).toEqual(['WORK']);
  expect(parseTodo(todos.icsOf('two')!)!.task.tags).toEqual(['WORK', 'home']);
  expect(server.board(board)!.labels.map(l => l.title)).toEqual(['WORK']);
});

test('editTagEverywhere skips a board that cannot be managed without counting it as failed', async () => {
  const { store, server, shared, deck, meta, boardController, controllers, boards } = await setup();
  server.calls.length = 0;
  expect(await editTagEverywhere({ ...old(store, meta), deck, boardController }, boards, 'work', null)).toBe(0);
  expect(server.calls.filter(c => c.includes(`/boards/${shared}`))).toEqual([]);
  expect(server.board(shared)!.labels.map(l => l.title)).toEqual(['Work']);
  expect(controllers.has(shared)).toBe(false);
});

test('editTagEverywhere plans from the fresh listing: a tag the cloud added since the board was cached is renamed too', async () => {
  const { store, server, deck, meta } = await setup();
  const records = new MemorySyncStore();
  const other = (await deck.listBoards()).find(b => b.title === 'Other')!;
  // The board was read once and cached (without "work")...
  const before = new DeckBoardController(deck, other, { records });
  await before.refresh();
  await before.persisted();
  before.dispose();
  // ...then the cloud added "work" to it.
  await deck.createLabel(other.id, { title: 'work', color: '00FF00' });
  const controllers = new Map<number, DeckBoardController>();
  const boardController = (b: DeckBoard) => {
    if (!controllers.has(b.id)) controllers.set(b.id, new DeckBoardController(deck, b, { records }));
    return controllers.get(b.id)!;
  };
  expect(await editTagEverywhere({ ...old(store, meta), deck, boardController }, [], 'work', 'Job')).toBe(0);
  expect(server.board(other.id)!.labels.map(l => l.title).sort()).toEqual(['Bug', 'Job']);
});

test('editTagEverywhere also plans a tag that exists only through queued changes (an unsent rename)', async () => {
  const { store, server, deck, meta, boardController, boards } = await setup();
  const other = boards.find(b => b.title === 'Other')!;
  // "Bug" renamed to "work" here; it couldn't be sent yet.
  server.gate.fail({ method: 'PUT' }, 'offline');
  const controller = boardController(other);
  controller.queueOps([{ kind: 'updateLabel', labelId: other.labels[0].id, base: other.labels[0], patch: { title: 'work' } }]);
  await controller.flush();
  expect(controller.getSnapshot().pending).toBe(1);
  expect(await editTagEverywhere({ ...old(store, meta), deck, boardController }, boards, 'work', 'Job')).toBe(0);
  expect(server.board(other.id)!.labels.map(l => l.title)).toEqual(['Job']);
});

test('offline, a tag edit everywhere is remembered; the next listing plans it again (a tag the cloud added meanwhile too), then it is forgotten', async () => {
  const records = new MemorySyncStore();
  const { store, server, board, deck, meta } = await setup({ records });
  const other = (await deck.listBoards()).find(b => b.title === 'Other')!;
  // The boards as Home last saw them; then the cloud adds "work" to Other.
  const shown = await deck.listBoards();
  await deck.createLabel(other.id, { title: 'work', color: '00FF00' });
  const controllers = new Map<number, DeckBoardController>();
  const boardController = (b: DeckBoard) => {
    if (!controllers.has(b.id)) controllers.set(b.id, new DeckBoardController(deck, b, { records }));
    return controllers.get(b.id)!;
  };
  // No listing: the edit is planned on the boards as shown, and remembered.
  server.gate.fail({ path: /^\/boards\?/ }, 'offline');
  expect(await editTagEverywhere({ ...old(store, meta), deck, boardController }, shown, 'work', 'Job')).toBe(0);
  expect(server.board(board)!.labels.map(l => l.title)).toEqual(['Job']);
  expect(server.board(other.id)!.labels.map(l => l.title).sort()).toEqual(['Bug', 'work']);
  expect(store.tagEdits.count).toBe(1);
  // Planned onto the boards shown: their ops are the waiting work (sent here), so the record adds none.
  expect(store.pendingCount()).toBe(0);
  expect(await records.scan('tagedit/')).toHaveLength(1);

  // The network is back and a listing arrives: the edit is planned again, then forgotten.
  expect(await store.tagEdits.replay(await liveListing(() => deck.listBoards()), boardController)).toBe(0);
  expect(server.board(other.id)!.labels.map(l => l.title).sort()).toEqual(['Bug', 'Job']);
  expect(server.board(board)!.labels.map(l => l.title)).toEqual(['Job']);
  expect(store.tagEdits.count).toBe(0);
  expect(store.pendingCount()).toBe(0);
  expect(await records.scan('tagedit/')).toEqual([]);
});

test('a listing refused for good (not offline or transient) is reported, and nothing is remembered', async () => {
  const records = new MemorySyncStore();
  const { todos, store, server, board, deck, meta, boardController, boards } = await setup({ records });
  server.gate.fail({ path: /^\/boards\?/ }, 403);
  await expect(editTagEverywhere({ ...old(store, meta), deck, boardController }, boards, 'work', 'Job')).rejects.toMatchObject({ status: 403 });
  expect(store.tagEdits.count).toBe(0);
  expect(await records.scan('tagedit/')).toEqual([]);
  // The lists are renamed; the boards are left as they are.
  expect(parseTodo(todos.icsOf('one')!)!.task.tags).toEqual(['Job']);
  expect(server.board(board)!.labels.map(l => l.title)).toEqual(['work']);
});
