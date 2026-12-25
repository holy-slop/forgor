import { localSync } from '../../../data/sync/scheduler';
import { actOnCard } from '../card';
import { BoardListController, DeckBoardController, DeckDueItemsSource, type DeckBoard } from '../../../data/deck';
import { act } from 'react';
import { createRoot } from 'test-renderer';
import { createTodoIcs, homeCounts, parseTodo, descendantsOf, reparent } from '../../../model';
import { AccountStore } from '../../../data/accountStore';
import {
  createDemoStore,
  createDemoDeckStore,
  DEMO_LISTS,
  DEMO_TASKS,
  MemoryListCollections,
} from '../../../data/demo';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { STILL_MOVING } from '../../../data/movingLocks';
import { ManualConnectivity } from '../../../data/sync/connectivity';
import { MemorySyncStore } from '../../../data/sync/store';
import { transferId } from '../../../data/transfers';
import { SearchResults, useResultDelete } from '../Results';
import { accountSourceFor } from '../../../accountStoreSource';
import { SmartScreen } from '../SmartScreen';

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
jest.mock('../../../ui/components/ListHeading', () => ({
  ListHeading: 'Heading',
  useTitleInBar: () => ({}),
}));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));
jest.mock('../../../ui/components/States', () => ({ EmptyState: 'Empty', LoadingState: 'Loading' }));
jest.mock('../../tasks/EditableTitle', () => ({ EditableTitle: 'Field' }));
jest.mock('../../tasks/TaskRowDetails', () => ({ TaskRowDetails: 'Details' }));
jest.mock('../../../ui/dateFormat', () => ({ ...jest.requireActual('../../../ui/dateFormat'), formatDue: String }));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));
jest.mock('../../tasks/TaskListToolbar', () => ({ ages: ['All'] }));
jest.mock('../SmartEditor', () => ({}));

const a = DEMO_LISTS[0].url;
const b = DEMO_LISTS[1].url;
const empty = { ...DEMO_LISTS[0], url: 'memory://demo/empty/', displayName: 'Empty' };

let view: ReturnType<typeof createRoot>;
let store: AccountStore;
const find = (id: string) => view.container.queryAll((i) => i.props.testID === id)[0];
const press = (id: string) =>
  act(async () => {
    await find(id).props.onPress();
  });
const field = () => view.container.queryAll((i) => i.type === 'Field')[0].props;

async function setup(
  readOnly = false,
  dueItems?: import('../../../data/dueItems').DueItemsSource,
  demo = false,
  deck = createDemoDeckStore(),
  options: Partial<ConstructorParameters<typeof AccountStore>[0]> = {},
) {
  view = createRoot();
  const local = new MemoryKeyValueStore();
  const todos = createDemoStore();
  todos.addList(empty.url);
  const lists = new MemoryListCollections(
    demo ? DEMO_LISTS : [{ ...DEMO_LISTS[0], readOnly }, DEMO_LISTS[1], empty].map((l, order) => ({ ...l, order })),
  );
  store = new AccountStore({ local, todos, lists, dueItems, ...options });
  await store.refresh();
  const boardList = new BoardListController({ api: deck });
  const services = { store, account: accountSourceFor(store), lists, deck, meta: new LocalMeta(local), boards: boardList, sync: localSync(store, boardList) };
  const boards = await services.deck.listBoards();
  const controllers = new Map<number, DeckBoardController>();
  function controllerFor(board: DeckBoard) {
    if (!controllers.has(board.id)) controllers.set(board.id, new DeckBoardController(deck, board));
    return controllers.get(board.id)!;
  }
  const details = jest.fn();
  function Search() {
    const { alert, remove } = useResultDelete(store);
    return (
      <>
        <SearchResults remove={remove} services={services} query="Plan trip" details={details} />
        {alert}
      </>
    );
  }
  const search = () => act(async () => view.render(<Search />));
  const screen = (route: string, active = true) =>
    act(async () =>
      view.render(
        <SmartScreen
          services={services}
          route={'smart:' + route}
          active={active}
          close={jest.fn()}
          card={(item, done) => actOnCard(
            services.deck, boards, controllerFor, item, done, jest.fn(),
          )}
        />,
      ),
    );
  const open = jest.fn();
  const tagScreen = (tag: string) =>
    act(async () =>
      view.render(
        <SmartScreen
          services={services}
          route={'tag:' + tag}
          active
          close={jest.fn()}
          card={jest.fn()}
          deck={{ boards, controllerFor, open }}
        />,
      ),
    );
  return { search, screen, details, lists, todos, deck, controllerFor, tagScreen, open };
}
async function reload() {
  await act(async () => view.unmount());
  await store.flush();
  await store.refresh({ full: true });
}
afterEach(async () => {
  await act(async () => view.unmount());
  store.dispose();
  jest.useRealTimers();
});

