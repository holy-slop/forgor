import { actOnCard, DueCardUnavailable } from '../card';
import { act, type ReactNode } from 'react';
import { createRoot } from 'test-renderer';
import { descendantsOf, reparent } from '../../../model';
import { DEMO_TASKS } from '../../../data/demo';
import { READ_ONLY_NOTICE } from '../../../data/store/listSession';
import type { WorkspaceSeed } from '../../../data/store/__tests__/fixtures';
import type { DueCard } from '../../../data/store/selectors';
import type { Workspace } from '../../../data/workspace';
import { demoWorkspace, workspaceHome } from '../../__tests__/helpers/workspaceSource';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import type { AccountSource } from '../../sources';
import { SearchResults, useResultDelete } from '../Results';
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

let view: ReturnType<typeof createRoot>;
let workspace: Workspace;
let account: AccountSource;
let ids: Record<string, string>;
/** Reminders, Groceries and an empty list (`ids.Empty`). */
let a: string;
let b: string;
const find = (id: string) => view.container.queryAll((i) => i.props.testID === id)[0];
const press = (id: string) =>
  act(async () => {
    await find(id).props.onPress();
  });
const field = () => view.container.queryAll((i) => i.type === 'Field')[0].props;

type Boards = NonNullable<WorkspaceSeed['boards']>;

/** A board "Launch" whose cards are due on these days, in one column. */
const dueBoard = (...due: string[]): Boards => [{
  title: 'Launch', columns: [{ title: 'To do', cards: due.map((d, i) => ({ title: 'Card ' + i, due: d })) }],
}];

/** Gives each card (by title) the labels (by title) of its board. */
function label(cards: Record<string, string[]>) {
  workspace.store.transact((tx) => {
    for (const [card, names] of Object.entries(cards)) {
      tx.put('cards', ids[card], { ...tx.get('cards', ids[card])!.data, labelIds: names.map((name) => ids[name]) });
    }
  });
}

async function setup(
  readOnly = false,
  { demo = false, boards = [] as Boards, card }: {
    demo?: boolean; boards?: Boards; card?: (item: DueCard, done: boolean) => void;
  } = {},
) {
  view = createRoot();
  ({ workspace, ids, account } = await demoWorkspace(new Date(), demo ? { boards } : {
    only: ['Reminders', 'Groceries'], readOnly: readOnly ? ['Reminders'] : [], extra: ['Empty'], boards,
  }));
  a = ids.Reminders;
  b = ids.Groceries;
  const services = workspaceHome(workspace);
  const render = (node: ReactNode) => act(async () => view.render(withWorkspace(workspace, node)));
  const details = jest.fn();
  const open = jest.fn();
  function Search() {
    const { alert, remove } = useResultDelete(account);
    return (
      <>
        <SearchResults remove={remove} services={services} query="Plan trip" details={details} />
        {alert}
      </>
    );
  }
  const search = () => render(<Search />);
  const screen = (route: string, active = true) => render(
    <SmartScreen
      services={services}
      route={'smart:' + route}
      active={active}
      close={jest.fn()}
      card={card ?? ((item, done) => actOnCard(workspace, item, done, open))}
    />,
  );
  const tagScreen = (tag: string) => render(
    <SmartScreen
      services={services}
      route={'tag:' + tag}
      active
      close={jest.fn()}
      card={jest.fn()}
      deck={{ session: (id) => workspace.boardSession(id), open }}
    />,
  );
  return { search, screen, details, tagScreen, open };
}
/** Leaves the screen: its edits end (a typed draft is saved). */
async function reload() {
  await act(async () => view.unmount());
}
afterEach(async () => {
  await act(async () => view.unmount());
  workspace.dispose();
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
  expect(ids.every((id) => account.task(a, id))).toBe(true);
  await swipe();
  const remove = jest.spyOn(account.listSource(a), 'deleteTasks');
  await press('subtree-confirm');
  expect(remove).toHaveBeenCalledWith(expect.arrayContaining(ids), 'clear'); // skips cloud reopens (#24)
  await reload();
  expect(ids.some((id) => account.task(a, id))).toBe(false);
});

