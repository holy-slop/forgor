import { act } from 'react';
import { createRoot } from 'test-renderer';
import { HomeScreen } from '../HomeScreen';

/** FX6 I4: Home names every list with refused writes; no other error or dismissal hides one. */

jest.mock('@expo/ui/swift-ui', () => {
  const wrapper = ({ children }: any) => children;
  return new Proxy({
    useNativeState: String,
    BottomSheet: ({ anchor, children }: any) => <>{anchor}{children}</>,
    Toolbar: Object.assign(wrapper, { Content: 'Content' }),
    Alert: Object.assign(wrapper, { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' }),
    SwipeActions: Object.assign(wrapper, { Actions: 'Actions' }),
    List: Object.assign(wrapper, { ForEach: () => null }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('../../../ui/components/States', () => ({
  ErrorBanner: 'Banner', EmptyState: 'Empty', LoadingState: 'Loading', OfflineBanner: 'Offline',
}));
const mockRefused = (url: string, name: string) => ({
  url, name, count: 1, message: `Couldn’t save 1 change in ‘${name}’. Open the list to retry or revert it.`,
});
const mockRefresh = jest.fn(async () => {});
jest.mock('../useHome', () => ({
  useHome: () => ({
    loaded: true, rows: [],
    home: { rows: [], counts: {}, smart: [], tags: [] },
    snapshot: {
      error: 'Could not load your lists.',
      listErrors: { w: 'The server refused the request (HTTP 503).' },
      blockedLists: [],
      refusedLists: [mockRefused('w', 'Work'), mockRefused('p', 'Personal')],
    },
    error: '', setError: jest.fn(), calendars: [], refresh: mockRefresh,
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}) }));
jest.mock('../../smart/SmartEditor', () => ({}));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));

test('each refused list has its own persistent banner with Open, beside the general error', async () => {
  const root = createRoot();
  const navigate = jest.fn();
  const banners = () => root.container.queryAll((i) => i.type === 'Banner').map((i) => i.props);
  await act(async () => root.render(<HomeScreen services={{} as any} boards={[]} setBoards={jest.fn()}
    navigate={navigate} active signOutLabel="Leave" onSignOut={jest.fn()} />));
  const general = banners().find((b) => b.message === 'Could not load your lists.');
  expect(general).toBeDefined();
  const lists = banners().filter((b) => b.testID?.startsWith('refused-list-'));
  expect(lists.map((b) => b.message)).toEqual([mockRefused('w', 'Work').message, mockRefused('p', 'Personal').message]);
  expect(lists.every((b) => b.onDismiss === undefined)).toBe(true);
  await act(async () => general!.onDismiss());
  expect(banners().filter((b) => b.testID?.startsWith('refused-list-'))).toHaveLength(2);
  await act(async () => lists[1].action.onPress());
  expect(navigate).toHaveBeenCalledWith('tasks:p');
  await act(async () => lists[0].onRetry());
  expect(mockRefresh).toHaveBeenCalled();
  await act(async () => root.unmount());
});
