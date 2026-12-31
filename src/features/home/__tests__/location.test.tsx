import { act } from 'react';
import { createRoot } from 'test-renderer';
import { createDemoAdapter } from '../../../data/backends/demo';
import { MemoryDeckServer } from '../../../data/deck/memoryServer';
import { MemoryListCollections } from '../../../data/demo/collections';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import type { Workspace } from '../../../data/workspace';
import { BoardSettings } from '../../deck/BoardSettings';
import { LocationRow } from '../../../ui/details/LocationRow';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { HomeEditor } from '../Editor';

/** List Settings and Board Settings: the Location row, shown while a backend that has the part is connected. */

jest.mock('../../../../modules/native-drag');
jest.mock('react-native', () => ({
  useWindowDimensions: () => ({ fontScale: 1 }), PlatformColor: (name: string) => 'platform:' + name,
}));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => key === 'shapes'
    ? { rectangle: () => 'rectangle', circle: () => 'circle', roundedRectangle: () => 'roundedRectangle' }
    : (value: unknown) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => {
  const { createElement, Fragment } = jest.requireActual('react');
  const wrapper = ({ children }: any) => children;
  return new Proxy({
    useNativeState: (value: string) => ({ value }),
    // Menu's label is a prop: render it so its testID can be found.
    Menu: ({ label, children }: any) => createElement(Fragment, null, label, children),
    // The trigger always shows; the alert's title, message and buttons only while presented.
    Alert: Object.assign(({ isPresented, title, children }: any) => createElement('Alert', { title, isPresented }, children), {
      Trigger: wrapper,
      Message: ({ children }: any) => createElement('Message', null, children),
      Actions: ({ children }: any) => createElement('Actions', null, children),
    }),
    List: Object.assign(wrapper, { ForEach: () => null }),
    ConfirmationDialog: Object.assign(wrapper, { Trigger: wrapper, Actions: 'Actions', Message: 'Message' }),
    Toolbar: Object.assign(wrapper, { Content: 'Content' }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});

/** The demo backend with the lists part, the boards part or both. */
function demo(parts: { lists?: boolean; boards?: boolean }) {
  const todos = new MemoryTodoStore('memory://demo/work/');
  const lists = new MemoryListCollections([], (url) => todos.addList(url), (url) => todos.removeList(url));
  const deck = parts.boards ? new MemoryDeckServer() : undefined;
  return parts.lists ? createDemoAdapter({ lists, todos, deck }) : createDemoAdapter({ deck: deck! });
}

let workspace: Workspace;
let ids: Record<string, string>;
beforeEach(async () => {
  ({ workspace, ids } = await makeWorkspace({ lists: [{ name: 'Errands' }], boards: [{ title: 'Trips' }] }));
});
afterEach(async () => {
  await workspace.disconnect();
  workspace.dispose();
});

async function render(kind: 'list' | 'board') {
  const root = createRoot();
  const list = workspace.store.getState().tables.lists.get(ids.Errands)!.data;
  const node = kind === 'list'
    ? <HomeEditor editor={{ kind: 'List', item: list }} lists={[list]} blocked={false} error="" close={jest.fn()} save={jest.fn()} />
    : <BoardSettings session={workspace.boardSession(ids.Trips)} onClose={jest.fn()} />;
  await act(async () => root.render(withWorkspace(workspace, node)));
  const find = (id: string) => root.container.queryAll((i) => i.props.testID === id)[0]?.props;
  const alert = () => root.container.queryAll((i) => i.type === 'Alert' && i.props.title === 'Move to This iPhone?')[0];
  const texts = (node: any) => node.queryAll((i: any) => typeof i.props.children === 'string').map((i: any) => i.props.children);
  return { root, find, alert, texts };
}

const syncOf = (table: 'lists' | 'boards', id: string) => workspace.store.getState().tables[table].get(id)!.sync;

test('the Location row shows only while a backend is connected', async () => {
  const list = await render('list');
  const board = await render('board');
  expect(list.find('location-row')).toBeUndefined();
  expect(board.find('location-row')).toBeUndefined();

  // A lists-only backend: List Settings shows the row, Board Settings doesn't.
  await act(async () => workspace.connect(demo({ lists: true })));
  expect(list.find('location-row')).toBeDefined();
  expect(list.texts(list.root.container)).toContain('Location');
  expect(list.find('location-option-device').label).toBe('On This iPhone');
  expect(list.find('location-option-demo').label).toBe('Demo Server');
  // A device list shows On This iPhone, ticked.
  expect(list.find('location-option-device').systemImage).toBe('checkmark');
  expect(list.find('location-option-demo').systemImage).toBeUndefined();
  expect(board.find('location-row')).toBeUndefined();

  await act(async () => workspace.disconnect());
  expect(list.find('location-row')).toBeUndefined();

  // A boards-only backend: the other way round.
  await act(async () => workspace.connect(demo({ boards: true })));
  expect(list.find('location-row')).toBeUndefined();
  expect(board.find('location-row')).toBeDefined();
  expect(board.find('location-option-demo').label).toBe('Demo Server');
  for (const view of [list, board]) await act(async () => view.root.unmount());
});

test.each(['list', 'board'] as const)('choosing On This iPhone asks first (%s)', async (kind) => {
  const table = kind === 'list' ? 'lists' : 'boards';
  const id = kind === 'list' ? ids.Errands : ids.Trips;
  const name = kind === 'list' ? 'Errands' : 'Trips';
  await act(async () => workspace.connect(demo({ lists: true, boards: true })));
  const { root, find, alert, texts } = await render(kind);
  expect(alert().props.isPresented).toBe(false);

  // To the backend: at once, no question.
  await act(async () => find('location-option-demo').onPress());
  expect(syncOf(table, id)).toEqual({ backend: 'demo' });
  expect(alert().props.isPresented).toBe(false);
  expect(find('location-option-demo').systemImage).toBe('checkmark');

  // Back to the device: the alert first; Cancel keeps it on the backend.
  await act(async () => find('location-option-device').onPress());
  expect(alert().props.isPresented).toBe(true);
  expect(texts(alert().queryAll((i: any) => i.type === 'Message')[0])).toEqual([`"${name}" will be deleted from Demo Server, and your other devices will lose it.`]);
  expect(find('location-confirm').label).toBe('Move to This iPhone');
  expect(find('location-confirm').role).toBe('destructive');
  expect(find('location-cancel').role).toBe('cancel');
  await act(async () => find('location-cancel').onPress());
  expect(alert().props.isPresented).toBe(false);
  expect(syncOf(table, id)?.relocating).toBeUndefined();

  // Confirmed, it is recorded at once and the row shows On This iPhone.
  await act(async () => find('location-option-device').onPress());
  await act(async () => find('location-confirm').onPress());
  expect(alert().props.isPresented).toBe(false);
  expect(syncOf(table, id)?.relocating).toEqual({ from: 'demo', to: null });
  expect(find('location-option-device').systemImage).toBe('checkmark');
  // Choosing the device again asks nothing.
  await act(async () => find('location-option-device').onPress());
  expect(alert().props.isPresented).toBe(false);
  await act(async () => root.unmount());
});

test('a list on a backend without list icons still offers the icon row (the device keeps the icon)', async () => {
  const adapter = demo({ lists: true });
  const lists = adapter.lists!;
  await act(async () => workspace.connect({ ...adapter, lists: { ...lists, supports: { ...lists.supports, listIcons: false } } }));
  workspace.setLocation('list', ids.Errands, 'demo');
  const { root, find } = await render('list');
  expect(syncOf('lists', ids.Errands)).toEqual({ backend: 'demo' });
  expect(find('icon-list.bullet')).toBeDefined();
  expect(find('icon-cart.fill')).toBeDefined();
  await act(async () => root.unmount());
});

test('a board: the question names what else goes; the engine is told so', async () => {
  const root = createRoot();
  const onChange = jest.fn();
  const losses = ['archived:1', 'archived:2', 'person:4:0:alex', 'share:0:alex', 'share:1:design'];
  await act(async () => root.render(<LocationRow value="demo" options={[{ id: null, label: 'On This iPhone' }, { id: 'demo', label: 'Demo Server' }]}
    onChange={onChange} testID="location-row" name="Plans" check={async () => ({ losses })} />));
  const find = (id: string) => root.container.queryAll((i) => i.props.testID === id)[0]?.props;
  await act(async () => find('location-option-device').onPress());
  const message = root.container.queryAll((i) => i.type === 'Message')[0].queryAll((i) => typeof i.props.children === 'string');
  expect(message[0].props.children).toBe('"Plans" will be deleted from Demo Server, and your other devices will lose it. 2 archived cards with any comments and assigned people, and the assigned people will be deleted. It’s shared with 1 person and 1 group, who will lose it too.');
  await act(async () => find('location-confirm').onPress());
  expect(onChange).toHaveBeenCalledWith(null, losses);
  await act(async () => root.unmount());
});

test('LocationRow shows the matching option\'s label, or the device, when the value isn\'t offered', async () => {
  const options = [{ id: 'nextcloud', label: 'Nextcloud' }, { id: null, label: 'On This iPhone' }];
  const root = createRoot();
  const row = (value: string | null) => <LocationRow value={value} options={options} onChange={jest.fn()} testID="location-row" name="Errands" />;
  const shown = () => {
    const node = root.container.queryAll((i) => i.props.testID === 'location-row' && i.type === 'HStack')[0];
    return node.queryAll((i: any) => i.type === 'Text' && typeof i.props.children === 'string').map((i: any) => i.props.children);
  };
  await act(async () => root.render(row('nextcloud')));
  expect(shown()).toContain('Nextcloud');
  await act(async () => root.render(row(null)));
  expect(shown()).toContain('On This iPhone');
  // A backend that isn't connected now: the device, not the first option.
  await act(async () => root.render(row('demo')));
  expect(shown()).toContain('On This iPhone');
  expect(shown()).not.toContain('Nextcloud');
  await act(async () => root.unmount());
});

test('a list that can’t move says why instead of asking', async () => {
  const root = createRoot();
  const onChange = jest.fn();
  let answer: (check: { refused?: string }) => void = () => {};
  const options = [{ id: null, label: 'On This iPhone' }, { id: 'demo', label: 'Demo Server' }];
  await act(async () => root.render(<LocationRow value="demo" options={options} onChange={onChange} testID="location-row" name="Work"
    check={() => new Promise((resolve) => { answer = resolve; })} />));
  const find = (id: string) => root.container.queryAll((i) => i.props.testID === id)[0]?.props;
  const alert = () => root.container.queryAll((i) => i.type === 'Alert')[0];
  const texts = (node: any) => node.queryAll((i: any) => typeof i.props.children === 'string').map((i: any) => i.props.children);
  await act(async () => find('location-option-device').onPress());
  expect(texts(root.container)).toContain('Checking…');
  expect(alert().props.isPresented).toBe(false);
  await act(async () => answer({ refused: 'It holds events.' }));
  expect(alert().props).toMatchObject({ isPresented: true, title: '“Work” Can’t Be Moved' });
  expect(texts(alert().queryAll((i: any) => i.type === 'Message')[0])).toEqual(['It holds events.']);
  expect(find('location-confirm')).toBeUndefined();
  expect(find('location-cancel').label).toBe('OK');
  await act(async () => find('location-cancel').onPress());
  expect(alert().props.isPresented).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
