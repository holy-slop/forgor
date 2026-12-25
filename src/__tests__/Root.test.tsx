import { act } from 'react';
import { Alert } from 'react-native';
import { createRoot } from 'test-renderer';
import { Root } from '../Root';
import { loadStoredAccount, storeAccount } from '../platform/accountStorage';
import { createAccountStorage } from '../platform/localMeta';
import { openAccountRecords } from '../platform/syncStore';
import { LocalMeta, MemoryKeyValueStore } from '../data/local';
import { MemorySyncStore } from '../data/sync/store';
import { taskKey, toRecord } from '../data/taskRecords';
import { MemoryListCollections } from '../data/demo';
import { HttpError } from '../data/errors';
import { slugOf } from '../data/caldav/collections';
import type { BoardListController, MemoryDeckStore } from '../data/deck';
import type { HomeServices } from '../features/home/useHome';
import type { AccountRuntime } from '../data/accountRuntime';
import type { AccountStore } from '../data/accountStore';
import { SyncedAccount } from '../data/syncedAccount';

/** What Root gives Home: its services, plus the old store the list route still follows. */
type RootHome = HomeServices & { store: AccountStore; sync: { run(): Promise<void> } };

jest.mock('@expo/ui/swift-ui', () => ({
  Host: 'Host', ZStack: 'Stack', NavigationStack: 'Navigation', NavigationDestination: 'Destination',
}));
jest.mock('../platform/accountStorage', () => ({
  loadStoredAccount: jest.fn(), storeAccount: jest.fn(), forgetAccount: jest.fn(),
}));
jest.mock('../platform/localMeta', () => ({ createAccountStorage: jest.fn() }));
jest.mock('../platform/syncStore', () => ({ openAccountRecords: jest.fn() }));
jest.mock('../platform/connectivity', () => ({ networkConnectivity: jest.fn() }));
jest.mock('../platform/appState', () => ({ onForeground: jest.fn(() => () => {}) }));
jest.mock('../features/auth/LoginScreen', () => ({ LoginScreen: 'Login' }));
jest.mock('../features/auth/ExpiredSession', () => ({ ExpiredSession: 'Expired' }));
jest.mock('../features/home/HomeScreen', () => ({ HomeScreen: 'Home' }));
jest.mock('../features/smart/SmartScreen', () => ({ SmartScreen: 'Smart' }));
jest.mock('../features/tasks/TaskListScreen', () => ({ TaskListScreen: 'TaskList' }));
jest.mock('../features/deck/CardDetailsSheet', () => ({ CardDetailsSheet: 'CardSheet' }));
jest.mock('../features/conflicts/ConflictSheet', () => ({ ConflictSheet: 'ConflictSheet' }));
jest.mock('../features/deck/DeckBoardScreen', () => ({ DeckBoardScreen: 'Board' }));
jest.mock('../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));
jest.mock('../ui/components/States', () => ({ LoadingState: 'Loading' }));

let view: ReturnType<typeof createRoot>;
const one = (type: string) => view.container.queryAll((i) => i.type === type)[0];

/** The demo's server lists, caught on their first listing (Home no longer holds the list API). */
function cloudLists() {
  const box: { cloud?: MemoryListCollections } = {};
  const listing = MemoryListCollections.prototype.listTaskLists;
  jest.spyOn(MemoryListCollections.prototype, 'listTaskLists').mockImplementation(function (this: MemoryListCollections) {
    box.cloud = this;
    return listing.call(this);
  });
  return {
    deleteList: (url: string) => box.cloud!.deleteList(url),
    createList: (...args: Parameters<MemoryListCollections['createList']>) => box.cloud!.createList(...args),
  };
}

/** The runtimes Root starts (the account's and the demo's), latest last: Home gets only their screen services. */
function startedRuntimes() {
  const started: SyncedAccount[] = [];
  const start = SyncedAccount.prototype.start;
  jest.spyOn(SyncedAccount.prototype, 'start').mockImplementation(function (this: SyncedAccount) {
    started.push(this);
    return start.call(this);
  });
  return started;
}

async function demo() {
  jest.mocked(loadStoredAccount).mockResolvedValue(null);
  view = createRoot();
  await act(async () => view.render(<Root />));
  await act(async () => one('Login').props.onDemo());
  return one('Home').props;
}

afterEach(async () => {
  await act(async () => view.unmount());
  jest.restoreAllMocks();
});

test.each([true, false])('Leave demo asks first (confirm %s)', async (confirm) => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const home = await demo();
  expect(home.signOutLabel).toBe('Leave demo');
  await act(async () => home.onSignOut());
  expect(one('Home')).toBeDefined();
  expect(alert).toHaveBeenCalledTimes(1);
  const [title, message, buttons] = alert.mock.calls[0];
  expect(title).toBe('Leave the demo?');
  expect(message).toMatch(/discarded/);
  expect(buttons!.map((b) => [b.text, b.style])).toEqual([['Cancel', 'cancel'], ['Leave Demo', 'destructive']]);
  await act(async () => buttons![confirm ? 1 : 0].onPress?.());
  expect(!!one('Login')).toBe(confirm);
  expect(!!one('Home')).toBe(!confirm);
});

