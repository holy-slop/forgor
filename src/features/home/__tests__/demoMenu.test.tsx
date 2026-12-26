import { act } from 'react';
import { createRoot } from 'test-renderer';
import type { DemoFaults } from '../../../data/demo';
import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import type { Workspace } from '../../../data/workspace';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { HomeScreen } from '../HomeScreen';

/** The Demo submenu of Home's ••• menu: there while the demo is connected (Home is given its faults). */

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
  EmptyState: 'Empty', LoadingState: 'Loading',
}));
jest.mock('../useHome', () => ({
  useHome: () => ({
    rows: [], home: { rows: [], counts: {}, smart: [], tags: [] }, lists: [], tasks: [], refresh: jest.fn(),
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}), SearchResults: 'SearchResults' }));
jest.mock('../../smart/SmartEditor', () => ({}));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'NoticeAlert', NEXT_NOTICE_DELAY_MS: 400 }));

const ITEMS = ['demo-offline', 'demo-cloud-edits', 'demo-fail-move', 'demo-hide-list'];

let workspace: Workspace;
let run: jest.Mock;
beforeEach(async () => {
  ({ workspace } = await makeWorkspace());
  run = jest.fn(async () => undefined);
});

function fakeFaults(): DemoFaults & { hidden: string[] } {
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((l) => l());
  let online = true;
  return {
    get online() {
      return online;
    },
    setOnline(next: boolean) {
      online = next;
      tell();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    hidden: [],
    simulateCloudEdits: jest.fn(async () => 3),
    failNextMove: jest.fn(),
    hideList(id: string) {
      this.hidden.push(id);
      tell();
    },
    lists() {
      return [{ id: 'a', name: 'Reminders' }, { id: 'b', name: 'Work' }].filter((l) => !this.hidden.includes(l.id));
    },
  };
}

let log: jest.Mock;
async function render(faults?: DemoFaults) {
  log = jest.fn();
  const root = createRoot();
  await act(async () => root.render(withWorkspace(workspace,
    <HomeScreen services={{ sync: { run } } as any} navigate={jest.fn()} active faults={faults} log={log} />)));
  return root;
}

/** The text of the notice alert with that title (none: undefined). */
const notice = (root: Awaited<ReturnType<typeof render>>, title: string) => {
  const alert = root.container.queryAll((i) => i.type === 'NoticeAlert' && i.props.title === title)[0];
  return alert?.props.message as string | undefined;
};

const find = (root: Awaited<ReturnType<typeof render>>, testID: string) =>
  root.container.queryAll((i) => i.props.testID === testID);

test('the Demo submenu shows only while the demo is connected', async () => {
  const without = await render();
  for (const id of ['demo-menu', ...ITEMS]) expect(find(without, id)).toEqual([]);
  await act(async () => without.unmount());

  const root = await render(fakeFaults());
  for (const id of ['demo-menu', ...ITEMS]) expect(find(root, id)).toHaveLength(1);
  expect(find(root, 'demo-menu')[0].props.label).toBe('Demo');
  await act(async () => root.unmount());
});

test('each Demo item makes its change, then runs a sync pass', async () => {
  const faults = fakeFaults();
  const root = await render(faults);
  const press = (id: string) => act(async () => find(root, id)[0].props.onPress());

  expect(find(root, 'demo-offline')[0].props.label).toBe('Go Offline');
  await press('demo-offline');
  expect(faults.online).toBe(false);
  expect(run).toHaveBeenCalledTimes(1);
  expect(find(root, 'demo-offline')[0].props.label).toBe('Go Online');
  await press('demo-offline');
  expect(faults.online).toBe(true);
  expect(run).toHaveBeenCalledTimes(2);

  await press('demo-cloud-edits');
  expect(faults.simulateCloudEdits).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledTimes(3);
  // It says how many edits it made.
  expect(notice(root, 'Simulate Cloud Edits')).toBe('3 cloud edits were made.');
  await act(async () => root.container.queryAll((i) => i.type === 'NoticeAlert' && i.props.title === 'Simulate Cloud Edits')[0].props.onDismiss());
  expect(notice(root, 'Simulate Cloud Edits')).toBeUndefined();
  // A failure says so, and is logged by its category only.
  jest.mocked(faults.simulateCloudEdits).mockRejectedValueOnce(new Error('memory://demo/secret-list/ broke'));
  await press('demo-cloud-edits');
  expect(notice(root, 'Simulate Cloud Edits')).toBe('The cloud edits could not be made.');
  expect(log).toHaveBeenCalledWith('demo: simulating cloud edits failed: error');
  expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
  expect(run).toHaveBeenCalledTimes(4);

  await press('demo-fail-move');
  expect(faults.failNextMove).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledTimes(5);

  const lists = () => find(root, 'demo-hide-list')[0].queryAll((i) => /^demo-hide-list-/.test(i.props.testID ?? ''));
  expect(lists().map((i) => i.props.label)).toEqual(['Reminders', 'Work']);
  await act(async () => lists()[1].props.onPress());
  expect(faults.hidden).toEqual(['b']);
  expect(run).toHaveBeenCalledTimes(6);
  expect(lists().map((i) => i.props.label)).toEqual(['Reminders']);
  await act(async () => root.unmount());
});

test('the network label redraws on any change, also one made elsewhere', async () => {
  const faults = fakeFaults();
  const root = await render(faults);
  expect(find(root, 'demo-offline')[0].props.label).toBe('Go Offline');
  await act(async () => faults.setOnline(false));
  expect(find(root, 'demo-offline')[0].props.label).toBe('Go Online');
  expect(run).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test('Hide a List is hidden when every list is hidden', async () => {
  const faults = fakeFaults();
  const root = await render(faults);
  expect(find(root, 'demo-hide-list')).toHaveLength(1);
  await act(async () => faults.hideList('a'));
  expect(find(root, 'demo-hide-list')).toHaveLength(1);
  await act(async () => faults.hideList('b'));
  expect(find(root, 'demo-hide-list')).toEqual([]);
  // The rest of the menu stays.
  for (const id of ['demo-menu', 'demo-offline', 'demo-cloud-edits', 'demo-fail-move']) expect(find(root, id)).toHaveLength(1);
  await act(async () => root.unmount());
});
