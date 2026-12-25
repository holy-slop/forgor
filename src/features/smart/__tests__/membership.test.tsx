import { localSync } from '../../../data/sync/scheduler';
/**
 * FX6: smart results come from the browseable inventory only, smart Refresh flushes (and resends
 * refused writes) before reading, and the Smart notice alert acknowledges the event it showed.
 * A removed list with work and a list with refused writes wait in the list's conflict.
 */
import { act, useSyncExternalStore } from 'react';
import { createRoot } from 'test-renderer';
import { AccountStore } from '../../../data/accountStore';
import { BoardListController } from '../../../data/deck';
import { createDemoDeckStore, createDemoStore, DEMO_LISTS, MemoryListCollections } from '../../../data/demo';
import { HttpError } from '../../../data/errors';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { localDayOf } from '../../../model';
import { buildHome } from '../../home/home';
import { sectionsFor } from '../sections';
import { accountSourceFor } from '../../../accountStoreSource';
import { SmartScreen } from '../SmartScreen';
import { useSmartRows } from '../useSmartRows';
import { instrument, type CalDavFaults } from '../../../data/__tests__/helpers/caldav';
import { conflictId, type Conflict } from '../../../data/sync/conflicts';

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

const [first, groceries] = DEMO_LISTS;
const now = new Date(2026, 11, 16, 12);

let view: ReturnType<typeof createRoot>;
let store: AccountStore;
const find = (id: string) => view.container.queryAll((i) => i.props.testID === id)[0];
const press = (id: string) => act(async () => { await find(id).props.onPress(); });
const notice = () => view.container.queryAll((i) => i.type === 'Notice')[0].props;
/** Rendered reminder rows (their title buttons) of a list. */
/** The list's conflict of this kind, once the list changes have settled. */
async function listConflict(url: string, kind: Conflict['kind']) {
  await store.collections.settled();
  return store.conflicts.getSnapshot().conflicts.find((c) => c.id === conflictId({ kind: 'collections' }, url, kind));
}
const rowsOf = (url: string) =>
  view.container.queryAll((i) => typeof i.props.testID === 'string' && i.props.testID.startsWith('title-'))
    .filter((i) => store.task(url, i.props.testID.slice('title-'.length)));

async function setup() {
  view = createRoot();
  const local = new MemoryKeyValueStore();
  const todos = instrument(createDemoStore(now));
  const lists = new MemoryListCollections(DEMO_LISTS);
  // Discovery can stop (and start again) returning a list, keeping its URL.
  const hidden = new Set<string>();
  const listing = { listTaskLists: async () => (await lists.listTaskLists()).filter((l) => !hidden.has(l.url)) };
  store = new AccountStore({ local, todos, lists: listing, now: () => now });
  await store.refresh();
  const meta = new LocalMeta(local);
  const discover = (url: string, present: boolean) => act(async () => {
    if (present) hidden.delete(url);
    else hidden.add(url);
    await store.refresh();
  });
  const deck = createDemoDeckStore();
  const boards = new BoardListController({ api: deck });
  const services = { store, account: accountSourceFor(store), deck, meta, boards, sync: localSync(store, boards) };
  const screen = (route: string) =>
    act(async () =>
      view.render(<SmartScreen services={services} route={route} active close={jest.fn()} card={async () => {}} />),
    );
  return { todos, lists, meta, screen, discover };
}

/** Leaves Groceries with an unsaved edit, then removes it from discovery. */
async function removeWithPendingWork(todos: CalDavFaults, lists: MemoryListCollections) {
  const [uid] = Object.keys(store.controllerFor(groceries.url).getSnapshot().ui.tasks);
  todos.failWhen = (call) => call.startsWith('PUT') && new TypeError('Network request failed');
  store.dispatch(groceries.url, { type: 'rename', uid, title: 'Unsaved' });
  await store.flush();
  await lists.deleteList(groceries.url);
  await act(async () => store.refresh());
  todos.failWhen = undefined;
  return uid;
}

afterEach(async () => {
  await act(async () => view.unmount());
  store.dispose();
});