test('confirmation cancels when a refresh swaps descendants without changing the count', async () => {
  const { search } = await setup();
  const { planTrip, packBags, groceries } = DEMO_TASKS;
  await search();
  await act(async () => view.container.queryAll((i) => i.props.label === 'Delete')[0].props.onPress());
  const tasks = () => account.listSource(a).getSnapshot().ui.tasks;
  const detached = reparent(tasks(), packBags, undefined, 0);
  account.dispatch(a, { type: 'setTasks', tasks: reparent(detached, groceries, planTrip, 1) });
  const children = descendantsOf(tasks(), planTrip);
  expect(children).toHaveLength(3);
  expect(children).toContain(groceries);
  expect(children).not.toContain(packBags);
  await press('subtree-confirm');
  expect(find('subtree-confirm')).toBeUndefined();
  expect(view.container.queryAll((i) => i.type === 'Notice')[0].props.title).toBe('Deletion Cancelled');
  await reload();
  expect(account.task(a, groceries)?.parentUid).toBe(planTrip);
  expect(account.task(a, packBags)).toBeDefined();
  expect(account.task(a, planTrip)).toBeDefined();
});

test('confirmation shows a notice if the root has left the owning list', async () => {
  const { search } = await setup();
  await search();
  await act(async () => view.container.queryAll((i) => i.props.label === 'Delete')[0].props.onPress());
  await account.moveTask(a, DEMO_TASKS.planTrip, b);
  expect(account.task(a, DEMO_TASKS.planTrip)).toBeUndefined();
  await press('subtree-confirm');
  expect(view.container.queryAll((i) => i.type === 'Notice')[0].props.title).toBe('Deletion Cancelled');
  await reload();
  expect(account.task(b, DEMO_TASKS.planTrip)).toBeDefined();
});

/** Takes the rights to edit Reminders away, as a sync that finds the calendar shared read-only does. */
const makeReadOnly = () => act(async () => workspace.store.transact((tx) =>
  tx.put('lists', a, { ...tx.get('lists', a)!.data, readOnly: true })));

test('a read-only edit in a smart view shows the notice and keeps the stored value', async () => {
  const { screen, details } = await setup();
  const uid = DEMO_TASKS.planTrip;
  await screen('All');
  await press('smart-edit-titles');
  await press('title-' + uid);
  expect(field().uid).toBe(uid);
  field().drafts.set(uid, 'typed');
  await makeReadOnly();
  // Info ends the edit first, saving what was typed: the list refuses it.
  await press('info-' + uid);
  const notice = () => view.container.queryAll((i) => i.type === 'Notice')[0].props;
  expect(notice().message).toBe(READ_ONLY_NOTICE);
  expect(details).not.toHaveBeenCalled();
  // The row shows the stored title again, out of editing, and nothing is left to save.
  expect(view.container.queryAll((i) => i.type === 'Field')).toHaveLength(0);
  expect(find('title-' + uid)).toBeDefined();
  expect(account.task(a, uid)?.title).toBe('Plan trip');
  expect(account.listSource(a).getSnapshot().refusedEdit).toBeUndefined();
  await act(async () => notice().onDismiss(notice().eventKey));
  await reload();
  expect(account.task(a, uid)?.title).toBe('Plan trip');
  // Leaving the screen tried nothing again.
  expect(account.listSource(a).getSnapshot().notice).toBeUndefined();
});

test('a delete confirmed after its list became read-only shows the notice and deletes nothing', async () => {
  const { search } = await setup();
  await search();
  await act(async () => view.container.queryAll((i) => i.props.label === 'Delete')[0].props.onPress());
  await makeReadOnly();
  await press('subtree-confirm');
  expect(find('search-notice').props.label).toBe(READ_ONLY_NOTICE);
  await reload();
  expect(account.task(a, DEMO_TASKS.planTrip)).toBeDefined();
  expect(account.task(a, DEMO_TASKS.packBags)).toBeDefined();
});

