import { act } from 'react';
import { Alert } from 'react-native';
import { createRoot } from 'test-renderer';
import { createDemo, DEMO_TASKS, type DemoRuntime } from '../../../data/demo';
import { statusLines } from '../../../ui/statusLine';
import { HomeScreen } from '../HomeScreen';
import { HIDE_LIST_DELAY_MS } from '../DemoMenu';

/** F2: in demo mode Home's ••• menu has a Demo submenu (network switch and fault hooks). */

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
jest.mock('../useHome', () => ({
  useHome: () => ({
    loaded: true, rows: [], blocked: false,
    home: { rows: [], counts: {}, smart: [], tags: [] },
    snapshot: { listErrors: {}, keptLists: [] },
    error: '', setError: jest.fn(), calendars: [], refresh: jest.fn(),
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}) }));
jest.mock('../../smart/SmartEditor', () => ({}));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));

const store = { subscribe: () => () => {}, getSnapshot: () => 0, keptTitles: () => [], discardKept: jest.fn() };
const NOW = new Date(2026, 11, 15, 12, 0);

let demo: DemoRuntime;
let root: ReturnType<typeof createRoot>;

beforeEach(async () => {
  demo = createDemo({ now: NOW, clock: () => NOW });
  demo.start();
  await demo.sync.run({ join: true });
});

afterEach(async () => {
  await act(async () => root.unmount());
  demo.dispose();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function render(withDemo: boolean) {
  root = createRoot();
  await act(async () => root.render(<HomeScreen services={{ store } as any} boards={[]} boardController={jest.fn()}
    navigate={jest.fn()} active signOutLabel="Leave demo" onSignOut={jest.fn()} demo={withDemo ? demo.faults : undefined} />));
}

const item = (id: string) => root.container.queryAll((i) => i.props.testID === id)[0]?.props;

test('only in demo mode', async () => {
  await render(false);
  expect(item('demo-menu')).toBeUndefined();
});

test('Go Offline / Go Online switches the demo network; offline, Home says what waits', async () => {
  await render(true);
  expect(item('demo-menu')).toMatchObject({ label: 'Demo' });
  expect(item('demo-network').label).toBe('Go Offline');
  await act(async () => item('demo-network').onPress());
  expect(demo.faults.online).toBe(false);
  expect(item('demo-network').label).toBe('Go Online');

  // A change made offline waits; Home's status line (the account store's state) says so.
  const list = demo.store.controllerFor(demo.store.getSnapshot().lists[0].url);
  const [uid] = Object.keys(list.getSnapshot().ui.tasks);
  list.dispatch({ type: 'rename', uid, title: 'Changed offline' });
  await list.flush();
  const snapshot = demo.store.getSnapshot();
  expect(statusLines({ offline: snapshot.offline, waiting: snapshot.waitingCount })).toEqual(['Offline · 1 change waiting']);

  await act(async () => item('demo-network').onPress());
  await demo.sync.run({ join: true });
  expect(item('demo-network').label).toBe('Go Offline');
  expect(demo.store.getSnapshot()).toMatchObject({ offline: false, waitingCount: 0 });
});

test('Simulate Cloud Edits says what changed', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(true);
  await act(async () => item('demo-network').onPress());
  const list = demo.store.controllerFor(demo.store.getSnapshot().lists.find((l) => l.displayName === 'Reminders')!.url);
  list.dispatch({ type: 'rename', uid: DEMO_TASKS.planTrip, title: 'Plan summer trip' });
  await list.flush();
  await act(async () => item('demo-cloud-edits').onPress());
  expect(alert).toHaveBeenCalledWith('Simulate Cloud Edits',
    'Changed 1 reminder and 1 card in the cloud. Go online to see them arrive.');
});

test('Simulate Cloud Edits that fail say so (no unhandled rejection)', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(demo.faults, 'simulateCloudEdits').mockRejectedValue(new Error('broken'));
  await render(true);
  await act(async () => item('demo-cloud-edits').onPress());
  expect(alert).toHaveBeenCalledWith('Simulate Cloud Edits', 'The cloud edits could not be made.');
});

test('Fail Next Move arms the fault and says what happens', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const fail = jest.spyOn(demo.faults, 'failNextMove');
  await render(true);
  await act(async () => item('demo-fail-move').onPress());
  expect(fail).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0][0]).toBe('Fail Next Move');
});

test('Hide a List hides the first list after a delay, time to open it and type', async () => {
  jest.useFakeTimers();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(true);
  const first = demo.store.getSnapshot().lists[0];
  await act(async () => item('demo-hide-list').onPress());
  expect(alert.mock.calls[0][0]).toBe('Hide a List');
  expect(alert.mock.calls[0][1]).toContain(first.displayName);
  expect(demo.store.isBrowseable(first.url)).toBe(true);
  await act(async () => { jest.advanceTimersByTime(HIDE_LIST_DELAY_MS); });
  jest.useRealTimers();
  await demo.sync.run({ join: true });
  expect(demo.store.isBrowseable(first.url)).toBe(false);
});