test('an open list route keeps its screen and controller when discovery drops the list', async () => {
  const lists = cloudLists();
  const home = await demo();
  const { store } = home.services;
  await act(async () => store.refresh());
  const { url, displayName } = store.getSnapshot().lists[1];
  await act(async () => home.navigate('tasks:' + url));
  const opened = one('TaskList').props;
  expect(opened.title).toBe(displayName);
  await act(async () => {
    await lists.deleteList(url);
    await store.refresh();
  });
  expect(store.isBrowseable(url)).toBe(false);
  await act(async () => { await home.services.boards.refresh(); }); // a later Root render (W8g I1)
  const screen = one('TaskList');
  expect(screen).toBeDefined();
  expect(screen.props.source).toBe(opened.source);
  expect(screen.props.title).toBe(displayName);
});

test('a board opens a card in one details sheet; closing it sends the writes, then refreshes due items', async () => {
  const home = await demo();
  const { store, deck } = home.services;
  const boards = await deck.listBoards();
  await act(async () => { await home.services.boards.refresh(); });
  await act(async () => home.navigate('deck:' + boards[0].id));
  const board = one('Board').props;
  expect(one('CardSheet')).toBeUndefined();
  await act(async () => board.onOpen(boards[0].id, 101));
  const sheet = one('CardSheet').props;
  expect(sheet.controller).toBe(board.controller);
  expect(sheet.cardId).toBe(101);
  // The board's notices wait while the sheet covers it.
  expect(one('Board').props.active).toBe(false);
  const flush = jest.spyOn(board.controller, 'flush');
  const refresh = jest.spyOn(store, 'refreshDueItems');
  await act(async () => sheet.onClose());
  expect(one('CardSheet')).toBeUndefined();
  expect(one('Board').props.active).toBe(true);
  expect(flush).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(flush.mock.invocationCallOrder[0]).toBeLessThan(refresh.mock.invocationCallOrder[0]);
});

test.each([
  [new TypeError('Network request failed'), undefined],
  [new Error('disk'), 'Could not refresh due cards. Refresh the list to try again.'],
])('closing the card sheet says nothing for an offline failure (%s)', async (failure, message) => {
  const home = await demo();
  const { deck } = home.services;
  const [first] = await deck.listBoards();
  await act(async () => { await home.services.boards.refresh(); });
  await act(async () => home.navigate('deck:' + first.id));
  const board = one('Board').props;
  await act(async () => board.onOpen(first.id, 101));
  jest.spyOn(board.controller, 'flush').mockRejectedValueOnce(failure);
  await act(async () => one('CardSheet').props.onClose());
  expect(one('Notice').props.message).toBe(message);
});