test.each(['smart:Today', 'smart:Scheduled', 'smart:All', 'smart:Completed', 'search:e', 'tag:produce'])(
  '%s shows nothing from a removed list kept for recovery', async (route) => {
    const { todos, lists, screen } = await setup();
    const before = sectionsFor(route, store.getSnapshot(), now, true);
    const uid = await removeWithPendingWork(todos, lists);
    expect(await listConflict(groceries.url, 'containerGone')).toBeDefined();
    const sections = sectionsFor(route, store.getSnapshot(), now, true);
    const keys = (s: typeof sections) => s.flatMap((g) => g.items).filter((i) => i.kind === 'task').map((i) => i.listUrl);
    expect(keys(sections)).not.toContain(groceries.url);
    expect(sections.every((g) => g.listUrl !== groceries.url)).toBe(true);
    if (!route.startsWith('search:')) await screen(route);
    expect(rowsOf(groceries.url)).toEqual([]);
    expect(store.task(groceries.url, uid)?.title).toBe('Unsaved'); // still recoverable
    expect(before).toBeDefined();
  },
);

test('Home counts and a custom Smart List whose only source list vanished count nothing and show No Reminders', async () => {
  const { todos, lists, meta, screen } = await setup();
  const definition = { id: 'g', name: 'Groceries only', icon: 'cart', color: '#34C759',
    filter: { includeCompleted: false, listUrls: [groceries.url] } };
  await meta.setSmartLists([definition]);
  const counted = buildHome(store.getSnapshot(), [], [definition], now);
  expect(counted.smart[0].count).toBeGreaterThan(0);
  await removeWithPendingWork(todos, lists);
  const home = buildHome(store.getSnapshot(), [], [definition], now);
  expect(home.smart[0].count).toBe(0);
  const open = store.getSnapshot().tasks.filter(({ task }) => !task.completed).length;
  expect(home.counts.all).toBe(open);
  expect(store.getSnapshot().tasks.some((t) => t.listUrl === groceries.url)).toBe(false);
  expect(home.rows.some((r) => r.kind === 'list' && r.list.url === groceries.url)).toBe(false);
  await screen('custom:g');
  expect(view.container.queryAll((i) => i.type === 'Empty')).toHaveLength(1);
});

test.each(['pull', 'menu'])('smart Refresh (%s) reads, then resends refused writes', async (how) => {
  const { todos, screen } = await setup();
  const [uid] = Object.keys(store.controllerFor(groceries.url).getSnapshot().ui.tasks);
  todos.failWhen = (call) => call === `PUT ${uid}.ics` && new HttpError('Forbidden', 403);
  store.dispatch(groceries.url, { type: 'rename', uid, title: 'Refused' });
  await store.flush();
  expect((await listConflict(groceries.url, 'readOnly'))?.object.title).toBe('Groceries');
  todos.failWhen = undefined;
  todos.calls.length = 0;
  await screen('smart:Today');
  if (how === 'menu') await press('smart-refresh');
  else {
    const list = view.container.queryAll((i) => i.type === 'List')[0];
    const refresh = list.props.modifiers.find((m: unknown) => typeof m === 'function');
    await act(async () => refresh());
  }
  expect(todos.calls.at(-1)).toBe(`PUT ${uid}.ics`);
  expect(todos.calls.slice(0, -1)).toContain('REPORT');
  expect(await listConflict(groceries.url, 'readOnly')).toBeUndefined();
});

test('the Smart notice alert acknowledges the event it showed, not a newer one', async () => {
  const { screen } = await setup();
  await act(async () => { await store.moveTask(first.url, 'missing', groceries.url); });
  await screen('smart:Today');
  const shown = notice();
  expect(shown.message).toBe(store.getSnapshot().notice);
  // A list notice arrives while the account notice is open.
  const controller = store.controllerFor(first.url);
  const lease = await controller.reserve();
  await act(async () => { controller.dispatch({ type: 'addAtEnd' }); });
  lease.end();
  expect(notice().eventKey).not.toBe(shown.eventKey);
  await act(async () => shown.onDismiss(shown.eventKey));
  expect(store.getSnapshot().notice).toBeUndefined();
  expect(controller.getSnapshot().notice).toBeDefined();
  const next = notice();
  await act(async () => next.onDismiss(next.eventKey));
  expect(controller.getSnapshot().notice).toBeUndefined();
});

