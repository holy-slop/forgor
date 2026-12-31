import { act } from 'react';
import { createRoot } from 'test-renderer';
import { accessibilityAddTraits, accessibilityHint, accessibilityLabel, contentShape, disabled, frame, interactiveDismissDisabled, lineLimit, listRowInsets, minimumScaleFactor, shapes } from '@expo/ui/swift-ui/modifiers';
import { makeWorkspace, type WorkspaceSeed } from '../../../data/store/__tests__/fixtures';
import type { Workspace } from '../../../data/workspace';
import { boardsSourceOf } from '../../sources';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { HomeScreen } from '../HomeScreen';

let mockFontScale = 1;
afterEach(() => { mockFontScale = 1; });
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ default: () => ({ fontScale: mockFontScale }) }));
jest.mock('@expo/ui/swift-ui', () => {
  const wrapper = ({ children }: any) => children;
  return new Proxy({
    useNativeState: String,
    BottomSheet: ({ anchor, children }: any) => <>{anchor}{children}</>,
    // SwiftUI's ToolbarView puts each item on every non-slot child, so record how many there are.
    Toolbar: Object.assign(({ children }: any) => {
      const Host = 'ToolbarHost' as any;
      const views = jest.requireActual('react').Children.toArray(children).filter((c: any) => c.type !== 'Content');
      return <Host views={views.length}>{children}</Host>;
    }, { Content: 'Content' }),
    Alert: Object.assign(wrapper, { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' }),
    ConfirmationDialog: Object.assign(wrapper, { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' }),
    SwipeActions: Object.assign(wrapper, { Actions: 'Actions' }),
    List: Object.assign(wrapper, { ForEach: ({ data, children, onMove }: any) => {
      if (onMove) mockOnMove = onMove;
      return children({ item: data[0], index: 0 });
    } }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
/** The My Lists rows' drag handler (Edit mode), as the List.ForEach mock last received it. */
let mockOnMove: ((from: number[], to: number) => void) | undefined;
const mockRows = [{ kind: 'list', key: 'a', count: 2, list: { id: 'a', name: 'Work' } }];
const mockSave = jest.fn<Promise<string | undefined>, unknown[]>(async () => undefined);
const mockRemove = jest.fn<Promise<string | undefined>, unknown[]>(async () => undefined);
const mockMove = jest.fn<string | undefined, unknown[]>(() => undefined);
jest.mock('../useHome', () => ({
  useHome: () => ({
    rows: mockRows, save: mockSave, remove: mockRemove, move: mockMove,
    home: { rows: mockRows,
      counts: {}, smart: [{ id: 's', name: 'LongCustomSmartListName', count: 3 }], tags: [] },
    lists: [{ id: 'a', name: 'Work' }], tasks: [],
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}) }));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));

/** Home over a workspace with these boards; `services` adds to the boards source. */
async function home(boards: WorkspaceSeed['boards'] = [], services: object = {}) {
  const { workspace, ids } = await makeWorkspace({ boards });
  const props = { services: { boards: boardsSourceOf(workspace), ...services } as any, navigate: jest.fn(), active: true };
  const element = (navigate = props.navigate) => withWorkspace(workspace, <HomeScreen {...props} navigate={navigate} />);
  return { workspace: workspace as Workspace, ids, element };
}

const PLANS = [{ title: 'Board', labels: [{ title: 'Plans', color: '#00FF00' }], columns: [{ title: 'To do' }] }];

test('one full-width Home button navigates or edits according to mode', async () => {
  const root = createRoot();
  const navigate = jest.fn();
  const get = (id: string) => root.container.queryAll(i => i.props.testID === id)[0].props;
  const { ids, element } = await home(PLANS);
  await act(async () => root.render(element(navigate)));
  for (const kind of ['list', 'board', 'group']) {
    await act(async () => get('new-' + kind).onPress());
    expect(get('settings-name').autoFocus).toBe(true);
    await act(async () => get('settings-cancel').onPress());
  }
  expect(['list-0', 'deck-' + ids.Board, 'tile-today'].map((id) => get(id).children.props.modifiers.at(-1))).toMatchInlineSnapshot(`
[
  {
    "$type": "contentShape",
    "kind": undefined,
    "shape": "rectangle",
  },
  {
    "$type": "contentShape",
    "kind": undefined,
    "shape": "rectangle",
  },
  {
    "$type": "contentShape",
    "kind": undefined,
    "shape": "rectangle",
  },
]
`);
  await act(async () => get('new-group').onPress());
  expect(get('include-0').children.props.modifiers).toEqual([contentShape(shapes.rectangle())]);
  await act(async () => get('settings-cancel').onPress());
  const row = () => get('list-0');
  expect(row().modifiers).toContainEqual(contentShape(shapes.rectangle()));
  await act(async () => row().onPress());
  expect(navigate).toHaveBeenCalledWith('tasks:a');
  await act(async () => get('tag-0').onPress());
  expect(navigate).toHaveBeenCalledWith('tag:Plans');
  // The Badge element is the row's first child; list rows leave glyphSize to Badge's default (25).
  const glyph = (id: string) => get(id).children.props.children[0].props.glyphSize;
  expect(glyph('tag-0')).toBe(18);
  expect(glyph('list-0')).not.toBe(glyph('tag-0'));
  await act(async () => get('home-edit-start').onPress());
  expect(row().modifiers).toContainEqual(accessibilityLabel('Work'));
  expect(row().modifiers).toContainEqual(accessibilityHint('Edit Work'));
  await act(async () => row().onPress());
  expect(get('settings-name').autoFocus).toBe(false);
  expect(get('settings-name').text).toBe('Work');
  expect(get('settings-delete').children.props.modifiers).toMatchInlineSnapshot(`
[
  {
    "$type": "frame",
    "alignment": "leading",
    "maxWidth": Infinity,
  },
  {
    "$type": "contentShape",
    "kind": undefined,
    "shape": "rectangle",
  },
]
`);
  expect(get('settings-tag-0')).toBeDefined();
  await act(async () => get('tag-0').onPress());
  expect(navigate).toHaveBeenCalledTimes(2);
  expect(get('tag-name').text).toBe('Plans'); // in edit mode the row opens Tag Settings
  await act(async () => root.unmount());
});

test('new Smart List focuses the name, labels days and toggles full-width tag and list rows', async () => {
  const root = createRoot();
  const get = (id: string) => root.container.queryAll(i => i.props.testID === id)[0].props;
  const services = { account: {
    lists: () => [{ id: 'a', name: 'Work' }], tasks: () => [{ task: { tags: ['produce'] } }],
  } };
  const { element } = await home([], services);
  await act(async () => root.render(element()));
  await act(async () => get('new-smart').onPress());
  expect(get('settings-name').autoFocus).toBe(true);
  await act(async () => get('Date-next').onPress());
  expect(get('filter-days').modifiers).toContainEqual(accessibilityLabel('Number of days including today'));
  for (const [kind, label] of [['tags', '#produce'], ['listIds', 'Work']]) {
    const row = () => get('filter-' + kind + '-0');
    const symbol = () => row().children.props.children.at(-1).props.systemName;
    expect(row().children.props.modifiers.at(-1)).toEqual(contentShape(shapes.rectangle()));
    expect(row().modifiers).toContainEqual(accessibilityLabel('Include ' + label));
    expect(symbol()).toBe('circle');
    await act(async () => row().onPress());
    expect(row().modifiers).toContainEqual(accessibilityAddTraits(['isSelected']));
    expect(row().modifiers).toContainEqual(accessibilityLabel('Exclude ' + label));
    expect(symbol()).toBe('checkmark.circle.fill');
    await act(async () => row().onPress());
    expect(symbol()).toBe('circle');
  }
  await act(async () => root.unmount());
});

test.each([1, 1.353, 1.786, 2.643])('Home edit layout at font scale %s', async scale => {
  mockFontScale = scale;
  const root = createRoot();
  const navigate = jest.fn();
  const get = (id: string) => root.container.queryAll(i => i.props.testID === id)[0].props;
  const { element } = await home();
  await act(async () => root.render(element(navigate)));
  const checkLayout = (constrained: boolean) => {
    for (const id of ['list-0', 'custom-0']) {
      const stack = get(id).children.props;
      const [, title, spacer] = stack.children;
      expect(stack.spacing).toBe(constrained ? 8 : 12);
      expect(title.props.modifiers ?? []).toEqual(constrained ? [
        lineLimit(1), minimumScaleFactor(0.5), frame({ maxWidth: Infinity, alignment: 'leading' }),
      ] : []);
      expect(spacer?.type).toBe(constrained ? undefined : 'Spacer');
    }
  };
  checkLayout(false);
  await act(async () => get('home-edit-start').onPress());
  checkLayout(scale >= 1.786);
  const info = get('settings-list-0').children.props;
  expect(info.systemName).toBe('gearshape');
  if (scale <= 1.353) expect(info.size).toBe(18);
  const custom = get('custom-0');
  expect(custom.children.props.children.at(-1).props.systemName).toBe('chevron.right');
  expect(custom.modifiers).not.toContainEqual(accessibilityHint('Edit LongCustomSmartListName'));
  await act(async () => custom.onPress());
  expect(navigate).toHaveBeenCalledWith('custom:s');
  await act(async () => root.unmount());
});

function renderHome() {
  const root = createRoot();
  const all = (id: string) => root.container.queryAll(i => i.props.testID === id);
  const get = (id: string) => all(id)[0].props;
  const render = async () => {
    const { element } = await home();
    await act(async () => root.render(element()));
  };
  return { root, all, get, render };
}

test('Home toolbar has one menu with every create action and Edit', async () => {
  const { root, all, render } = renderHome();
  await render();
  // Root cause of the doubled "Edit Edit" / "+ +": ToolbarView applies each item to every view
  // beside Toolbar.Content, so Home must give it exactly one.
  expect(root.container.queryAll(i => i.type === 'ToolbarHost').map(i => i.props.views)).toEqual([1]);
  expect(all('home-menu')).toHaveLength(1);
  const menu = all('home-menu')[0];
  expect(menu.props.systemImage).toBe('ellipsis');
  for (const id of ['new-list', 'new-group', 'new-board', 'new-smart', 'home-edit-start']) {
    expect(menu.queryAll(i => i.props.testID === id)).toHaveLength(1);
  }
  expect(all('home-add')).toHaveLength(0);
  expect(all('home-edit')).toHaveLength(0);
  await act(async () => root.unmount());
});

test('edit mode rows show a gear and no count', async () => {
  const { root, all, get, render } = renderHome();
  await render();
  const countText = () => all('list-0')[0].queryAll(i => i.type === 'Text' && i.children.includes('2'));
  expect(countText()).toHaveLength(1);
  expect(all('settings-list-0')).toHaveLength(0);
  await act(async () => get('home-edit-start').onPress());
  expect(countText()).toHaveLength(0);
  expect(all('settings-list-0')).toHaveLength(1);
  expect(get('settings-list-0').children.props.systemName).toBe('gearshape');
  await act(async () => get('settings-list-0').onPress());
  expect(get('settings-name').text).toBe('Work');
  await act(async () => root.unmount());
});

test('Edit and Done keep the row wrapper, so rows are not remounted', async () => {
  const { root, all, get, render } = renderHome();
  await render();
  const wrapper = () => all('list-0')[0].parent!;
  expect(wrapper().type).toBe('HStack');
  const before = wrapper().props.modifiers;
  await act(async () => get('home-edit-start').onPress());
  expect(wrapper().type).toBe('HStack');
  expect(wrapper().props.modifiers).toEqual(before);
  expect(wrapper().children.map(c => typeof c === 'string' ? c : c.props.testID)).toEqual(['list-0', 'settings-list-0']);
  await act(async () => root.unmount());
});

test('Home gear opens list settings', async () => {
  const { root, all, get, render } = renderHome();
  await render();
  await act(async () => get('home-edit-start').onPress());
  // The gear is its own control beside the row's button: not inside it, so its label and id stay its own.
  expect(all('list-0')[0].queryAll(i => i.props.testID === 'settings-list-0')).toHaveLength(0);
  expect(get('settings-list-0').modifiers).toContainEqual(accessibilityLabel('Work Settings'));
  await act(async () => get('settings-list-0').onPress());
  // Reminders' list info: Cancel, a bold title and Done over the name, colours and icons.
  expect(root.container.queryAll(i => i.props.children === 'List Settings')).toHaveLength(1);
  expect(get('settings-name').text).toBe('Work');
  expect(get('settings-cancel').label).toBe('Cancel');
  expect(get('settings-save').label).toBe('Done');
  expect(all('settings-color')).toHaveLength(1);
  expect(all('icon-list.bullet')).toHaveLength(1);
  expect(get('settings-delete').role).toBe('destructive');
  await act(async () => get('settings-cancel').onPress());
  expect(all('settings-name')).toHaveLength(0);
  // The row keeps its own action: in edit mode it opens the same settings.
  await act(async () => get('list-0').onPress());
  expect(get('settings-name').text).toBe('Work');
  await act(async () => root.unmount());
});

test('Delete List says Checking… while the server is asked, and nothing closes the sheet meanwhile', async () => {
  const { root, all, get, render } = renderHome();
  let answer: (failure?: string) => void = () => undefined;
  mockRemove.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  await render();
  await act(async () => get('home-edit-start').onPress());
  await act(async () => get('settings-list-0').onPress());
  const sheet = () => root.container.queryAll(i => i.props.modifiers?.some?.((m: any) => m.$type === 'interactiveDismissDisabled'))[0].props.modifiers;
  const label = () => all('settings-delete')[0].queryAll(i => typeof i.props.children === 'string')[0].props.children;
  expect(sheet()).toContainEqual(interactiveDismissDisabled(false));
  // The question's button, not the hidden one of a swiped row.
  const confirm = all('confirm-delete').at(-1)!;
  await act(async () => confirm.props.onPress());
  expect(label()).toBe('Checking…');
  expect(get('settings-delete').modifiers).toContainEqual(accessibilityLabel('Checking…'));
  expect(get('settings-cancel').modifiers).toContainEqual(disabled(true));
  expect(get('settings-save').modifiers).toContainEqual(disabled(true));
  expect(sheet()).toContainEqual(interactiveDismissDisabled(true));
  await act(async () => get('settings-cancel').onPress());
  expect(all('settings-name')).toHaveLength(1);
  await act(async () => answer('It holds events.'));
  expect(label()).toBe('Delete List');
  expect(get('settings-cancel').modifiers).toContainEqual(disabled(false));
  expect(root.container.queryAll(i => i.props.children === 'It holds events.')).toHaveLength(1);
  await act(async () => root.unmount());
});

test('Done on untouched settings closes without saving; a change saves with what the sheet opened with', async () => {
  const { root, all, get, render } = renderHome();
  mockSave.mockClear();
  await render();
  await act(async () => get('home-edit-start').onPress());
  await act(async () => get('settings-list-0').onPress());
  // The list has no colour: the sheet shows the default, which is not a change.
  await act(async () => get('settings-save').onPress());
  expect(mockSave).not.toHaveBeenCalled();
  expect(all('settings-name')).toHaveLength(0);
  await act(async () => get('settings-list-0').onPress());
  await act(async () => get('settings-name').onTextChange('Job'));
  await act(async () => get('settings-save').onPress());
  const shown = { name: 'Work', color: '#007AFF', icon: 'list.bullet' };
  expect(mockSave).toHaveBeenCalledWith({ kind: 'List', item: mockRows[0].list },
    { ...shown, name: 'Job', listIds: [], initial: shown });
  await act(async () => root.unmount());
});

test('Home board gear opens the full Board Settings', async () => {
  const root = createRoot();
  const all = (id: string) => root.container.queryAll(i => i.props.testID === id);
  const get = (id: string) => all(id)[0].props;
  const { ids, element } = await home(PLANS);
  await act(async () => root.render(element()));
  await act(async () => get('home-edit-start').onPress());
  await act(async () => get('settings-deck-' + ids.Board).onPress());
  expect(root.container.queryAll(i => i.props.children === 'Board Settings')).toHaveLength(1);
  expect(get('settings-name').text).toBe('Board');
  expect(all('column-rename-' + ids['To do'])).toHaveLength(1);
  expect(all('settings-add-column')).toHaveLength(1);
  await act(async () => get('settings-cancel').onPress());
  expect(all('settings-name')).toHaveLength(0);
  await act(async () => root.unmount());
});

test('Home\'s Board Settings says why a change was refused, like the board screen', async () => {
  const root = createRoot();
  const all = (id: string) => root.container.queryAll(i => i.props.testID === id);
  const get = (id: string) => all(id)[0].props;
  const notices = () => root.container.queryAll(i => i.type === 'Notice' && i.props.title === 'Board');
  const { workspace, ids, element } = await home(PLANS);
  workspace.store.transact((tx) => {
    tx.put('boards', ids.Board, { ...tx.get('boards', ids.Board)!.data, canManage: false });
  });
  await act(async () => root.render(element()));
  await act(async () => get('home-edit-start').onPress());
  await act(async () => get('settings-deck-' + ids.Board).onPress());
  expect(notices().map(n => n.props.message)).toEqual([undefined]);
  await act(async () => get('settings-add-column').onPress());
  await act(async () => get('settings-name').onTextChange('Later'));
  await act(async () => get('settings-save').onPress());
  expect(notices().map(n => n.props.message)).toEqual(['This board is read-only.']);
  await act(async () => notices()[0].props.onDismiss(notices()[0].props.eventKey));
  expect(notices().map(n => n.props.message)).toEqual([undefined]);
  await act(async () => root.unmount());
});

test('edit mode shows Done instead of the menu', async () => {
  const { root, all, get, render } = renderHome();
  await render();
  expect(all('home-edit-done')).toHaveLength(0);
  await act(async () => get('home-edit-start').onPress());
  expect(all('home-menu')).toHaveLength(0);
  expect(all('home-edit-done')).toHaveLength(1);
  expect(get('home-edit-done').label).toBe('Done');
  await act(async () => get('home-edit-done').onPress());
  expect(all('home-edit-done')).toHaveLength(0);
  expect(all('home-menu')).toHaveLength(1);
  await act(async () => root.unmount());
});

test('the tile grid has no side inset of its own, so it lines up with the sections', async () => {
  const { root, render } = renderHome();
  await render();
  const [grid] = root.container.queryAll(i => i.type === 'VStack' && i.queryAll(t => t.props.testID === 'tile-today').length > 0
    && i.props.modifiers?.some((m: any) => m.$type === 'listRowBackground'));
  expect(grid.props.modifiers.filter((m: any) => m.$type === 'listRowInsets'))
    .toEqual([listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 })]);
  await act(async () => root.unmount());
});

test('a settings sheet that cannot save stays open and says why', async () => {
  const { root, all, get, render } = renderHome();
  await render();
  await act(async () => get('home-edit-start').onPress());
  await act(async () => get('settings-list-0').onPress());
  await act(async () => get('settings-name').onTextChange('Job'));
  mockSave.mockResolvedValueOnce('This list is read-only.');
  await act(async () => get('settings-save').onPress());
  expect(all('settings-name')).toHaveLength(1);
  expect(root.container.queryAll(i => i.type === 'Text' && i.props.children === 'This list is read-only.')).toHaveLength(1);
  // A save that goes through closes it.
  await act(async () => get('settings-save').onPress());
  expect(all('settings-name')).toHaveLength(0);
  await act(async () => root.unmount());
});

test('a drag that would change a read-only list says so in a Reminders notice', async () => {
  const { root, get, render } = renderHome();
  await render();
  const notice = () => root.container.queryAll(i => i.type === 'Notice')[0].props;
  expect(notice().message).toBeUndefined();
  await act(async () => get('home-edit-start').onPress());
  mockMove.mockReturnValueOnce('This move would change a read-only list.');
  await act(async () => mockOnMove!([0], 1));
  expect(mockMove).toHaveBeenCalledWith([0], 1);
  expect(notice()).toMatchObject({ title: 'Reminders', message: 'This move would change a read-only list.' });
  await act(async () => notice().onDismiss());
  expect(notice().message).toBeUndefined();
  // A drag that moves says nothing.
  await act(async () => mockOnMove!([0], 1));
  expect(notice().message).toBeUndefined();
  await act(async () => root.unmount());
});