test('the card sheet closes when its board goes away', async () => {
  const home = await demo();
  const { deck } = home.services;
  const [first] = await deck.listBoards();
  await act(async () => { await home.services.boards.refresh(); });
  await act(async () => home.navigate('deck:' + first.id));
  const board = one('Board').props;
  await act(async () => board.onOpen(first.id, 101));
  expect(one('CardSheet')).toBeDefined();
  await act(async () => {
    board.controller.deleteBoard();
    await board.controller.flush();
  });
  expect(one('CardSheet')).toBeUndefined();
  // Another board opens as usual: its screen is active, not left behind a sheet that is gone.
  const next = await deck.createBoard({ title: 'Next', color: '007aff' });
  await act(async () => { await home.services.boards.refresh(); });
  await act(async () => home.navigate('deck:' + next.id));
  expect(one('Board').props.active).toBe(true);
});

test('a demo board that went away leaves the live controllers, as an account\'s does', async () => {
  const started = startedRuntimes();
  const home = await demo();
  const { deck } = home.services;
  const { controllers } = started.at(-1)!;
  const [first] = await deck.listBoards();
  await act(async () => { await home.services.boards.refresh(); });
  await act(async () => home.navigate('deck:' + first.id));
  const { controller } = one('Board').props;
  expect(controllers.get(first.id)).toBe(controller);
  await act(async () => {
    controller.deleteBoard();
    await controller.flush();
  });
  expect(controllers.has(first.id)).toBe(false);
  expect(one('Board')).toBeUndefined();
});
test('a board created here opens at once; its route and card sheet follow it to the id its create got (D5)', async () => {
  const home = await demo();
  const { deck, boards } = home.services as HomeServices & { deck: MemoryDeckStore; boards: BoardListController };
  const post = deck.createBoard.bind(deck);
  let answer!: () => void;
  jest.spyOn(deck, 'createBoard').mockImplementationOnce(async (input: { title: string; color: string }) => {
    await new Promise<void>((resolve) => { answer = resolve; });
    return post(input);
  });
  let temp = 0;
  await act(async () => { temp = boards.create({ title: 'Trip', color: '#34C759' }); });
  await act(async () => home.navigate('deck:' + temp));
  const { controller, onOpen } = one('Board').props;
  expect(controller.boardId).toBe(temp);
  let card = 0;
  await act(async () => {
    card = controller.createCard(controller.createStack('To do'), 'Passport');
    onOpen(temp, card);
  });
  expect(one('CardSheet').props.controller).toBe(controller);
  await act(async () => {
    answer();
    await boards.flush();
    await controller.flush();
  });
  const id = boards.current(temp);
  expect(id).toBeGreaterThan(0);
  expect(controller.boardId).toBe(id);
  expect(one('Board').props.controller).toBe(controller);
  expect(one('CardSheet').props).toMatchObject({ controller, cardId: card });
  expect((await deck.listStacks(id)).map((s) => [s.title, s.cards.map((c) => c.title)])).toEqual([['To do', ['Passport']]]);
});

