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
    List: Object.assign((props: any) => React.createElement('ListHost', props, props.children), { ForEach: () => null }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('../../../ui/components/States', () => ({
  ErrorBanner: 'Banner', EmptyState: 'Empty', LoadingState: 'Loading', StatusLine: 'Status',
}));
const mockRefresh = jest.fn(async () => {});
const mockTasks: any[] = [];
// useHome's queued tag edit: resolves with the failure to show ('' when it all went through).
const mockEdit = jest.fn(async (..._args: unknown[]) => '');
let mockTagging = false;
jest.mock('../useHome', () => ({
  useHome: () => ({
    loaded: true, rows: [],
    home: { rows: [], counts: {}, smart: [], tags: [{ tag: 'Work', count: 1 }, { tag: 'Job', count: 1 }] },
    snapshot: {
      listErrors: {}, keptLists: [],
      offline: true, notice: 'Some cards moved.',
      lists: [{ url: 'a', displayName: 'A', readOnly: false }, { url: 'r', displayName: 'R', readOnly: true }],
      tasks: mockTasks,
    },
    error: '', setError: jest.fn(), calendars: [], refresh: mockRefresh,
    tagging: mockTagging, editTag: (...args: unknown[]) => mockEdit(...args),
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}) }));
jest.mock('../../smart/SmartEditor', () => ({}));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));

// Board can be managed; Shared (without MANAGE) is skipped, like the read-only list R.
const boards = [
  { id: 1, title: 'Board', color: '0082C9', canManage: true, labels: [{ id: 5, title: 'work', color: 'FF0000' }] },
  { id: 2, title: 'Shared', color: '0082C9', canManage: false, labels: [{ id: 6, title: 'Work', color: 'FF0000' }] },
] as any;

// The account's board controllers: the tag's label ops go into their queues.
const boardController = jest.fn();

async function open() {
  const root = createRoot();
  const onTagEdited = jest.fn();
  await act(async () => root.render(<HomeScreen services={{ store: {} } as any} boards={boards} setBoards={jest.fn()}
    boardController={boardController} onTagEdited={onTagEdited} navigate={jest.fn()} active signOutLabel="Leave" onSignOut={jest.fn()} />));
  const all = (id: string) => root.container.queryAll(i => i.props.testID === id);
  const get = (id: string) => all(id)[0].props;
  const alert = () => root.container.queryAll(i => i.type === ('AlertHost' as any) && i.props.title !== 'Delete List?')[0].props;
  await act(async () => get('home-edit-start').onPress());
  // My Tags: Job, work (sorted); the gear of work opens its settings.
  await act(async () => get('settings-tag-1').onPress());
  return { root, all, get, alert, onTagEdited };
}

beforeEach(() => {
  mockTagging = false;
  mockEdit.mockClear();
  mockRefresh.mockClear();
  mockTasks.splice(0, mockTasks.length,
    { listUrl: 'a', task: { tags: ['work'] } }, { listUrl: 'a', task: { tags: ['Work', 'x'] } },
    { listUrl: 'r', task: { tags: ['WORK'] } });
});

/** Deletes `work`, which fails on two lists or boards: the tag-edit banner shows. */
async function failedDelete() {
  const opened = await open();
  mockEdit.mockResolvedValueOnce('2 lists or boards couldn’t be updated. Pull to refresh to retry.');
  await act(async () => opened.get('tag-delete').onPress());
  await act(async () => opened.get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledTimes(1);
  expect(opened.get('tag-edit-failure').message).toBe('2 lists or boards couldn’t be updated. Pull to refresh to retry.');
  const pull = () => opened.root.container.queryAll(i => i.type === ('ListHost' as any))[0].props.modifiers
    .find((m: any) => m.$type === 'refreshable').eventListener({ id: 1 }).catch(() => {});
  const retryAlert = () => opened.root.container.queryAll(i => i.type === ('AlertHost' as any)
    && typeof i.props.title === 'string' && i.props.title.startsWith('Delete ‘work’'))[0]?.props;
  return { ...opened, pull, retryAlert };
}

test('rename: Done with a new name asks, then renames everywhere and reloads open boards', async () => {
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
    isPresented: true, title: 'Rename ‘work’ to ‘Office’ on 2 reminders and 1 boards? 2 read-only lists or boards are skipped.',
  });
  expect(mockEdit).not.toHaveBeenCalled();
  await act(async () => get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledWith('work', 'Office', boards, boardController);
  expect(onTagEdited).toHaveBeenCalled();
  // The queued edit reloads Home after its writes; joining another refresh could read stale labels.
  expect(mockRefresh).not.toHaveBeenCalled();
  expect(root.container.queryAll(i => i.props.testID === 'tag-edit-failure')).toHaveLength(0);
  await act(async () => root.unmount());
});