test('full swipe on a search parent discloses hidden descendants before recursive delete', async () => {
  const { search } = await setup();
  await search();
  const swipe = () =>
    act(async () => view.container.queryAll((i) => i.props.label === 'Delete')[0].props.onPress());
  const { planTrip, bookHotel, comparePrices, packBags } = DEMO_TASKS;
  const ids = [planTrip, bookHotel, comparePrices, packBags];
  await swipe();
  expect(
    view.container.queryAll((i) => i.type === 'Text').some((i) => i.children.join('').includes('3 subtasks')),
  ).toBe(true);
  await press('subtree-cancel');
  expect(ids.every((id) => store.task(a, id))).toBe(true);
  await swipe();
  const remove = jest.spyOn(store.controllerFor(a), 'deleteTasks');
  await press('subtree-confirm');
  expect(remove).toHaveBeenCalledWith(expect.arrayContaining(ids), 'clear'); // skips cloud reopens (#24)
  await reload();
  expect(ids.some((id) => store.task(a, id))).toBe(false);
});

test('confirmation cancels when a refresh swaps descendants without changing the count', async () => {
  const { search } = await setup();
  const { planTrip, packBags, groceries } = DEMO_TASKS;
  await search();
  await act(async () => view.container.queryAll((i) => i.props.label === 'Delete')[0].props.onPress());
  const tasks = () => store.controllerFor(a).getSnapshot().ui.tasks;
  const detached = reparent(tasks(), packBags, undefined, 0);
  store.dispatch(a, { type: 'setTasks', tasks: reparent(detached, groceries, planTrip, 1) });
  await store.flush();
  await store.refresh({ full: true });
  const children = descendantsOf(tasks(), planTrip);
  expect(children).toHaveLength(3);
  expect(children).toContain(groceries);
  expect(children).not.toContain(packBags);
  await press('subtree-confirm');
  expect(find('subtree-confirm')).toBeUndefined();
  expect(view.container.queryAll((i) => i.type === 'Notice')[0].props.title).toBe('Deletion Cancelled');
  await reload();
  expect(store.task(a, groceries)?.parentUid).toBe(planTrip);
  expect(store.task(a, packBags)).toBeDefined();
  expect(store.task(a, planTrip)).toBeDefined();
});

test('confirmation shows a notice if the root has left the owning list', async () => {
  const { search } = await setup();
  await search();
  await act(async () => view.container.queryAll((i) => i.props.label === 'Delete')[0].props.onPress());
  await store.moveTask(a, DEMO_TASKS.planTrip, b);
  expect(store.task(a, DEMO_TASKS.planTrip)).toBeUndefined();
  await press('subtree-confirm');
  expect(view.container.queryAll((i) => i.type === 'Notice')[0].props.title).toBe('Deletion Cancelled');
  await reload();
  expect(store.task(b, DEMO_TASKS.planTrip)).toBeDefined();
});

test('All shows No Reminders above writable lists when all reminders are hidden', async () => {
  const { screen } = await setup();
  for (const { listUrl, task } of store.getSnapshot().tasks) {
    store.dispatch(listUrl, {
      type: 'setCompleted',
      uid: task.uid,
      completed: true,
      nowIso: new Date().toISOString(),
    });
  }
  await screen('All');
  const emptyState = () => view.container.queryAll((i) => i.type === 'Empty')[0];
  for (const index of [0, 1, 2]) expect(find('section-add-' + index)).toBeDefined();
  expect(emptyState()?.props.title).toBe('No Reminders');
  await press('section-add-2');
  expect(emptyState()).toBeUndefined();
  expect(field().uid).toBeDefined();
});

test.each([true, false])('search title Button opens details with readOnly=%s', async (readOnly) => {
  const { search, details } = await setup(readOnly);
  await search();
  expect(find('search-edit')).toBeUndefined();
  const button = find('title-' + DEMO_TASKS.planTrip);
  expect(button.type).toBe('Button');
  expect(button.props.modifiers).toContain('Open Plan trip');
  await press(button.props.testID);
  expect(details).toHaveBeenCalledWith({ listUrl: a, uid: DEMO_TASKS.planTrip });
});