test('while a demo board moves to its id, a view asking for its controller gets the moving one (D5)', async () => {
  const home = await demo();
  const { boards } = home.services as HomeServices & { boards: BoardListController };
  const controllerFor = () => one('Home').props.boardController({ ...boards.board(temp)!, id: temp });
  let temp = 0;
  let release!: () => void;
  let during: unknown;
  let controller!: ReturnType<typeof controllerFor>;
  await act(async () => {
    // In one turn, before the create runs: the board shows under its temporary id.
    temp = boards.create({ title: 'Trip', color: '#34C759' });
    controller = controllerFor();
    const created = controller.boardCreated.bind(controller);
    jest.spyOn(controller, 'boardCreated').mockImplementationOnce(async (...args: Parameters<typeof created>) => {
      during = controllerFor();
      await new Promise<void>((resolve) => { release = resolve; });
      return created(...args);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    release();
    await boards.flush();
  });
  expect(during).toBe(controller);
  expect(controller.boardId).toBe(boards.current(temp));
  expect(controller.boardId).toBeGreaterThan(0);
});

test('a demo board\'s view preferences follow it to its id (D5)', async () => {
  const home = await demo();
  const { deck, boards, meta } = home.services as HomeServices & { deck: MemoryDeckStore; boards: BoardListController };
  const post = deck.createBoard.bind(deck);
  let answer!: () => void;
  jest.spyOn(deck, 'createBoard').mockImplementationOnce(async (input: { title: string; color: string }) => {
    await new Promise<void>((resolve) => { answer = resolve; });
    return post(input);
  });
  let temp = 0;
  await act(async () => {
    temp = boards.create({ title: 'Trip', color: '#34C759' });
    await meta.setBoardPrefs(temp, { view: 'columns' });
  });
  await act(async () => {
    answer();
    await boards.flush();
  });
  const id = boards.current(temp);
  expect(id).toBeGreaterThan(0);
  expect(await meta.getBoardPrefs(id)).toEqual({ view: 'columns' });
  expect(await meta.getBoardPrefs(temp)).toBeNull();
});

// Spec 26: Delete List inside the list goes through Home's removal; Root leaves the list after it.
test('a list deleted from its own settings pops back to Home; a failed delete stays', async () => {
  const lists = cloudLists();
  const home = await demo();
  const { store } = home.services;
  await act(async () => store.refresh());
  const [first, second] = store.getSnapshot().lists;
  await act(async () => home.navigate('tasks:' + first.url));
  const screen = one('TaskList').props;
  // Home (mocked here) registered no removal, so the delete fails and the list stays open.
  let failure: string | undefined;
  await act(async () => { failure = await screen.deleteList(); });
  expect(failure).toBe('Could not delete the list. Try again.');
  expect(one('TaskList')).toBeDefined();
  // After a confirmed delete the sheet closes, then the route pops.
  await act(async () => screen.onDeleted());
  expect(one('TaskList')).toBeUndefined();
  expect(one('Home')).toBeDefined();
  // A list the server no longer has counts as deleted (Home finishes any local cleanup).
  await act(async () => home.navigate('tasks:' + second.url));
  await act(async () => { await lists.deleteList(second.url); await store.refresh(); });
  await act(async () => { failure = await one('TaskList').props.deleteList(); });
  expect(failure).toBeUndefined();
});

test('an open list created here follows it to the address it got when its slug was taken', async () => {
  const home = await demo();
  const { store } = home.services;
  await act(async () => store.refresh());
  jest.spyOn(MemoryListCollections.prototype, 'createList').mockRejectedValueOnce(new HttpError('taken', 409));
  let url = '';
  await act(async () => { url = store.collections.create({ displayName: 'Trip', color: '#34C759' }); });
  await act(async () => home.navigate('tasks:' + url));
  await act(async () => { await store.flush(); });
  const moved = store.collections.current(url);
  expect(moved).not.toBe(url);
  const screen = one('TaskList').props;
  expect(screen.source).toBe(store.controllerFor(moved));
  expect(screen.source.getSnapshot().readOnly).toBe(false);
  expect(screen.title).toBe('Trip');
  // The other client's list at the taken address turns up: the open screen stays on ours.
  const lists = cloudLists();
  await act(async () => { await store.refresh(); }); // catches the demo's list API
  await act(async () => { await lists.createList({ displayName: 'Someone else', color: '#FF9500' }, slugOf(url)); });
  await act(async () => { await store.refresh(); });
  expect(store.collections.current(url)).toBe(url);
  expect(one('TaskList').props.source).toBe(store.controllerFor(moved));
});

describe('switching accounts (C7)', () => {
  const first = { server: 'https://one.test', loginName: 'one', appPassword: 'a' };
  const second = { ...first, loginName: 'two' };
  const listUrl = first.server + '/tasks/';
  const rows = (records: MemorySyncStore) => (records as unknown as { rows: Map<string, string> }).rows;

  /** The first account, with an unsent reminder in its records and an expired sign-in. */
  async function expiredWithWork() {
    const stores = new Map<string, MemorySyncStore>();
    jest.mocked(openAccountRecords).mockImplementation((account) => {
      const key = account.loginName;
      return stores.get(key) ?? stores.set(key, new MemorySyncStore()).get(key)!;
    });
    jest.mocked(createAccountStorage).mockImplementation(() => {
      const local = new MemoryKeyValueStore();
      return { local, meta: new LocalMeta(local) };
    });
    const old = openAccountRecords(first) as MemorySyncStore;
    await old.batch([
      { key: 'coll/' + encodeURIComponent(listUrl), value: { url: listUrl, base: { url: listUrl, displayName: 'Tasks', readOnly: false } } },
      { key: taskKey(listUrl, 'u'), value: toRecord({ dirty: true, rev: 1, local: { uid: 'u', title: 'Unsent', tags: [], completed: false, sortOrder: 1 } }) },
    ]);
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 401 }));
    jest.mocked(loadStoredAccount).mockResolvedValue(first);
    const started = startedRuntimes();
    view = createRoot();
    await act(async () => view.render(<Root />));
    const runtime = started.at(-1) as AccountRuntime;
    await act(async () => runtime.hydrate());
    expect(runtime.pendingCount()).toBe(1);
    await act(async () => runtime.deck.listBoards().catch(() => undefined)); // 401: the sign-in expired
    expect(one('Expired')).toBeDefined();
    return { old, runtime, started };
  }

  test('Discard and Switch clears the old account\'s records before the new one starts', async () => {
    const { old, runtime, started } = await expiredWithWork();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      buttons?.find((b) => b.text === 'Discard and switch')?.onPress?.();
    });
    await act(async () => one('Expired').props.onSignedIn(second));
    expect(alert).toHaveBeenCalledWith('Switch accounts?', expect.anything(), expect.anything());
    expect(rows(old).size).toBe(0);
    expect(storeAccount).toHaveBeenCalledWith(second);
    expect(started.at(-1)).not.toBe(runtime);
  });

  test('a failed clear is tried again after an alert', async () => {
    const { old } = await expiredWithWork();
    const clear = jest.spyOn(old, 'clear').mockRejectedValueOnce(new Error('disk'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      const button = buttons?.find((b) => b.text === 'Discard and switch' || b.text === 'Retry');
      button?.onPress?.();
    });
    await act(async () => one('Expired').props.onSignedIn(second));
    expect(alert.mock.calls.map(([title]) => title)).toEqual(['Switch accounts?', "Could not remove this account's data."]);
    expect(clear).toHaveBeenCalledTimes(2);
    expect(rows(old).size).toBe(0);
  });
});

