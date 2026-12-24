import { act } from 'react';
import { Alert } from 'react-native';
import { createRoot } from 'test-renderer';
import { Root } from '../Root';
import { loadStoredAccount } from '../platform/accountStorage';
import { MemoryListCollections } from '../data/demo';
import { HttpError } from '../data/errors';
import { slugOf } from '../data/caldav/collections';

jest.mock('@expo/ui/swift-ui', () => ({
  Host: 'Host', ZStack: 'Stack', NavigationStack: 'Navigation', NavigationDestination: 'Destination',
}));
jest.mock('../platform/accountStorage', () => ({
  loadStoredAccount: jest.fn(), storeAccount: jest.fn(), forgetAccount: jest.fn(),
}));
jest.mock('../platform/localMeta', () => ({ createAccountStorage: jest.fn() }));
jest.mock('../platform/syncStore', () => ({ openAccountRecords: jest.fn() }));
jest.mock('../platform/connectivity', () => ({ networkConnectivity: jest.fn() }));
jest.mock('../features/auth/LoginScreen', () => ({ LoginScreen: 'Login' }));
jest.mock('../features/auth/ExpiredSession', () => ({ ExpiredSession: 'Expired' }));
jest.mock('../features/home/HomeScreen', () => ({ HomeScreen: 'Home' }));
jest.mock('../features/smart/SmartScreen', () => ({ SmartScreen: 'Smart' }));
jest.mock('../features/tasks/TaskListScreen', () => ({ TaskListScreen: 'TaskList' }));
jest.mock('../features/deck/CardDetailsSheet', () => ({ CardDetailsSheet: 'CardSheet' }));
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
  await act(async () => home.setBoards([])); // a later Root render (W8g I1)
  const screen = one('TaskList');
  expect(screen).toBeDefined();
  expect(screen.props.controller).toBe(opened.controller);
  expect(screen.props.title).toBe(displayName);
});

test('a board opens a card in one details sheet; closing it sends the writes, then refreshes due items', async () => {
  const home = await demo();
  const { store, deck } = home.services;
  const boards = await deck.listBoards();
  await act(async () => home.setBoards(boards));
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

test('the card sheet closes when its board goes away', async () => {
  const home = await demo();
  const { deck } = home.services;
  const [first] = await deck.listBoards();
  await act(async () => home.setBoards([first]));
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
  await act(async () => home.setBoards([next]));
  await act(async () => home.navigate('deck:' + next.id));
  expect(one('Board').props.active).toBe(true);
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
  expect(screen.controller).toBe(store.controllerFor(moved));
  expect(screen.controller.getSnapshot().readOnly).toBe(false);
  expect(screen.title).toBe('Trip');
  // The other client's list at the taken address turns up: the open screen stays on ours.
  const lists = cloudLists();
  await act(async () => { await store.refresh(); }); // catches the demo's list API
  await act(async () => { await lists.createList({ displayName: 'Someone else', color: '#FF9500' }, slugOf(url)); });
  await act(async () => { await store.refresh(); });
  expect(store.collections.current(url)).toBe(url);
  expect(one('TaskList').props.controller).toBe(store.controllerFor(moved));
});