test('Clear ignores a refused title left behind by a move and keeps the refusal', async () => {
  const { screen } = await setup();
  const c = store.controllerFor(a);
  const lease = await c.reserve();
  const uid = DEMO_TASKS.groceries;
  const edit = { type: 'rename', uid, title: 'unsaved' } as const;
  expect(c.dispatch(edit)).toBe(false);
  lease.end();
  await store.moveTask(a, uid, b);
  c.clearNotice();
  const target = store.getSnapshot().tasks.find((t) => t.listUrl === b && t.task.uid !== uid)!.task.uid;
  store.dispatch(b, { type: 'setCompleted', uid: target, completed: true, nowIso: new Date().toISOString() });
  await screen('Completed');
  await press('clear-0');
  await press('smart-confirm');
  await reload();
  expect(store.task(b, target)).toBeUndefined();
  expect(store.task(b, uid)?.title).toBe('Groceries');
  expect(c.getSnapshot().refusedEdit).toEqual(edit);
});

test('Today regroups on return and reads the local date again on press', async () => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'] });
  jest.setSystemTime(new Date(2026, 11, 16, 23, 59));
  const { screen } = await setup();
  await screen('Today');
  await screen('Today', false);
  jest.setSystemTime(new Date(2026, 11, 17, 0, 1));
  await screen('Today');
  await act(async () => jest.advanceTimersByTime(0));
  expect(find('title-' + DEMO_TASKS.payRent)).toBeDefined();
  jest.setSystemTime(new Date(2026, 11, 18, 0, 1));
  expect(view.container.queryAll(i => i.type === 'Text').at(-1)?.props.modifiers).toContainEqual({ height: 84 });
  await press('smart-add');
  const { uid, drafts } = field();
  drafts.set(uid, 'new day');
  await reload();
  expect(store.task(a, uid)).toMatchObject({ title: 'new day', due: '2026-12-18' });
});

test('All adds directly to an empty non-default calendar', async () => {
  const { screen } = await setup();
  await screen('All');
  const plus = view.container.queryAll((i) => i.props.modifiers?.includes('Add reminder to Empty'))[0];
  await press(plus.props.testID);
  const { uid, drafts } = field();
  drafts.set(uid, 'target');
  await reload();
  expect(store.task(empty.url, uid)?.title).toBe('target');
});

test('Clear protects a candidate with a refused title until the user resolves it', async () => {
  const { screen } = await setup();
  const controller = store.controllerFor(a);
  const lease = await controller.reserve();
  const uid = DEMO_TASKS.oldTask;
  expect(controller.dispatch({ type: 'rename', uid, title: 'unsaved' })).toBe(false);
  lease.end();
  controller.clearNotice();
  await screen('Completed');
  await press('clear-0');
  await press('smart-confirm');
  expect(store.task(a, uid)).toBeDefined();
  expect(view.container.queryAll((i) => i.type === 'Notice')[0].props.message).toContain('Reminders');
  expect(controller.getSnapshot().refusedEdit?.title).toBe('unsaved');
});

test('Scheduled bubble and Return keep Today above future dates through reload', async () => {
  const { screen } = await setup();
  const tasks = store.controllerFor(b).getSnapshot().ui.tasks;
  for (const task of Object.values(tasks)) {
    store.dispatch(b, {
      type: 'setCompleted',
      uid: task.uid,
      completed: true,
      nowIso: new Date().toISOString(),
    });
  }
  await screen('Scheduled');
  const headers = () =>
    view.container
      .queryAll((i) => i.type === 'Button' && i.props.testID?.startsWith('section-add-'))
      .map((i) => i.props.modifiers.at(-1));
  expect(headers()[0]).toBe('Add reminder to Tomorrow');
  await press('smart-add');
  expect(headers()[0]).toBe('Add reminder to Today');
  const first = field();
  await act(async () => first.onSubmitTitle(first.uid, 'scheduled now'));
  expect(headers()[0]).toBe('Add reminder to Today');
  await reload();
  expect(store.task(a, first.uid)?.title).toBe('scheduled now');
  view = createRoot();
  await screen('Scheduled');
  expect(headers().slice(0, 2)).toEqual(['Add reminder to Today', 'Add reminder to Tomorrow']);
});