describe('QA2 #1: + puts the focused draft directly under the section it targets', () => {
  async function rows(route: string) {
    const local = new MemoryKeyValueStore();
    store = new AccountStore({ local, lists: new MemoryListCollections(DEMO_LISTS), todos: createDemoStore(now), now: () => now });
    await store.refresh();
    view = createRoot();
    let result!: ReturnType<typeof useSmartRows>;
    function Screen() {
      const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
      result = useSmartRows(store, sectionsFor(route, snap, now, false));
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
    await act(async () => result().add(first.url, section));
    const { editingUid } = store.controllerFor(first.url).getSnapshot().ui;
    const group = result().groups.find((g) => g.id === section.id)!;
    const head = group.items[0];
    expect(head.kind === 'task' && head.task.uid).toBe(editingUid);
    expect(head.kind === 'task' && result().props(head, group)?.isEditing).toBe(true);
    expect(store.task(first.url, editingUid!)?.due).toBe(day);
  });
});

describe('I1: a pin cannot bring back a removed list', () => {
  test.each(['smart:Scheduled', 'custom:g'])('%s', async (route) => {
    const { todos, lists, meta, screen } = await setup();
    await meta.setSmartLists([{ id: 'g', name: 'Groceries only', icon: 'cart', color: '#34C759',
      filter: { includeCompleted: false, listUrls: [groceries.url] } }]);
    // A dated reminder in Groceries, being edited on the screen (pinned), with queued work.
    const tasks = store.controllerFor(groceries.url).getSnapshot().ui.tasks;
    const uid = Object.values(tasks).find((t) => !t.completed && !t.parentUid)!.uid;
    await act(async () => {
      store.dispatch(groceries.url, { type: 'setTasks', tasks: { ...tasks, [uid]: { ...tasks[uid], due: localDayOf(now) } } });
      await store.flush();
    });
    await screen(route);
    expect(find('title-' + uid)).toBeDefined();
    await act(async () => { store.dispatch(groceries.url, { type: 'startEditing', uid }); });
    expect(store.controllerFor(groceries.url).getSnapshot().ui.editingUid).toBe(uid);
    todos.failWhen = (call) => call.startsWith('PUT') && new TypeError('Network request failed');
    await act(async () => {
      store.dispatch(groceries.url, { type: 'rename', uid: Object.keys(tasks).at(-1)!, title: 'Queued' });
      await store.flush();
      await lists.deleteList(groceries.url);
      await store.refresh();
    });
    expect(await listConflict(groceries.url, 'containerGone')).toBeDefined();
    await screen(route);
    expect(find('title-' + uid)).toBeUndefined();
    expect(view.container.queryAll((i) => i.type === 'Field')).toEqual([]);
    if (route === 'custom:g') expect(view.container.queryAll((i) => i.type === 'Empty')).toHaveLength(1);
  });
});

test('I3: OK on a list notice never clears the unseen notice of a same-URL replacement controller', async () => {
  const { screen, discover } = await setup();
  const noticeOn = async (url: string) => {
    const controller = store.controllerFor(url);
    const lease = await controller.reserve();
    await act(async () => { controller.dispatch({ type: 'addAtEnd' }); });
    lease.end();
    return controller;
  };
  const original = await noticeOn(first.url);
  await screen('smart:Today');
  const shown = notice(); // the open alert latches this event
  expect(shown.message).toBe(original.getSnapshot().notice);
  await discover(first.url, false);
  await discover(first.url, true);
  const replacement = await noticeOn(first.url);
  expect(replacement).not.toBe(original);
  expect(replacement.getSnapshot().noticeId).toBe(original.getSnapshot().noticeId);
  await act(async () => shown.onDismiss(shown.eventKey));
  expect(replacement.getSnapshot().notice).toBeDefined();
  const next = notice();
  await act(async () => next.onDismiss(next.eventKey));
  expect(replacement.getSnapshot().notice).toBeUndefined();
});
