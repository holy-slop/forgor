import { act } from 'react';
import { Alert } from 'react-native';
import { createRoot } from 'test-renderer';
import { Root } from '../Root';
import { loadStoredAccount } from '../platform/accountStorage';

jest.mock('@expo/ui/swift-ui', () => ({
  Host: 'Host', ZStack: 'Stack', NavigationStack: 'Navigation', NavigationDestination: 'Destination',
}));
jest.mock('../platform/accountStorage', () => ({
  loadStoredAccount: jest.fn(), storeAccount: jest.fn(), forgetAccount: jest.fn(),
}));
jest.mock('../platform/localMeta', () => ({ createAccountStorage: jest.fn() }));
jest.mock('../features/auth/LoginScreen', () => ({ LoginScreen: 'Login' }));
jest.mock('../features/auth/ExpiredSession', () => ({ ExpiredSession: 'Expired' }));
jest.mock('../features/home/HomeScreen', () => ({ HomeScreen: 'Home' }));
jest.mock('../features/smart/SmartScreen', () => ({ SmartScreen: 'Smart' }));
jest.mock('../features/tasks/TaskListScreen', () => ({ TaskListScreen: 'TaskList' }));
jest.mock('../features/deck/CardDescription', () => ({ useDescriptionNavigation: (_: unknown, set: (p: string[]) => void) => ({ onPathChange: set }) }));
jest.mock('../features/deck/CardScreen', () => ({ CardScreen: 'Card' }));
jest.mock('../features/deck/DeckBoardScreen', () => ({ DeckBoardScreen: 'Board' }));
jest.mock('../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));
jest.mock('../ui/components/States', () => ({ LoadingState: 'Loading' }));

let view: ReturnType<typeof createRoot>;
const one = (type: string) => view.container.queryAll((i) => i.type === type)[0];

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
  const home = await demo();
  const { store, lists } = home.services;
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