test.each(['Today', 'Scheduled'])('%s marks overdue Deck captions red', async route => {
  const { screen } = await setup(false, {
    listDueItems: async () => ['2001-01-01', '2099-01-01'].map((due, cardId) => ({
      kind: 'deckCard', boardId: 1, boardTitle: 'Launch', stackId: 1, cardId, title: 'Card', due, done: null,
    })),
  });
  await screen(route);
  const caption = (due: string) => view.container.queryAll(i => i.props.children === 'Deck · Launch · ' + due)[0];
  expect(caption('2001-01-01').props.modifiers).toContain('red');
  // QA2 #9: a secondary line like a reminder's due date, not body text.
  expect(caption('2001-01-01').props.modifiers).toContainEqual({ textStyle: 'footnote' });
  if (route === 'Scheduled') {
    expect(caption('2099-01-01').props.modifiers).toContain('secondary');
    expect(caption('2099-01-01').props.modifiers).toContainEqual({ textStyle: 'footnote' });
  }
});

test('mounted Scheduled caption turns red at the due second', async () => {
  jest.useFakeTimers({ now: new Date(2026, 11, 16, 13) });
  const due = new Date(Date.now() + 10000).toISOString();
  const { screen } = await setup(false, {
    listDueItems: async () => [{
      kind: 'deckCard', boardId: 1, boardTitle: 'Launch', stackId: 1, cardId: 1, title: 'Card', due, done: null,
    }],
  });
  await screen('Scheduled');
  const color = () => view.container.queryAll(i => i.props.children === 'Deck · Launch · ' + due)[0].props.modifiers;
  await act(async () => { jest.advanceTimersByTime(9999); });
  expect(color()).toContain('secondary');
  await act(async () => { jest.advanceTimersByTime(1); });
  expect(color()).toContain('red');
});

test('All exposes Show Completed as a toggle reflecting the current state', async () => {
  const { screen } = await setup();
  await screen('All');
  expect(find('smart-show').props.isOn).toBe(false);
  await act(async () => find('smart-show').props.onIsOnChange(true));
  expect(find('smart-show').props.isOn).toBe(true);
});

test('Today + still saves in the first list after creating and refreshing a demo calendar', async () => {
  const { screen, lists, todos } = await setup(false, undefined, true);
  const first = store.getSnapshot().lists[0].url;
  const probe = await lists.createList({ displayName: 'Probe' });
  todos.addList(probe.url);
  await store.refresh({ full: true });
  await screen('Today');
  await press('smart-add');
  const { uid, drafts } = field();
  drafts.set(uid, 'Check default');
  await reload();
  expect(store.task(first, uid)?.title).toBe('Check default');
});

test('All keeps the completed parent until its last child finishes lingering', async () => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'] });
  const { screen } = await setup();
  const task = { tags: [], completed: false, sortOrder: 1 };
  store.dispatch(empty.url, { type: 'setTasks', tasks: {
    A: { ...task, uid: 'A', title: 'A', completed: true },
    B: { ...task, uid: 'B', title: 'B', parentUid: 'A' },
    C: { ...task, uid: 'C', title: 'C', sortOrder: 2 },
  } });
  await screen('All');
  const order = () => view.container.queryAll(i => /^title-[ABC]$/.test(i.props.testID))
    .map(i => i.props.testID);
  expect(order()).toEqual(['title-A', 'title-B', 'title-C']);
  await press('check-B');
  await act(async () => { jest.advanceTimersByTime(1499); });
  expect(order()).toEqual(['title-A', 'title-B', 'title-C']);
  await act(async () => { jest.advanceTimersByTime(1); });
  expect(order()).toEqual(['title-C']);
});

test('Completed Clear keeps the parent when its surviving child PUT meets a 412', async () => {
  const { screen, todos } = await setup();
  for (const uid of ['root', 'parent', 'child']) {
    todos.seed(uid, createTodoIcs({
      uid, title: uid, tags: [], sortOrder: 1, completed: uid === 'parent',
      parentUid: uid === 'child' ? 'parent' : uid === 'parent' ? 'root' : undefined,
    }, new Date()), a);
  }
  await store.refresh({ full: true });
  todos.tamper(a + 'child.ics', ics => ics.replace('SUMMARY:child', 'SUMMARY:remote'));
  await screen('Completed');
  await press('clear-0');
  await press('smart-confirm');
  await act(async () => { await store.flush(); });
  expect(todos.calls).toContain('PUT child.ics');
  // The lift is merged with the remote rename; Clear still stops because the tasks changed.
  expect(parseTodo(todos.icsOf('child', a)!)!.task).toMatchObject({ parentUid: 'root', title: 'remote' });
  expect(todos.icsOf('parent', a)).toBeDefined();
  expect(view.container.queryAll(i => i.type === 'Notice')[0].props.message).toContain('Clear stopped');
});

