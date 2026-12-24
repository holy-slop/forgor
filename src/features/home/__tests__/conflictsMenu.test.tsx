import { act } from 'react';
import { createRoot } from 'test-renderer';
import { disabled } from '@expo/ui/swift-ui/modifiers';
import { editingActivity } from '../../../ui/editingActivity';
import { HomeScreen } from '../HomeScreen';

/** F1: while conflicts exist, Home's ••• menu has "Resolve Conflicts (N)", which opens the editor. */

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
let mockSearch: { onChange?: (text: string) => void } | undefined;
jest.mock('@expo/ui/swift-ui/modifiers', () => {
  const actual = jest.requireActual('@expo/ui/swift-ui/modifiers');
  return { ...actual, searchable: (text: unknown, options: { onChange?: (text: string) => void }) => {
    mockSearch = options;
    return actual.searchable(text, options);
  } };
});
jest.mock('../../../ui/components/States', () => ({
  ErrorBanner: 'Banner', EmptyState: 'Empty', LoadingState: 'Loading', StatusLine: 'Status',
}));
let mockBlocked = false;
jest.mock('../useHome', () => ({
  useHome: () => ({
    loaded: true, rows: [], blocked: mockBlocked,
    home: { rows: [], counts: {}, smart: [], tags: [] },
    snapshot: { listErrors: {}, keptLists: [] },
    error: '', setError: jest.fn(), calendars: [], refresh: jest.fn(),
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}), SearchResults: 'SearchResults' }));
jest.mock('../../smart/SmartEditor', () => ({}));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));

const store = { subscribe: () => () => {}, getSnapshot: () => 0, keptTitles: () => [], discardKept: jest.fn() };

async function render(conflicts?: { count: number; open(): void }) {
  const root = createRoot();
  await act(async () => root.render(<HomeScreen services={{ store } as any} boards={[]} boardController={jest.fn()}
    navigate={jest.fn()} active signOutLabel="Leave" onSignOut={jest.fn()} conflicts={conflicts} />));
  return root;
}

test('Resolve Conflicts (N) shows while there are conflicts and opens the editor', async () => {
  const open = jest.fn();
  const root = await render({ count: 2, open });
  const item = root.container.queryAll((i) => i.props.testID === 'home-resolve-conflicts')[0];
  expect(item.props.label).toBe('Resolve Conflicts (2)');
  await act(async () => item.props.onPress());
  expect(open).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<HomeScreen services={{ store } as any} boards={[]} boardController={jest.fn()}
    navigate={jest.fn()} active signOutLabel="Leave" onSignOut={jest.fn()} conflicts={{ count: 0, open }} />));
  expect(root.container.queryAll((i) => i.props.testID === 'home-resolve-conflicts')).toEqual([]);
  await act(async () => root.unmount());
});

test('while Home is busy (a move, a list being saved) only Resolve Conflicts stays enabled', async () => {
  mockBlocked = true;
  const root = await render({ count: 1, open: jest.fn() });
  const modifiers = (id: string) => root.container.queryAll((i) => i.props.testID === id)[0].props.modifiers ?? [];
  expect(modifiers('home-menu')).not.toContainEqual(disabled(true));
  expect(modifiers('home-resolve-conflicts')).not.toContainEqual(disabled(true));
  for (const id of ['new-list', 'new-group', 'new-board', 'new-smart', 'home-edit-start']) {
    expect(modifiers(id)).toContainEqual(disabled(true));
  }
  mockBlocked = false;
  await act(async () => root.unmount());
});

test('a search typed on Home counts as editing, so the conflict editor waits until it is cleared', async () => {
  const root = await render({ count: 1, open: jest.fn() });
  expect(editingActivity.getSnapshot()).toBe(0);
  await act(async () => mockSearch!.onChange!('milk'));
  expect(editingActivity.getSnapshot()).toBe(1);
  await act(async () => mockSearch!.onChange!(''));
  expect(editingActivity.getSnapshot()).toBe(0);
  await act(async () => mockSearch!.onChange!('oat'));
  await act(async () => root.unmount());
  expect(editingActivity.getSnapshot()).toBe(0);
});