test("the demo's sync passes plan a tag edit made without a board listing again (E1 review M6)", async () => {
  const home = await demo();
  const { deck, store, sync } = home.services as RootHome & { deck: MemoryDeckStore };
  await act(async () => { await store.tagEdits.add({ from: 'To review', to: 'Check' }, { planned: false }); });
  await act(async () => {
    await sync.run();
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  });
  const titles = (await deck.listBoards()).flatMap((b) => b.labels.map((l) => l.title));
  expect(titles).toContain('Check');
  expect(titles).not.toContain('To review');
  expect(store.tagEdits.count).toBe(0);
});

test('the conflict editor sits over the stack: new conflicts open it, Later closes it, Home’s menu opens it again (F1)', async () => {
  const home = await demo();
  const { store } = home.services as RootHome;
  const sheet = () => one('ConflictSheet').props;
  expect(sheet().center).toBe(store.conflicts);
  expect(sheet().isPresented).toBe(false);
  expect(one('Home').props.conflicts.count).toBe(0);
  await act(async () => {
    await store.conflicts.record({
      id: 'x', owner: { kind: 'collections' }, kind: 'containerGone',
      object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' }, options: [{ id: 'discard', label: 'Discard' }],
    });
  });
  expect(sheet().isPresented).toBe(true);
  expect(one('Home').props.conflicts.count).toBe(1);
  await act(async () => sheet().onClose());
  expect(sheet().isPresented).toBe(false);
  await act(async () => one('Home').props.conflicts.open());
  expect(sheet().isPresented).toBe(true);
});