test.each([
  [new TypeError('Network request failed'), undefined],
  [new Error('disk'), 'Could not refresh this list. Try again.'],
])('Refresh says nothing for an offline failure (%s)', async (failure, message) => {
  const { screen } = await setup();
  await screen('Today');
  jest.spyOn(store, 'flush').mockRejectedValue(failure);
  await press('smart-refresh');
  expect(view.container.queryAll((i) => i.type === ('Notice' as never))[0].props.message).toBe(message);
});

test.each([
  ['Scheduled', 'due-card-999', 'missing card'],
  ['Today', 'check-card-999', 'missing board'],
  ['Today', 'due-card-999', 'archived board'],
  ['Scheduled', 'check-card-999', 'deleted board'],
  ['Today', 'due-card-999', 'offline'],
  ['Scheduled', 'check-card-999', 'offline'],
])('%s %s reconciles only confirmed absence (%s)', async (route, button, outcome) => {
  const board = (await createDemoDeckStore().listBoards())[0];
  const listDueItems = jest.fn<Promise<import('../../../data/dueItems').DueItem[]>, []>()
    .mockResolvedValueOnce([{
      kind: 'deckCard', boardId: outcome === 'missing board' ? -1 : board.id,
      boardTitle: board.title, stackId: 1, cardId: 999, title: 'Stale', due: '2001-01-01', done: null,
    }]).mockResolvedValue([]);
  const { screen, deck } = await setup(false, { listDueItems });
  const catalog = jest.spyOn(deck, 'listBoards');
  if (outcome === 'archived board') {
    catalog.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('offline'));
  }
  if (outcome === 'deleted board' || outcome === 'offline') {
    jest.spyOn(deck, 'listStacks').mockRejectedValue(new Error('stacks unavailable'));
    if (outcome === 'deleted board') catalog.mockResolvedValue([]);
  }
  const counts = () => {
    const { tasks, dueItems } = store.getSnapshot();
    return homeCounts(tasks, dueItems, { now: new Date() });
  };
  const before = counts();
  await screen(route);
  await press(button);
  const offline = outcome === 'offline';
  expect(listDueItems).toHaveBeenCalledTimes(offline ? 1 : 2);
  if (outcome === 'archived board') expect(catalog).toHaveBeenCalledTimes(1);
  expect(!!find('due-card-999')).toBe(offline);
  expect(counts()).toMatchObject({
    scheduled: before.scheduled - Number(!offline), today: before.today - Number(!offline),
  });
  expect(view.container.queryAll(i => i.type === 'Notice')[0].props.message)
    .toContain(offline ? 'Could not finish' : 'deleted or moved');
});

test.each(['failed', 'missing card', 'missing board'])(
  'Scheduled keeps a live due card when a newer refresh supersedes the action (%s)',
  async outcome => {
    const deck = createDemoDeckStore();
    const feed = new DeckDueItemsSource(deck);
    const item = (await feed.listDueItems()).find(card => !card.done)!;
    const board = (await deck.listBoards()).find(b => b.id === item.boardId)!;
    const reads = jest.spyOn(feed, 'listDueItems');
    const { screen, controllerFor } = await setup(false, feed, false, deck);
    const controller = controllerFor(board);
    await controller.refresh();
    await screen('Scheduled');
    const stacks = await deck.listStacks(board.id);
    const listStacks = jest.spyOn(deck, 'listStacks').mockImplementationOnce(async () => {
      // Hold the action's response until the newer refresh has published its result.
      if (outcome === 'failed') {
        listStacks.mockRejectedValueOnce(new Error('offline'));
        await controller.refresh().catch(() => undefined);
      } else {
        if (outcome === 'missing card') listStacks.mockResolvedValueOnce([]);
        else jest.spyOn(deck, 'listBoards').mockResolvedValueOnce([]);
        await controller.refresh();
      }
      return stacks;
    });
    const row = 'due-card-' + item.cardId;
    await press(row);
    expect(listStacks).toHaveBeenCalledTimes(2);
    if (outcome === 'failed') expect(controller.card(item.cardId)).toBeDefined();
    expect(await new DeckDueItemsSource(deck).listDueItems()).toContainEqual(item);
    expect(find(row)).toBeDefined();
    expect(view.container.queryAll(i => i.type === 'Notice')[0].props.message).toContain('Could not finish');
    expect(reads).toHaveBeenCalledTimes(1);
  },
);