test('All shows No Reminders above writable lists when all reminders are hidden', async () => {
  const { screen } = await setup();
  for (const { listId, task } of account.tasks()) {
    account.dispatch(listId, {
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
  expect(details).toHaveBeenCalledWith({ listId: a, uid: DEMO_TASKS.planTrip });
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
  expect(account.task(a, uid)).toMatchObject({ title: 'new day', due: '2026-12-18' });
});

test('All adds directly to an empty non-default calendar', async () => {
  const { screen } = await setup();
  await screen('All');
  const plus = view.container.queryAll((i) => i.props.modifiers?.includes('Add reminder to Empty'))[0];
  await press(plus.props.testID);
  const { uid, drafts } = field();
  drafts.set(uid, 'target');
  await reload();
  expect(account.task(ids.Empty, uid)?.title).toBe('target');
});

test('Completed Clear deletes the completed reminders of writable lists, lifting their open subtasks first', async () => {
  const { screen } = await setup(true);
  const task = { tags: [], sortOrder: 1 };
  account.dispatch(b, { type: 'setTasks', tasks: {
    root: { ...task, uid: 'root', title: 'root', completed: false },
    parent: { ...task, uid: 'parent', title: 'parent', completed: true, completedAt: new Date().toISOString(), parentUid: 'root' },
    child: { ...task, uid: 'child', title: 'child', completed: false, parentUid: 'parent' },
  } });
  const remove = jest.spyOn(account.listSource(b), 'deleteTasks');
  await screen('Completed');
  await press('clear-0');
  await press('smart-confirm');
  // A Clear, not a user delete (the sync engine skips a task the cloud reopened, #24).
  expect(remove).toHaveBeenCalledWith(['parent'], 'clear');
  expect(account.task(b, 'parent')).toBeUndefined();
  expect(account.task(b, 'child')?.parentUid).toBe('root');
  // The read-only list keeps its completed reminder.
  expect(account.task(a, DEMO_TASKS.oldTask)).toBeDefined();
});

test('Scheduled bubble and Return keep Today above future dates through reload', async () => {
  const { screen } = await setup();
  const tasks = account.listSource(b).getSnapshot().ui.tasks;
  for (const task of Object.values(tasks)) {
    account.dispatch(b, {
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
  expect(account.task(a, first.uid)?.title).toBe('scheduled now');
  view = createRoot();
  await screen('Scheduled');
  expect(headers().slice(0, 2)).toEqual(['Add reminder to Today', 'Add reminder to Tomorrow']);
});

test.each(['Today', 'Scheduled'])('%s marks overdue Deck captions red', async route => {
  const { screen } = await setup(false, { boards: dueBoard('2001-01-01', '2099-01-01') });
  await screen(route);
  const caption = (due: string) => view.container.queryAll(i => i.props.children === 'Board · Launch · ' + due)[0];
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
  const { screen } = await setup(false, { boards: dueBoard(due) });
  await screen('Scheduled');
  const color = () => view.container.queryAll(i => i.props.children === 'Board · Launch · ' + due)[0].props.modifiers;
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
  const { screen } = await setup(false, { demo: true });
  const first = account.lists()[0].id;
  account.createList({ name: 'Probe', color: '#007AFF' });
  await screen('Today');
  await press('smart-add');
  const { uid, drafts } = field();
  drafts.set(uid, 'Check default');
  await reload();
  expect(account.task(first, uid)?.title).toBe('Check default');
});

test('All keeps the completed parent until its last child finishes lingering', async () => {
  jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'] });
  const { screen } = await setup();
  const task = { tags: [], completed: false, sortOrder: 1 };
  account.dispatch(ids.Empty, { type: 'setTasks', tasks: {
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

test.each(['Today', 'Scheduled'])('%s opens a due card in the card sheet and its circle marks it done', async route => {
  const today = new Date().toISOString().slice(0, 10);
  const { screen, open } = await setup(false, { boards: dueBoard(today) });
  const card = ids['Card 0'];
  await screen(route);
  await press('due-card-' + card);
  expect(open).toHaveBeenCalledWith(ids.Launch, card);
  await press('check-card-' + card);
  expect(workspace.boardSession(ids.Launch).card(card)?.done).toBeTruthy();
  expect(open).toHaveBeenCalledTimes(1);
  expect(view.container.queryAll(i => i.type === 'Notice')[0]?.props.message).toBeFalsy();
});

test('a due card that is gone when tapped says so', async () => {
  const card = jest.fn(() => { throw new DueCardUnavailable(); });
  const { screen } = await setup(false, { boards: dueBoard('2001-01-01'), card });
  await screen('Today');
  await press('due-card-' + ids['Card 0']);
  expect(card).toHaveBeenCalledWith(expect.objectContaining({ cardId: ids['Card 0'] }), false);
  expect(view.container.queryAll(i => i.type === 'Notice')[0].props.message).toContain('deleted or moved');
});

test('a due card leaves Today when its board is deleted', async () => {
  const { screen } = await setup(false, { boards: dueBoard('2001-01-01') });
  await screen('Today');
  expect(find('due-card-' + ids['Card 0'])).toBeDefined();
  await act(async () => workspace.deleteBoard(ids.Launch));
  expect(find('due-card-' + ids['Card 0'])).toBeUndefined();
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
  expect(account.task(b, uid)?.due).toBe('2026-12-24');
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
  for (const listId of [a, b]) {
    const tasks = { ...account.listSource(listId).getSnapshot().ui.tasks };
    for (const task of Object.values(tasks)) {
      tasks[task.uid] = { ...task, due: task.uid === uid ? day : '2026-12-16' };
    }
    account.dispatch(listId, { type: 'setTasks', tasks });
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
  expect(account.task(b, uid)?.due).toBe('2026-12-15');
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
  expect(account.task(b, uid)?.due).toBe('2026-12-24');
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

/** A Launch Plan board with a "Later" label on its T-shirts and roadmap cards. */
const launchBoard = (doneColumn = false): Boards => [{
  title: 'Launch Plan', labels: [{ title: 'Later', color: '#F1DB50' }],
  columns: [
    { title: 'To do', cards: [{ title: 'Order team T-shirts' }, { title: 'Book a photographer' }, { title: 'Plan the Q1 roadmap' }] },
    { title: 'In progress' },
    { title: doneColumn ? 'Done' : 'Shipped' },
  ],
}];

test.each([false, true])('the tag view is a list view: its card circle follows rowLeading (done column: %s)', async doneColumn => {
  const { tagScreen } = await setup(false, { boards: launchBoard(doneColumn) });
  label({ 'Order team T-shirts': ['Later'] });
  if (doneColumn) workspace.store.transact((tx) => {
    tx.put('columns', ids.Done, { ...tx.get('columns', ids.Done)!.data, isDoneColumn: true });
  });
  const session = workspace.boardSession(ids['Launch Plan']);
  const tshirts = ids['Order team T-shirts'];
  await tagScreen('later');
  // The T-shirts card (To do) carries "Later": the circle shows on every board.
  expect(find('check-card-' + tshirts)).toBeDefined();
  await press('check-card-' + tshirts);
  // Done column: the card moves there. Otherwise only the done flag.
  expect(session.card(tshirts)).toMatchObject(doneColumn
    ? { columnId: ids.Done } : { columnId: ids['To do'], done: expect.any(String) });
  expect(find('check-card-' + tshirts)).toBeDefined();
  await press('check-card-' + tshirts);
  // Unchecking: back to the column before the done column, or the flag cleared in place.
  expect(session.card(tshirts)).toMatchObject({ columnId: doneColumn ? ids['In progress'] : ids['To do'], done: null });
});

test('the tag view checks a card by its done column, on a board other than the first (R11)', async () => {
  // A second board whose last column is a done column; its label differs from the first's only in case.
  const { tagScreen } = await setup(false, { boards: [...launchBoard(), {
    title: 'Second', labels: [{ title: 'LATER', color: '#F1DB50' }],
    columns: [
      { title: 'Backlog', cards: [{ title: 'flagged early', done: '2026-12-01T08:00:00.000Z' }] },
      { title: 'Shipped work', cards: [{ title: 'parked' }] },
    ],
  }] });
  workspace.store.transact((tx) => {
    tx.put('columns', ids['Shipped work'], { ...tx.get('columns', ids['Shipped work'])!.data, isDoneColumn: true });
  });
  // Flag and column disagree on both cards.
  label({ 'Order team T-shirts': ['Later'], 'flagged early': ['LATER'], parked: ['LATER'] });
  const session = workspace.boardSession(ids.Second);
  const [early, parked] = [ids['flagged early'], ids.parked];
  await tagScreen('later');
  const checked = (id: string) =>
    find('check-card-' + id).queryAll((i) => i.type === 'Image')[0].props.systemName === 'largecircle.fill.circle';
  // Both boards list their "Later" cards; the first board has no done column.
  expect(view.container.queryAll((i) => i.props.children === 'Second')).toHaveLength(1);
  expect(checked(ids['Order team T-shirts'])).toBe(false);
  // In the done column without the flag: checked. Done outside it: empty.
  expect(checked(parked)).toBe(true);
  expect(checked(early)).toBe(false);
  // Unchecking moves the card out of the done column (the flag cleared).
  await press('check-card-' + parked);
  expect(session.card(parked)).toMatchObject({ columnId: ids.Backlog, done: null });
  expect(checked(parked)).toBe(false);
  // Checking moves the done card into the done column.
  await press('check-card-' + early);
  expect(session.card(early)).toMatchObject({ columnId: ids['Shipped work'], done: expect.any(String) });
  expect(checked(early)).toBe(true);
});

test('the tag view lists cards carrying a label of that name and opens them in the card sheet', async () => {
  const { tagScreen, open } = await setup(false, { boards: launchBoard() });
  label({ 'Order team T-shirts': ['Later'], 'Plan the Q1 roadmap': ['Later'] });
  await tagScreen('later');
  const cards = view.container.queryAll((i) => typeof i.props.testID === 'string' && i.props.testID.startsWith('tag-card-'));
  expect(cards.map((i) => i.props.testID)).toEqual(
    ['tag-card-' + ids['Order team T-shirts'], 'tag-card-' + ids['Plan the Q1 roadmap']]);
  expect(view.container.queryAll((i) => i.props.children === 'Launch Plan')).toHaveLength(1);
  await press('tag-card-' + ids['Plan the Q1 roadmap']);
  expect(open).toHaveBeenCalledWith(ids['Launch Plan'], ids['Plan the Q1 roadmap']);
  // A tag no card carries lists none.
  await tagScreen('nothing-here');
  expect(view.container.queryAll((i) => typeof i.props.testID === 'string' && i.props.testID.startsWith('tag-card-')))
    .toHaveLength(0);
});

describe('part 6 residuals', () => {
  const marks = () => view.container.queryAll((i) => typeof i.type === 'string' && /^held-(task|card)-/.test(i.props.testID ?? ''))
    .map((i) => i.props.testID as string);
  const hold = (owner: { kind: 'list' | 'board'; id: string }, type: 'task' | 'card', key: string) =>
    act(async () => workspace.conflicts.record({
      id: `${owner.id}:${key}`, owner, kind: 'fields', object: { type, key, title: key, where: 'There' }, fields: [],
    }));

  test('held rows show the warning mark in smart results and tagged cards', async () => {
    const due: Boards = [{ title: 'Launch', columns: [{ title: 'Doing', cards: [{ title: 'Card 0', due: '2001-01-01' }] }] }];
    const { screen, tagScreen } = await setup(false, { boards: [...launchBoard(), ...due] });
    label({ 'Order team T-shirts': ['Later'], 'Plan the Q1 roadmap': ['Later'] });
    await screen('All');
    expect(marks()).toEqual([]);
    await hold({ kind: 'list', id: a }, 'task', DEMO_TASKS.planTrip);
    expect(marks()).toEqual(['held-task-' + DEMO_TASKS.planTrip]);

    // A due card in Today.
    await screen('Today');
    expect(marks()).toEqual([]);
    await hold({ kind: 'board', id: ids.Launch }, 'card', ids['Card 0']);
    expect(marks()).toEqual(['held-card-' + ids['Card 0']]);

    // A tagged card in a tag view.
    await tagScreen('later');
    expect(marks()).toEqual([]);
    await hold({ kind: 'board', id: ids['Launch Plan'] }, 'card', ids['Plan the Q1 roadmap']);
    expect(marks()).toEqual(['held-card-' + ids['Plan the Q1 roadmap']]);
  });

  test('a refused edit clears only its own row\'s typed title', async () => {
    const { screen } = await setup();
    const uid = DEMO_TASKS.planTrip;
    await screen('All');
    await press('smart-edit-titles');
    await press('title-' + uid);
    const drafts: Map<string, string> = field().drafts;
    drafts.set(uid, 'typed');
    await makeReadOnly();
    // Another row's edit in the same list is refused (as a commit left behind would be).
    const other = DEMO_TASKS.packBags;
    await act(async () => void account.listSource(a).dispatch({ type: 'rename', uid: other, title: 'other' }));
    expect(account.listSource(a).getSnapshot().refusedEdit).toBeUndefined();
    expect(drafts.get(uid)).toBe('typed');
    expect(field().uid).toBe(uid);
  });

  test('a refusedEdit left by the list screen is dropped when a smart view shows the list', async () => {
    const { screen } = await setup();
    await makeReadOnly();
    // The list screen keeps a refused edit for its own way out; it unmounts before a smart view shows.
    account.listSource(a).dispatch({ type: 'rename', uid: DEMO_TASKS.planTrip, title: 'typed in the list' });
    expect(account.listSource(a).getSnapshot().refusedEdit).toBeDefined();
    await screen('All');
    expect(account.listSource(a).getSnapshot().refusedEdit).toBeUndefined();
    expect(account.task(a, DEMO_TASKS.planTrip)?.title).toBe('Plan trip');
  });
});
