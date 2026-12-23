import { act } from 'react';
import { createRoot } from 'test-renderer';
import { HomeScreen } from '../HomeScreen';

/** Spec 7: Home's tag gear opens Tag Settings; rename and delete ask first, then apply everywhere. */

jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  const wrapper = ({ children }: any) => children;
  return new Proxy({
    useNativeState: String,
    BottomSheet: (props: any) => React.createElement('Sheet', props, props.anchor, props.children),
    Toolbar: Object.assign(wrapper, { Content: 'Content' }),
    Alert: Object.assign((props: any) => React.createElement('AlertHost', props, props.children),
      { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' }),
    ConfirmationDialog: Object.assign(wrapper, { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' }),
    SwipeActions: Object.assign(wrapper, { Actions: 'Actions' }),
    List: Object.assign(wrapper, { ForEach: () => null }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('../../../ui/components/States', () => ({
  ErrorBanner: 'Banner', EmptyState: 'Empty', LoadingState: 'Loading', OfflineBanner: 'Offline',
}));
const mockRefresh = jest.fn(async () => {});
jest.mock('../useHome', () => ({
  useHome: () => ({
    loaded: true, rows: [],
    home: { rows: [], counts: {}, smart: [], tags: [{ tag: 'Work', count: 1 }, { tag: 'Job', count: 1 }] },
    snapshot: {
      listErrors: {}, refusedLists: [], blockedLists: [],
      lists: [{ url: 'a', displayName: 'A', readOnly: false }, { url: 'r', displayName: 'R', readOnly: true }],
      tasks: [
        { listUrl: 'a', task: { tags: ['work'] } }, { listUrl: 'a', task: { tags: ['Work', 'x'] } },
        { listUrl: 'r', task: { tags: ['WORK'] } },
      ],
    },
    error: '', setError: jest.fn(), calendars: [], refresh: mockRefresh,
  }),
}));
const mockEdit = jest.fn(async (..._args: unknown[]) => 0);
jest.mock('../tagEdit', () => ({
  ...jest.requireActual('../tagEdit'),
  editTagEverywhere: (...args: unknown[]) => mockEdit(...args),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}) }));
jest.mock('../../smart/SmartEditor', () => ({}));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));

const boards = [{ id: 1, title: 'Board', color: '0082C9', labels: [{ id: 5, title: 'work', color: 'FF0000' }] }] as any;

async function open() {
  const root = createRoot();
  const onTagEdited = jest.fn();
  await act(async () => root.render(<HomeScreen services={{ store: {} } as any} boards={boards} setBoards={jest.fn()}
    onTagEdited={onTagEdited} navigate={jest.fn()} active signOutLabel="Leave" onSignOut={jest.fn()} />));
  const all = (id: string) => root.container.queryAll(i => i.props.testID === id);
  const get = (id: string) => all(id)[0].props;
  const alert = () => root.container.queryAll(i => i.type === ('AlertHost' as any) && i.props.title !== 'Delete List?')[0].props;
  await act(async () => get('home-edit-start').onPress());
  // My Tags: Job, work (sorted); the gear of work opens its settings.
  await act(async () => get('settings-tag-1').onPress());
  return { root, all, get, alert, onTagEdited };
}

beforeEach(() => {
  mockEdit.mockClear();
  mockRefresh.mockClear();
});

test('rename: Done with a new name asks, then renames everywhere and reloads Home and boards', async () => {
  const { root, get, alert, onTagEdited } = await open();
  expect(get('tag-name').text).toBe('work'); // the board's spelling (myTags)
  expect(alert().isPresented).toBe(false);
  // Done with the name unchanged just closes.
  await act(async () => get('tag-rename').onPress());
  expect(root.container.queryAll(i => i.props.testID === 'tag-name')).toHaveLength(0);
  await act(async () => get('settings-tag-1').onPress());
  await act(async () => get('tag-name').onTextChange('Office'));
  await act(async () => get('tag-rename').onPress());
  expect(alert()).toMatchObject({
    isPresented: true, title: 'Rename ‘work’ on 2 reminders and 1 boards? 1 read-only lists are skipped.',
  });
  expect(mockEdit).not.toHaveBeenCalled();
  await act(async () => get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledWith(expect.anything(), boards, 'work', 'Office');
  expect(onTagEdited).toHaveBeenCalled();
  expect(mockRefresh).toHaveBeenCalled();
  expect(root.container.queryAll(i => i.props.testID === 'tag-edit-failure')).toHaveLength(0);
  await act(async () => root.unmount());
});

test('a name another tag has is a merge, which the page says', async () => {
  const { root, get } = await open();
  await act(async () => get('tag-name').onTextChange('job'));
  expect(root.container.queryAll(i => i.props.children === '‘Job’ already exists. The two tags will be merged.')).toHaveLength(1);
  await act(async () => root.unmount());
});

test('delete asks, deletes everywhere, and a partial failure shows the banner; pull to refresh repeats it', async () => {
  const { root, get, all, alert } = await open();
  await act(async () => get('tag-delete').onPress());
  expect(alert().title).toBe('Delete ‘work’ from 2 reminders and 1 boards? 1 read-only lists are skipped.');
  await act(async () => get('tag-confirm-cancel').onPress());
  expect(mockEdit).not.toHaveBeenCalled();
  mockEdit.mockResolvedValueOnce(2);
  await act(async () => get('tag-delete').onPress());
  await act(async () => get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledWith(expect.anything(), boards, 'work', null);
  expect(get('tag-edit-failure').message).toBe('2 lists or boards couldn’t be updated. Pull to refresh to retry.');
  await act(async () => get('tag-edit-failure').onRetry());
  expect(mockEdit).toHaveBeenCalledTimes(2);
  expect(all('tag-edit-failure')).toHaveLength(0);
  await act(async () => root.unmount());
});