test.each([true, false])('a removed controller requires fresh catalog confirmation (offline %s)', async offline => {
  const deck = createDemoDeckStore();
  const feed = new DeckDueItemsSource(deck);
  const item = (await feed.listDueItems()).find(card => !card.done)!;
  const board = (await deck.listBoards()).find(b => b.id === item.boardId)!;
  const { screen, controllerFor } = await setup(false, feed, false, deck);
  const controller = controllerFor(board);
  controller.archiveBoard();
  await controller.flush();
  expect(controller.getSnapshot().removed).toBe(true);
  if (offline) jest.spyOn(deck, 'listBoards').mockRejectedValueOnce(new Error('offline'));
  await screen('Scheduled');
  const row = 'due-card-' + item.cardId;
  await press(row);
  expect(!!find(row)).toBe(offline);
  expect(view.container.queryAll(i => i.type === 'Notice')[0].props.message)
    .toContain(offline ? 'Could not finish' : 'deleted or moved');
});

test.each(['Today', 'Scheduled'])('%s keeps the same field in place until a dated edit ends', async route => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'] });
  jest.setSystemTime(new Date(2026, 11, 16, 12));
  const { screen } = await setup();
  await screen(route);
  await press('smart-edit-titles');
  const uid = 'demo-basil';
  await press('title-' + uid);
  const fields = () => view.container.queryAll(i => i.type === 'Field');
  const original = fields()[0];
  expect(field().label).toBe('Title');
  expect(field().uid).toBe(uid);
  const title = field().initialTitle;
  await act(async () => {
    expect(field().onDue(uid, title, '2026-12-24')).toBe(true);
  });
  expect(store.task(b, uid)?.due).toBe('2026-12-24');
  expect(fields()).toHaveLength(1);
  expect(fields()[0] === original).toBe(true);
  expect(field().uid).toBe(uid);
  await act(async () => field().onBlurTitle(uid, title));
  expect(fields()).toHaveLength(0);
  expect(!!find('title-' + uid)).toBe(route === 'Scheduled');
});

async function editDatedRow(route: string, day: string) {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'] });
  jest.setSystemTime(new Date(2026, 11, 16, 12));
  const { screen } = await setup();
  const uid = 'demo-basil';
  for (const url of [a, b]) {
    const tasks = { ...store.controllerFor(url).getSnapshot().ui.tasks };
    for (const task of Object.values(tasks)) {
      tasks[task.uid] = { ...task, due: task.uid === uid ? day : '2026-12-16' };
    }
    store.dispatch(url, { type: 'setTasks', tasks });
  }
  await screen(route);
  await press('smart-edit-titles');
  await press('title-' + uid);
  return uid;
}

const dayHeaders = () => view.container.queryAll(i => i.type === 'Text')
  .map(i => i.children.join('')).filter(s => ['Overdue', 'Today', 'All-Day', 'Tomorrow', 'Morning'].includes(s));

test.each(['Today', 'Scheduled'])('%s keeps the last overdue field above today', async route => {
  const uid = await editDatedRow(route, '2026-12-15');
  const headers = dayHeaders();
  expect(headers).toEqual(['Overdue', route === 'Today' ? 'All-Day' : 'Today']);
  const original = view.container.queryAll(i => i.type === 'Field')[0];
  await act(async () => { field().onDue(uid, field().initialTitle, '2026-12-24'); });
  expect(dayHeaders()).toEqual(headers);
  expect(view.container.queryAll(i => i.type === 'Field')[0]).toBe(original);
});

test.each([
  ['Today', new Date(2026, 11, 16, 9).toISOString(), ['All-Day', 'Morning']],
  ['Scheduled', '2026-12-17', ['Today', 'Tomorrow']],
] as const)('%s keeps the last field in its section when yesterday creates Overdue', async (route, due, headers) => {
  const uid = await editDatedRow(route, due);
  const title = field().initialTitle;
  const original = view.container.queryAll(i => i.type === 'Field')[0];
  expect(dayHeaders()).toEqual(headers);
  await act(async () => { expect(field().onDue(uid, title, '2026-12-15')).toBe(true); });
  expect(store.task(b, uid)?.due).toBe('2026-12-15');
  expect(dayHeaders()).toEqual(headers);
  const fields = view.container.queryAll(i => i.type === 'Field');
  expect(fields).toHaveLength(1);
  expect(fields[0]).toBe(original);
  expect(field().uid).toBe(uid);
  await act(async () => field().onBlurTitle(uid, title));
  expect(dayHeaders()).toEqual(['Overdue', headers[0]]);
});

