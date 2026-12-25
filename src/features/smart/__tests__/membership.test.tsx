/**
 * Smart results show only the lists on the device (a deleted list leaves them, pins included),
 * Refresh runs the sync pass, and the Smart notice alert acknowledges the event it showed.
 */
import { act, useSyncExternalStore } from 'react';
import { createRoot } from 'test-renderer';
import type { Workspace } from '../../../data/workspace';
import { localDayOf } from '../../../model';
import { buildHome } from '../../home/home';
import { demoWorkspace, workspaceHome } from '../../__tests__/helpers/workspaceSource';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import type { AccountSource } from '../../sources';
import { sectionsFor } from '../sections';
import { SmartScreen } from '../SmartScreen';
import { useSmartRows } from '../useSmartRows';

jest.mock('@expo/ui/swift-ui', () => {
  const wrapper = ({ children }: React.PropsWithChildren) => children;
  return new Proxy(
    {
      Alert: Object.assign(
        (p: React.PropsWithChildren<{ isPresented: boolean }>) => (p.isPresented ? p.children : null),
        { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' },
      ),
      SwipeActions: Object.assign(wrapper, { Actions: 'Swipe' }),
      Toolbar: Object.assign(wrapper, { Content: 'Content' }),
    },
    { get: (obj, key: string) => Reflect.get(obj, key) ?? key },
  );
});
jest.mock('@expo/ui/swift-ui/modifiers', () => {
  const modifier = (v: unknown) => v;
  return new Proxy(
    { shapes: { rectangle: modifier }, Animation: { easeInOut: modifier, snappy: modifier } },
    { get: (obj, key: string) => Reflect.get(obj, key) ?? modifier },
  );
});
jest.mock('../../../ui/theme', () => ({ ...jest.requireActual('../../../ui/theme'), rowChrome: () => [], secondaryText: 'secondary' }));
jest.mock('../../../ui/components/AddBubble', () => ({
  ...jest.requireActual('../../../ui/components/AddBubble'),
  AddBubble: 'Button',
}));
jest.mock('../../../ui/components/ListHeading', () => ({ ListHeading: 'Heading', useTitleInBar: () => ({}) }));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));
jest.mock('../../../ui/components/States', () => ({ EmptyState: 'Empty', LoadingState: 'Loading', ErrorBanner: 'Banner', StatusLine: 'Status' }));
jest.mock('../../tasks/EditableTitle', () => ({ EditableTitle: 'Field' }));
jest.mock('../../tasks/TaskRowDetails', () => ({ TaskRowDetails: 'Details' }));
jest.mock('../../../ui/dateFormat', () => ({ ...jest.requireActual('../../../ui/dateFormat'), formatDue: String }));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));
jest.mock('../../tasks/TaskListToolbar', () => ({ ages: ['All'] }));
jest.mock('../SmartEditor', () => ({}));

const now = new Date(2026, 11, 16, 12);

let view: ReturnType<typeof createRoot>;
let workspace: Workspace;
let account: AccountSource;
let ids: Record<string, string>;
const find = (id: string) => view.container.queryAll((i) => i.props.testID === id)[0];
const press = (id: string) => act(async () => { await find(id).props.onPress(); });
const notice = () => view.container.queryAll((i) => i.type === 'Notice')[0].props;
const data = () => ({ tasks: account.tasks(), lists: account.lists(), dueItems: [] });
/** Rendered reminder rows (their title buttons) of a list. */
const rowsOf = (url: string) =>
  view.container.queryAll((i) => typeof i.props.testID === 'string' && i.props.testID.startsWith('title-'))
    .filter((i) => account.task(url, i.props.testID.slice('title-'.length)));

async function setup(sync?: { run(): Promise<void> }) {
  view = createRoot();
  ({ workspace, ids, account } = await demoWorkspace(now));
  const services = workspaceHome(workspace, sync ? { sync } : {});
  const screen = (route: string) =>
    act(async () =>
      view.render(withWorkspace(workspace,
        <SmartScreen services={services} route={route} active close={jest.fn()} card={async () => {}} />)),
    );
  return { meta: services.meta, screen };
}

afterEach(async () => {
  await act(async () => view.unmount());
  workspace.dispose();
});

test.each(['smart:Today', 'smart:Scheduled', 'smart:All', 'smart:Completed', 'search:e', 'tag:produce'])(
  '%s shows nothing from a deleted list', async (route) => {
    const { screen } = await setup();
    const groceries = ids.Groceries;
    const keys = (s: ReturnType<typeof sectionsFor>) => s.flatMap((g) => g.items).filter((i) => i.kind === 'task').map((i) => i.listUrl);
    expect(keys(sectionsFor(route, data(), now, true))).toContain(groceries);
    await act(async () => account.deleteList(groceries));
    const sections = sectionsFor(route, data(), now, true);
    expect(keys(sections)).not.toContain(groceries);
    expect(sections.every((g) => g.listUrl !== groceries)).toBe(true);
    if (!route.startsWith('search:')) await screen(route);
    expect(rowsOf(groceries)).toEqual([]);
  },
);

