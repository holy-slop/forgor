import { act } from 'react';
import { createRoot } from 'test-renderer';
import { HomeScreen } from '../HomeScreen';

/**
 * C6: when the moves made offline can't be read, Home says so (`movesError`). That message ranks
 * below the loading errors and never hides Home's empty states.
 */

jest.mock('@expo/ui/swift-ui', () => {
  const wrapper = ({ children }: any) => children;
  return new Proxy({
    useNativeState: String,
    BottomSheet: (props: any) => jest.requireActual('react').createElement('Sheet', props, props.anchor, props.children),
    Toolbar: Object.assign(wrapper, { Content: 'Content' }),
    Alert: Object.assign(wrapper, { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' }),
    SwipeActions: Object.assign(wrapper, { Actions: 'Actions' }),
    List: Object.assign(wrapper, { ForEach: () => null }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('../../../ui/components/States', () => ({
  ErrorBanner: 'Banner', EmptyState: 'Empty', LoadingState: 'Loading', StatusLine: 'Status',
}));
const mockSnapshot: {
  listErrors: Record<string, string>; keptLists: never[]; movesError?: string; dueItemsError?: string;
  storageError?: string;
} = {
  listErrors: {},
  keptLists: [],
};
jest.mock('../useHome', () => ({
  useHome: () => ({
    loaded: true, rows: [],
    home: { rows: [], counts: {}, smart: [], tags: [] },
    snapshot: { ...mockSnapshot },
    error: '', setError: jest.fn(), calendars: [], refresh: jest.fn(),
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}) }));
jest.mock('../../smart/SmartEditor', () => ({}));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));

const MOVES = "Moves made offline couldn't be read on this device. Deleted lists wait until they can.";
const DUE = 'Could not load due cards.';

async function mount() {
  const store = { subscribe: () => () => {}, getSnapshot: () => 0, keptTitles: () => [] };
  const root = createRoot();
  const render = () =>
    act(async () => root.render(<HomeScreen services={{ store } as any} boards={[]} boardController={jest.fn()}
      navigate={jest.fn()} active signOutLabel="Leave" onSignOut={jest.fn()} />));
  await render();
  const banners = () => root.container.queryAll((i) => (i.type as unknown) === 'Banner' && !i.props.testID).map((i) => i.props);
  const empty = () => root.container.queryAll((i) => (i.type as unknown) === 'Empty').map((i) => i.props.title);
  return { root, render, banners, empty };
}

afterEach(() => {
  delete mockSnapshot.movesError;
  delete mockSnapshot.dueItemsError;
  delete mockSnapshot.storageError;
});

test("C7: the lists' storage trouble stays on the status line (no Dismiss)", async () => {
  mockSnapshot.storageError = "Saved list changes couldn't be read.";
  const { root, banners } = await mount();
  const status = root.container.queryAll((i) => (i.type as unknown) === 'Status').map((i) => i.props.lines);
  expect(status).toEqual([["Saved list changes couldn't be read."]]);
  expect(banners()).toEqual([]);
  await act(async () => root.unmount());
});

test('offline shows nothing: no status line and no banner', async () => {
  const { root, banners } = await mount();
  expect(root.container.queryAll((i) => (i.type as unknown) === 'Status')).toEqual([]);
  expect(banners()).toEqual([]);
  await act(async () => root.unmount());
});

test('the moves error shows in the banner without hiding the empty states', async () => {
  mockSnapshot.movesError = MOVES;
  const { root, banners, empty } = await mount();
  expect(banners().map((b) => b.message)).toEqual([MOVES]);
  expect(empty()).toEqual(['No lists', 'No boards']);
  await act(async () => root.unmount());
});

test('it ranks below the other errors; dismissed, it no longer hides them', async () => {
  mockSnapshot.movesError = MOVES;
  mockSnapshot.dueItemsError = DUE;
  const { root, render, banners } = await mount();
  expect(banners().map((b) => b.message)).toEqual([DUE]);

  delete mockSnapshot.dueItemsError;
  await render();
  expect(banners().map((b) => b.message)).toEqual([MOVES]);
  await act(async () => banners()[0].onDismiss());
  expect(banners()).toEqual([]);

  mockSnapshot.dueItemsError = DUE;
  await render();
  expect(banners().map((b) => b.message)).toEqual([DUE]);
  await act(async () => root.unmount());
});