test('Scheduled keeps the pinned Tomorrow editor below Overdue at midnight', async () => {
  const uid = await editDatedRow('Scheduled', '2026-12-17');
  const title = field().initialTitle;
  const original = view.container.queryAll(i => i.type === 'Field')[0];
  await act(async () => { expect(field().onDue(uid, title, '2026-12-24')).toBe(true); });
  expect(dayHeaders()).toEqual(['Today', 'Tomorrow']);

  await act(async () => { jest.advanceTimersByTime(12 * 60 * 60 * 1000); });
  expect(dayHeaders()).toEqual(['Overdue', 'Tomorrow']);
  expect(store.task(b, uid)?.due).toBe('2026-12-24');
  const fields = view.container.queryAll(i => i.type === 'Field');
  expect(fields).toHaveLength(1);
  expect(fields[0]).toBe(original);
  expect(field().uid).toBe(uid);
  await act(async () => field().onBlurTitle(uid, title));
  expect(dayHeaders()).toEqual(['Overdue']);
  expect(find('title-' + uid)).toBeDefined();
});

test('Scheduled Backspace reopens a moved reminder in its current section', async () => {
  const uid = await editDatedRow('Scheduled', '2026-12-17');
  const title = field().initialTitle;
  await act(async () => { field().onDue(uid, title, '2026-12-16'); });
  await act(async () => field().onSubmitTitle(uid, title));
  const draft = view.container.queryAll(i => i.type === 'Field' && i.props.uid !== uid)[0].props;
  await act(async () => draft.onFocusTitle(draft.uid));
  expect(find('title-' + uid)).toBeDefined();
  await act(async () => draft.onBackspaceEmpty(draft.uid));
  expect(field().uid).toBe(uid);
  await act(async () => field().onFocusTitle(uid));
  expect(dayHeaders()).toEqual(['Today']);
  await act(async () => { field().onDue(uid, title, '2026-12-24'); });
  expect(dayHeaders()).toEqual(['Today']);
});