test('Home counts and a custom Smart List whose only source list was deleted count nothing and show No Reminders', async () => {
  const { meta, screen } = await setup();
  const definition = { id: 'g', name: 'Groceries only', icon: 'cart', color: '#34C759',
    filter: { includeCompleted: false, listUrls: [ids.Groceries] } };
  await meta.setSmartLists([definition]);
  expect(buildHome(data(), [], [definition], now).smart[0].count).toBeGreaterThan(0);
  await act(async () => account.deleteList(ids.Groceries));
  const home = buildHome(data(), [], [definition], now);
  expect(home.smart[0].count).toBe(0);
  expect(home.counts.all).toBe(account.tasks().filter(({ task }) => !task.completed).length);
  expect(home.rows.some((r) => r.kind === 'list' && r.list.url === ids.Groceries)).toBe(false);
  await screen('custom:g');
  expect(view.container.queryAll((i) => i.type === 'Empty')).toHaveLength(1);
});

test.each(['pull', 'menu'])('smart Refresh (%s) runs the sync pass', async (how) => {
  const run = jest.fn(async () => {});
  const { screen } = await setup({ run });
  await screen('smart:Today');
  if (how === 'menu') await press('smart-refresh');
  else {
    const list = view.container.queryAll((i) => i.type === 'List')[0];
    const refresh = list.props.modifiers.find((m: unknown) => typeof m === 'function');
    await act(async () => refresh());
  }
  expect(run).toHaveBeenCalledTimes(1);
});

test('the Smart notice alert acknowledges the event it showed, not a newer one', async () => {
  const { screen } = await setup();
  // Work's notice shows; then one of Reminders arrives, which ranks before it.
  const first = account.listSource(ids.Work);
  const second = account.listSource(ids.Reminders);
  first.note('First notice');
  await screen('smart:Today');
  const shown = notice();
  expect(shown.message).toBe('First notice');
  await act(async () => { second.note('Second notice'); });
  expect(notice().eventKey).not.toBe(shown.eventKey);
  await act(async () => shown.onDismiss(shown.eventKey));
  expect(first.getSnapshot().notice).toBeUndefined();
  expect(second.getSnapshot().notice).toBe('Second notice');
  const next = notice();
  expect(next.message).toBe('Second notice');
  await act(async () => next.onDismiss(next.eventKey));
  expect(second.getSnapshot().notice).toBeUndefined();
});

describe('QA2 #1: + puts the focused draft directly under the section it targets', () => {
  async function rows(route: string) {
    ({ workspace, ids, account } = await demoWorkspace(now));
    view = createRoot();
    let result!: ReturnType<typeof useSmartRows>;
    function Screen() {
      const tasks = useSyncExternalStore(account.subscribe, account.tasks);
      result = useSmartRows(account, sectionsFor(route, { tasks, dueItems: [] }, now, false));
      return <>{result.bindings}</>;
    }
    await act(async () => view.render(<Screen />));
    return () => result;
  }
  const day = localDayOf(now);

  test.each([
    ['smart:Today', { id: 'allDay', day, title: 'All-Day', items: [] }],
    ['smart:Scheduled', { id: day, day, title: 'Today', items: [] }],
  ])('%s', async (route, section) => {
    const result = await rows(route);
    const target = result().groups.find((g) => g.id === section.id)!;
    expect(target.items.length).toBeGreaterThan(1); // a draft at the end would sit below them
    const first = ids.Reminders;
    await act(async () => result().add(first, section));
    const { editingUid, tasks } = account.listSource(first).getSnapshot().ui;
    const group = result().groups.find((g) => g.id === section.id)!;
    const head = group.items[0];
    expect(head.kind === 'task' && head.task.uid).toBe(editingUid);
    expect(head.kind === 'task' && result().props(head, group)?.isEditing).toBe(true);
    expect(tasks[editingUid!]?.due).toBe(day);
  });
});

describe('I1: a pin cannot bring back a deleted list', () => {
  test.each(['smart:Scheduled', 'custom:g'])('%s', async (route) => {
    const { meta, screen } = await setup();
    const groceries = ids.Groceries;
    await meta.setSmartLists([{ id: 'g', name: 'Groceries only', icon: 'cart', color: '#34C759',
      filter: { includeCompleted: false, listUrls: [groceries] } }]);
    // A dated reminder in Groceries, being edited on the screen (pinned).
    const tasks = account.listSource(groceries).getSnapshot().ui.tasks;
    const uid = Object.values(tasks).find((t) => !t.completed && !t.parentUid)!.uid;
    await act(async () => {
      account.dispatch(groceries, { type: 'setTasks', tasks: { ...tasks, [uid]: { ...tasks[uid], due: localDayOf(now) } } });
    });
    await screen(route);
    expect(find('title-' + uid)).toBeDefined();
    await act(async () => { account.dispatch(groceries, { type: 'startEditing', uid }); });
    expect(account.listSource(groceries).getSnapshot().ui.editingUid).toBe(uid);
    await act(async () => account.deleteList(groceries));
    await screen(route);
    expect(find('title-' + uid)).toBeUndefined();
    expect(view.container.queryAll((i) => i.type === 'Field')).toEqual([]);
    if (route === 'custom:g') expect(view.container.queryAll((i) => i.type === 'Empty')).toHaveLength(1);
  });
});
