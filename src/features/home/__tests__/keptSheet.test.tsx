import { act } from 'react';
import { copyText } from '../../../platform/clipboard';
import { createRoot } from 'test-renderer';
import { HomeScreen } from '../HomeScreen';

jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn() }));

/** FX6 round 5: Home's notice for a list that is gone lets the user read, Copy and Discard kept titles. */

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
  ErrorBanner: 'Banner', EmptyState: 'Empty', LoadingState: 'Loading', OfflineBanner: 'Offline',
}));
jest.mock('../useHome', () => ({
  useHome: () => ({
    loaded: true, rows: [],
    home: { rows: [], counts: {}, smart: [], tags: [] },
    snapshot: {
      listErrors: {}, refusedLists: [],
      blockedLists: [{ url: 'w', name: 'Work', pending: 3 }, { url: 'q', name: 'Queued only', pending: 1 }],
    },
    error: '', setError: jest.fn(), calendars: [], refresh: jest.fn(),
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}) }));
jest.mock('../../smart/SmartEditor', () => ({}));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));

function fakeStore() {
  const listeners = new Set<() => void>();
  let kept: Record<string, { id: number; uid: string; listUrl: string; title: string; at: string }[]> = {
    w: [
      { id: 1, uid: 'a', listUrl: 'w', title: 'First typed', at: '' },
      { id: 2, uid: 'a', listUrl: 'w', title: 'Second typed', at: '' },
    ],
  };
  let version = 0;
  const changed = () => {
    version++;
    for (const l of listeners) l();
  };
  return {
    subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)),
    getSnapshot: () => version,
    keptTitles: (url: string) => kept[url] ?? [],
    discardKept: jest.fn((url: string, id?: number) => {
      kept = { ...kept, [url]: id === undefined ? [] : (kept[url] ?? []).filter((k) => k.id !== id) };
      changed();
    }),
    discardBlocked: jest.fn(),
  };
}

test('Show opens a sheet with each kept title, Copy and Discard per title, and Discard All', async () => {
  const store = fakeStore();
  const root = createRoot();
  await act(async () => root.render(<HomeScreen services={{ store } as any} boards={[]} setBoards={jest.fn()}
    navigate={jest.fn()} active signOutLabel="Leave" onSignOut={jest.fn()} />));
  const find = (id: string): any => root.container.queryAll((i) => i.props.testID === id)[0]?.props;
  const sheet = () => find('kept-sheet');
  expect(sheet().isPresented).toBe(false);
  // Breaker ruling: buttons sharing a List row each have their own (borderless) tap target.
  const borderless = (id: string) => JSON.stringify(find(id).modifiers).includes('borderless');
  expect(['blocked-show-w', 'blocked-discard-w', 'blocked-discard-q'].every(borderless)).toBe(true);
  expect(find('blocked-show-q')).toBeUndefined(); // nothing to show: only queued writes
  await act(async () => find('blocked-show-w').onPress());
  expect(sheet().isPresented).toBe(true);
  expect(find('kept-sheet-title').children).toBe('Unsaved Titles in ‘Work’');
  expect(find('home-kept-1').children).toBe('First typed');
  expect(find('home-kept-2').children).toBe('Second typed');
  expect(['home-kept-copy-1', 'home-kept-discard-1', 'home-kept-copy-2', 'home-kept-discard-2'].every(borderless)).toBe(true);
  const copy = copyText as jest.Mock;
  await act(async () => find('home-kept-copy-2').onPress());
  expect(copy).toHaveBeenCalledWith('Second typed');
  await act(async () => find('home-kept-discard-1').onPress());
  expect(store.discardKept).toHaveBeenCalledWith('w', 1);
  expect(find('home-kept-1')).toBeUndefined();
  expect(find('home-kept-2').children).toBe('Second typed');
  await act(async () => find('home-kept-discard-all').onPress());
  expect(store.discardKept).toHaveBeenLastCalledWith('w');
  expect(store.discardBlocked).not.toHaveBeenCalled(); // queued writes are not the sheet's to discard
  expect(sheet().isPresented).toBe(false); // nothing left to show
  await act(async () => root.unmount());
});