test('a name another tag has is a merge, which the page says', async () => {
  const { root, get } = await open();
  await act(async () => get('tag-name').onTextChange('job'));
  expect(root.container.queryAll(i => i.props.children === '‘Job’ already exists. The two tags will be merged.')).toHaveLength(1);
  // Matched as cleaned, like the tag field.
  await act(async () => get('tag-name').onTextChange('#JOB,'));
  expect(root.container.queryAll(i => i.props.children === '‘Job’ already exists. The two tags will be merged.')).toHaveLength(1);
  await act(async () => root.unmount());
});

const doneOff = (props: any) => props.modifiers.some((m: any) => m.$type === 'disabled' && m.disabled);

test('rename cleans the new name like the tag field and the confirmation names it', async () => {
  const { root, get, alert } = await open();
  await act(async () => get('tag-name').onTextChange('  #Day  Job, '));
  await act(async () => get('tag-rename').onPress());
  expect(alert()).toMatchObject({
    isPresented: true, title: 'Rename ‘work’ to ‘Day-Job’ on 2 reminders and 1 boards? 2 read-only lists or boards are skipped.',
  });
  await act(async () => get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledWith('work', 'Day-Job', boards, boardController);
  await act(async () => root.unmount());
});

test('a name that cleans to nothing turns the rename off', async () => {
  const { root, get, alert } = await open();
  for (const name of [' # ', '#,', '']) {
    await act(async () => get('tag-name').onTextChange(name));
    expect(doneOff(get('tag-rename'))).toBe(true);
    await act(async () => get('tag-rename').onPress());
    expect(alert().isPresented).toBe(false);
  }
  expect(mockEdit).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test('a name that cleans to the tag itself is unchanged: Done just closes', async () => {
  const { root, get } = await open();
  await act(async () => get('tag-name').onTextChange('#work,'));
  expect(doneOff(get('tag-rename'))).toBe(false);
  await act(async () => get('tag-rename').onPress());
  expect(root.container.queryAll(i => i.props.testID === 'tag-name')).toHaveLength(0);
  expect(mockEdit).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test('a case-only rename still renames', async () => {
  const { root, get, alert } = await open();
  await act(async () => get('tag-name').onTextChange('Work'));
  await act(async () => get('tag-rename').onPress());
  expect(alert().title).toBe('Rename ‘work’ to ‘Work’ on 2 reminders and 1 boards? 2 read-only lists or boards are skipped.');
  expect(root.container.queryAll(i => typeof i.props.children === 'string' && i.props.children.includes('merged'))).toHaveLength(0);
  await act(async () => get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledWith('work', 'Work', boards, boardController);
  await act(async () => root.unmount());
});

test('a comma is dropped as in the tag field: one tag, not two', async () => {
  const { root, get, alert } = await open();
  await act(async () => get('tag-name').onTextChange('a, b'));
  await act(async () => get('tag-rename').onPress());
  expect(alert().title).toBe('Rename ‘work’ to ‘a-b’ on 2 reminders and 1 boards? 2 read-only lists or boards are skipped.');
  await act(async () => get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledWith('work', 'a-b', boards, boardController);
  await act(async () => root.unmount());
});

test('delete asks, deletes everywhere, and a partial failure shows the banner', async () => {
  const { root, get, alert } = await open();
  await act(async () => get('tag-delete').onPress());
  expect(alert().title).toBe('Delete ‘work’ from 2 reminders and 1 boards? 2 read-only lists or boards are skipped.');
  await act(async () => get('tag-confirm-cancel').onPress());
  expect(mockEdit).not.toHaveBeenCalled();
  mockEdit.mockResolvedValueOnce('2 lists or boards couldn’t be updated. Pull to refresh to retry.');
  await act(async () => get('tag-delete').onPress());
  await act(async () => get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledWith('work', null, boards, boardController);
  expect(get('tag-edit-failure').message).toBe('2 lists or boards couldn’t be updated. Pull to refresh to retry.');
  await act(async () => root.unmount());
});

test('R15: every other banner\'s Retry only refreshes; the failed tag edit is not repeated', async () => {
  const { root, get, all } = await failedDelete();
  mockRefresh.mockClear();
  // Offline is a status line without buttons (C7): the move notice is the other banner.
  expect(root.container.queryAll(i => i.type === ('Status' as any))).toHaveLength(1);
  const others = all('move-notice');
  expect(others).toHaveLength(1);
  for (const banner of others) await act(async () => banner.props.onRetry());
  expect(mockEdit).toHaveBeenCalledTimes(1);
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(get('tag-edit-failure')).toBeTruthy();
  expect(all('tag-retry-confirm')).toHaveLength(0);
  await act(async () => root.unmount());
});

test('R15: pull while the tag banner shows asks again with fresh counts, and confirming repeats the edit', async () => {
  const { root, get, all, pull, retryAlert } = await failedDelete();
  expect(retryAlert()).toBeUndefined();
  // A reminder gained the tag since the first confirmation: the alert counts it.
  mockTasks.push({ listUrl: 'a', task: { tags: ['work'] } });
  mockRefresh.mockClear();
  await act(async () => pull());
  expect(mockEdit).toHaveBeenCalledTimes(1);
  expect(retryAlert()).toMatchObject({
    isPresented: true, title: 'Delete ‘work’ from 3 reminders and 1 boards? 2 read-only lists or boards are skipped.',
  });
  await act(async () => get('tag-retry-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledTimes(2);
  expect(mockEdit).toHaveBeenLastCalledWith('work', null, boards, boardController);
  expect(retryAlert()).toBeUndefined();
  expect(all('tag-edit-failure')).toHaveLength(0);
  expect(mockRefresh).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test('R15: the tag banner\'s Retry asks too; Cancel refreshes and clears the pending edit and the banner', async () => {
  const { root, get, all, retryAlert } = await failedDelete();
  await act(async () => get('tag-edit-failure').onRetry());
  expect(retryAlert()).toMatchObject({ isPresented: true });
  expect(mockEdit).toHaveBeenCalledTimes(1);
  mockRefresh.mockClear();
  await act(async () => get('tag-retry-cancel').onPress());
  expect(mockEdit).toHaveBeenCalledTimes(1);
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(retryAlert()).toBeUndefined();
  expect(all('tag-edit-failure')).toHaveLength(0);
  await act(async () => root.unmount());
});

test('R15: a failed rename asks again with the rename copy', async () => {
  const { root, get } = await open();
  mockEdit.mockResolvedValueOnce('1 lists or boards couldn’t be updated. Pull to refresh to retry.');
  await act(async () => get('tag-name').onTextChange('Office'));
  await act(async () => get('tag-rename').onPress());
  await act(async () => get('tag-confirm').onPress());
  await act(async () => get('tag-edit-failure').onRetry());
  expect(root.container.queryAll(i => i.type === ('AlertHost' as any)
    && i.props.title === 'Rename ‘work’ to ‘Office’ on 2 reminders and 1 boards? 2 read-only lists or boards are skipped.')).toHaveLength(1);
  await act(async () => get('tag-retry-confirm').onPress());
  expect(mockEdit).toHaveBeenLastCalledWith('work', 'Office', boards, boardController);
  await act(async () => root.unmount());
});

test('while a tag edit is queued or running, the tag gears and Tag Settings are disabled', async () => {
  const { root, get } = await open();
  const off = (props: any) => props.modifiers.some((m: any) => m.$type === 'disabled' && m.disabled);
  expect(off(get('settings-tag-1'))).toBe(false);
  expect(get('tag-name')).toBeDefined();
  mockTagging = true;
  await act(async () => get('tag-cancel').onPress());
  expect(off(get('settings-tag-0'))).toBe(true);
  expect(off(get('settings-tag-1'))).toBe(true);
  expect(off(get('tag-1'))).toBe(true);
  await act(async () => get('settings-tag-1').onPress());
  // The sheet's List (name field and Delete Tag) is disabled.
  const sheet = root.container.queryAll(i => i.type === ('ListHost' as any)
    && i.queryAll(c => c.props.testID === 'tag-delete').length > 0).at(-1)!;
  expect(off(sheet.props)).toBe(true);
  await act(async () => root.unmount());
});