test.each([false, true])('the tag view is a list view: its card circle follows rowLeading (done column: %s)', async doneColumn => {
  const deck = createDemoDeckStore();
  if (doneColumn) {
    const list = deck.listStacks.bind(deck);
    jest.spyOn(deck, 'listStacks').mockImplementation(async (id) =>
      (await list(id)).map((s) => s.title === 'Done' ? { ...s, isDoneColumn: true } : s));
  }
  const { tagScreen, controllerFor } = await setup(false, undefined, false, deck);
  const controller = controllerFor({ id: 1 } as DeckBoard);
  const settle = () => act(async () => {
    await controller.flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await tagScreen('later');
  await settle();
  // T-shirts (102, To do) carries "Later": the circle shows on every board.
  expect(find('check-card-102')).toBeDefined();
  await press('check-card-102');
  await settle();
  // Done column: the card moves there (Deck marks it done; the demo server only reports the column
  // as one through the spy, so its answer keeps the flag clear). Otherwise only the done flag.
  expect(controller.card(102)).toMatchObject(doneColumn ? { stackId: 23 } : { stackId: 21, done: expect.any(String) });
  expect(find('check-card-102')).toBeDefined();
  await press('check-card-102');
  await settle();
  // Unchecking: back to the column before the done column, or the flag cleared in place.
  expect(controller.card(102)).toMatchObject({ stackId: doneColumn ? 22 : 21, done: null });
});

test('the tag view checks a card by its done column, on a board other than the first (R11)', async () => {
  const deck = createDemoDeckStore();
  const { server } = deck;
  // A second board whose last column is a real done column (the server marks moved cards done).
  const board = server.addBoard({ title: 'Second', color: 'E9322D', labels: [{ title: 'Later', color: 'F1DB50' }] });
  const label = server.board(board)!.labels[0].id;
  const backlog = server.addStack(board, { title: 'Backlog', order: 0 });
  const shipped = server.addStack(board, { title: 'Shipped', order: 1, isDoneColumn: true });
  // Flag and column disagree on both cards.
  const early = server.addCard(backlog, { title: 'flagged early', order: 0, done: '2026-12-01T08:00:00.000Z', labelIds: [label] });
  const parked = server.addCard(shipped, { title: 'parked', order: 0, labelIds: [label] });
  const { tagScreen, controllerFor } = await setup(false, undefined, false, deck);
  await tagScreen('later');
  const controller = controllerFor({ id: board } as DeckBoard);
  const settle = () => act(async () => {
    await controllerFor({ id: 1 } as DeckBoard).flush();
    await controller.flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await settle();
  const checked = (id: number) =>
    find('check-card-' + id).queryAll((i) => i.type === 'Image')[0].props.systemName === 'largecircle.fill.circle';
  // Both boards list their "Later" cards; the first board has no done column.
  expect(view.container.queryAll((i) => i.props.children === 'Second')).toHaveLength(1);
  expect(checked(102)).toBe(false);
  // In the done column without the flag: checked. Done outside it: empty.
  expect(checked(parked)).toBe(true);
  expect(checked(early)).toBe(false);
  // Unchecking moves the card out of the done column (Deck clears the flag).
  await press('check-card-' + parked);
  await settle();
  expect(controller.card(parked)).toMatchObject({ stackId: backlog, done: null });
  expect(checked(parked)).toBe(false);
  // Checking moves the done card into the done column.
  await press('check-card-' + early);
  await settle();
  expect(controller.card(early)).toMatchObject({ stackId: shipped, done: expect.any(String) });
  expect(checked(early)).toBe(true);
});

test('the tag view lists cards carrying a label of that name and opens them in the card sheet', async () => {
  const { tagScreen, open, controllerFor } = await setup();
  await tagScreen('later');
  await act(async () => {
    await controllerFor({ id: 1 } as DeckBoard).flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const cards = view.container.queryAll((i) => typeof i.props.testID === 'string' && i.props.testID.startsWith('tag-card-'));
  // "Later" is on the T-shirts (102) and roadmap (104) cards of the demo board.
  expect(cards.map((i) => i.props.testID)).toEqual(['tag-card-102', 'tag-card-104']);
  expect(view.container.queryAll((i) => i.props.children === 'Launch Plan')).toHaveLength(1);
  await press('tag-card-104');
  expect(open).toHaveBeenCalledWith(1, 104);
  // A tag no card carries lists none.
  await tagScreen('nothing-here');
  expect(view.container.queryAll((i) => typeof i.props.testID === 'string' && i.props.testID.startsWith('tag-card-')))
    .toHaveLength(0);
});

test('a due card with a conflict of its own shows the warning mark (F1 review)', async () => {
  const { screen } = await setup(false, {
    listDueItems: async () => [7, 8].map((cardId) => ({
      kind: 'deckCard', boardId: 1, boardTitle: 'Launch', stackId: 1, cardId, title: 'Card ' + cardId, due: '2001-01-01', done: null,
    })),
  });
  await screen('Today');
  expect(find('held-card-7')).toBeUndefined();
  await act(async () => {
    await store.conflicts.record({
      id: 'board:1|7|fields', owner: { kind: 'board', id: 1 }, kind: 'fields',
      object: { type: 'card', key: '7', title: 'Card 7', where: 'Launch › To do' }, fields: [],
    });
  });
  expect(find('held-card-7')).toBeDefined();
  expect(find('held-card-8')).toBeUndefined();
  await act(async () => { await store.conflicts.drop('board:1|7|fields'); });
  expect(find('held-card-7')).toBeUndefined();
});

test('a task a queued move brings shows as Moving in smart results; edits say it is still moving; a held move shows the mark', async () => {
  const network = new ManualConnectivity(true);
  const { screen } = await setup(false, undefined, false, undefined, { records: new MemorySyncStore(), connectivity: network });
  const uid = DEMO_TASKS.groceries;
  network.set(false);
  expect((await store.moveTask(a, uid, b)).placement).toBe('queued');
  await screen('All');
  expect(find('moving-' + uid)).toBeDefined();
  expect(find('held-task-' + uid)).toBeUndefined();
  await press('title-' + uid);
  expect(store.controllerFor(b).getSnapshot().notice).toBe(STILL_MOVING);
  await act(async () => {
    await store.conflicts.record({
      id: `transfer:${transferId(a, uid, b)}|${uid}|moveClash`, owner: { kind: 'transfer', id: transferId(a, uid, b) },
      kind: 'moveClash', object: { type: 'task', key: uid, title: 'Groceries', where: 'Work' },
    });
  });
  expect(find('held-task-' + uid)).toBeDefined();
});
