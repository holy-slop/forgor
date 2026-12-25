import { act } from 'react';
import { createRoot } from 'test-renderer';
import { editingActivity } from '../../../ui/editingActivity';
import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import type { Workspace } from '../../../data/workspace';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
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
jest.mock('../useHome', () => ({
  useHome: () => ({
    rows: [], home: { rows: [], counts: {}, smart: [], tags: [] }, lists: [], tasks: [], refresh: jest.fn(),
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}), SearchResults: 'SearchResults' }));
jest.mock('../../smart/SmartEditor', () => ({}));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));


let workspace: Workspace;
beforeEach(async () => { ({ workspace } = await makeWorkspace()); });
const home = (conflicts?: { count: number; open(): void }) => withWorkspace(workspace,
  <HomeScreen services={{} as any} navigate={jest.fn()} active conflicts={conflicts} />);

async function render(conflicts?: { count: number; open(): void }) {
  const root = createRoot();
  await act(async () => root.render(home(conflicts)));
  return root;
}

test('Resolve Conflicts (N) shows while there are conflicts and opens the editor', async () => {
  const open = jest.fn();
  const root = await render({ count: 2, open });
  const item = root.container.queryAll((i) => i.props.testID === 'home-resolve-conflicts')[0];
  expect(item.props.label).toBe('Resolve Conflicts (2)');
  await act(async () => item.props.onPress());
  expect(open).toHaveBeenCalledTimes(1);
  await act(async () => root.render(home({ count: 0, open })));
  expect(root.container.queryAll((i) => i.props.testID === 'home-resolve-conflicts')).toEqual([]);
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
