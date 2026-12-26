import { act } from 'react';
import { createRoot } from 'test-renderer';
import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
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
  EmptyState: 'Empty', LoadingState: 'Loading',
}));
const mockRefresh = jest.fn(async () => {});
const mockTasks: any[] = [];
// useHome's tag edit (a local transaction): what it resolves with means nothing to the screen.
const mockEdit = jest.fn(async (..._args: unknown[]): Promise<unknown> => undefined);
jest.mock('../useHome', () => ({
  useHome: () => ({
    rows: [],
    home: { rows: [], counts: {}, smart: [], tags: [{ tag: 'Work', count: 1 }, { tag: 'Job', count: 1 }] },
    lists: [{ id: 'a', name: 'A', readOnly: false }, { id: 'r', name: 'R', readOnly: true }],
    tasks: mockTasks,
    refresh: mockRefresh,
    editTag: (...args: unknown[]) => mockEdit(...args),
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}) }));
jest.mock('../../smart/SmartEditor', () => ({}));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));

async function open(log?: (message: string) => void) {
  // Board can be managed; Shared (without MANAGE) is skipped, like the read-only list R.
  const { workspace, ids } = await makeWorkspace({ boards: [
    { title: 'Board', labels: [{ title: 'work', color: '#FF0000' }] },
    { title: 'Shared', labels: [{ title: 'Work', color: '#FF0000' }] },
  ] });
  workspace.store.transact((tx) => {
    tx.put('boards', ids.Shared, { ...tx.get('boards', ids.Shared)!.data, canManage: false });
  });
  const root = createRoot();
  await act(async () => root.render(withWorkspace(workspace,
    <HomeScreen services={{} as any} navigate={jest.fn()} active log={log} />)));
  const all = (id: string) => root.container.queryAll(i => i.props.testID === id);
  const get = (id: string) => all(id)[0].props;
  const alert = () => root.container.queryAll(i => i.type === ('AlertHost' as any) && i.props.title !== 'Delete List?')[0].props;
  await act(async () => get('home-edit-start').onPress());
  // My Tags: Job, work (sorted); the gear of work opens its settings.
  await act(async () => get('settings-tag-1').onPress());
  return { root, all, get, alert };
}

beforeEach(() => {
  mockEdit.mockClear();
  mockRefresh.mockClear();
  mockTasks.splice(0, mockTasks.length,
    { listId: 'a', task: { tags: ['work'] } }, { listId: 'a', task: { tags: ['Work', 'x'] } },
    { listId: 'r', task: { tags: ['WORK'] } });
});

test('rename: Done with a new name asks, then renames everywhere', async () => {
  const { root, get, alert } = await open();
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
  expect(mockEdit).toHaveBeenCalledWith('work', 'Office');
  // The edit is local: Home reads it at once, with no refresh.
  expect(mockRefresh).not.toHaveBeenCalled();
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
  expect(mockEdit).toHaveBeenCalledWith('work', 'Day-Job');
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
  expect(mockEdit).toHaveBeenCalledWith('work', 'Work');
  await act(async () => root.unmount());
});

test('a comma is dropped as in the tag field: one tag, not two', async () => {
  const { root, get, alert } = await open();
  await act(async () => get('tag-name').onTextChange('a, b'));
  await act(async () => get('tag-rename').onPress());
  expect(alert().title).toBe('Rename ‘work’ to ‘a-b’ on 2 reminders and 1 boards? 2 read-only lists or boards are skipped.');
  await act(async () => get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledWith('work', 'a-b');
  await act(async () => root.unmount());
});

test('delete asks, then deletes everywhere', async () => {
  const { root, get, alert } = await open();
  await act(async () => get('tag-delete').onPress());
  expect(alert().title).toBe('Delete ‘work’ from 2 reminders and 1 boards? 2 read-only lists or boards are skipped.');
  await act(async () => get('tag-confirm-cancel').onPress());
  expect(mockEdit).not.toHaveBeenCalled();
  await act(async () => get('tag-delete').onPress());
  await act(async () => get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledWith('work', null);
  expect(root.container.queryAll(i => i.props.testID === 'tag-name')).toHaveLength(0);
  await act(async () => root.unmount());
});

test('a tag edit has no retry state', async () => {
  // The edit is a local transaction: whatever the edit answers, Home keeps no failed edit to retry.
  const { root, get, all } = await open();
  mockEdit.mockResolvedValueOnce('2 lists or boards couldn’t be updated. Pull to refresh to retry.');
  await act(async () => get('tag-delete').onPress());
  await act(async () => get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenCalledWith('work', null);
  const retryRows = () => ['tag-edit-failure', 'tag-retry-confirm', 'tag-retry-cancel'].flatMap(all);
  expect(retryRows()).toHaveLength(0);
  await act(async () => get('settings-tag-1').onPress());
  mockEdit.mockRejectedValueOnce(new Error('disk'));
  await act(async () => get('tag-name').onTextChange('Office'));
  await act(async () => get('tag-rename').onPress());
  await act(async () => get('tag-confirm').onPress());
  expect(mockEdit).toHaveBeenLastCalledWith('work', 'Office');
  expect(retryRows()).toHaveLength(0);
  await act(async () => root.unmount());
});

test('a failed tag edit logs its category only', async () => {
  const log = jest.fn();
  const { root, get } = await open(log);
  mockEdit.mockRejectedValueOnce(new TypeError('Secret tag broke'));
  await act(async () => get('tag-delete').onPress());
  await act(async () => get('tag-confirm').onPress());
  expect(log).toHaveBeenCalledWith('tags: edit failed: error');
  expect(JSON.stringify(log.mock.calls)).not.toContain('Secret');
  await act(async () => root.unmount());
});
