import { act } from 'react';
import { createRoot } from 'test-renderer';
import { accessibilityAddTraits, accessibilityHint, accessibilityLabel, contentShape, frame, lineLimit, minimumScaleFactor, shapes } from '@expo/ui/swift-ui/modifiers';
import { HomeScreen } from '../HomeScreen';

let mockFontScale = 1;
afterEach(() => { mockFontScale = 1; });
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ default: () => ({ fontScale: mockFontScale }) }));
jest.mock('@expo/ui/swift-ui', () => {
  const wrapper = ({ children }: any) => children;
  return new Proxy({
    useNativeState: String,
    BottomSheet: ({ anchor, children }: any) => <>{anchor}{children}</>,
    Toolbar: Object.assign(wrapper, { Content: 'Content' }),
    Alert: Object.assign(wrapper, { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' }),
    SwipeActions: Object.assign(wrapper, { Actions: 'Actions' }),
    List: Object.assign(wrapper, { ForEach: ({ data, children }: any) => children({ item: data[0], index: 0 }) }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
const mockRows = [{ kind: 'list', key: 'a', count: 2, list: { url: 'a', displayName: 'Work' } }];
jest.mock('../useHome', () => ({
  useHome: () => ({
    loaded: true, rows: mockRows,
    home: { rows: mockRows,
      counts: {}, smart: [{ id: 's', name: 'LongCustomSmartListName', count: 3 }], tags: [] },
    snapshot: { listErrors: {}, blockedLists: [], refusedLists: [] }, setError: jest.fn(), calendars: [{ url: 'a', displayName: 'Work' }],
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}) }));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));

test('one full-width Home button navigates or edits according to mode', async () => {
  const root = createRoot();
  const navigate = jest.fn();
  const get = (id: string) => root.container.queryAll(i => i.props.testID === id)[0].props;
  await act(async () => root.render(<HomeScreen services={{} as any} boards={[{ id: 1, title: 'Board' } as any]} setBoards={jest.fn()}
    navigate={navigate} active signOutLabel="Leave" onSignOut={jest.fn()} />));
  for (const kind of ['list', 'board', 'group']) {
    await act(async () => get('new-' + kind).onPress());
    expect(get('editor-name').autoFocus).toBe(true);
    await act(async () => get('editor-cancel').onPress());
  }
  expect(['list-0', 'deck-1', 'tile-today'].map((id) => get(id).children.props.modifiers.at(-1))).toMatchInlineSnapshot(`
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
  await act(async () => get('editor-cancel').onPress());
  const row = () => get('list-0');
  expect(row().modifiers).toContainEqual(contentShape(shapes.rectangle()));
  await act(async () => row().onPress());
  expect(navigate).toHaveBeenCalledWith('tasks:a');
  await act(async () => get('home-edit').onPress());
  expect(row().modifiers).toContainEqual(accessibilityLabel('Work'));
  expect(row().modifiers).toContainEqual(accessibilityHint('Edit Work'));
  await act(async () => row().onPress());
  expect(get('editor-name').autoFocus).toBe(false);
  expect(get('editor-name').text).toBe('Work');
  expect(get('editor-delete').children.props.modifiers).toMatchInlineSnapshot(`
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
  expect(navigate).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test('new Smart List focuses the name, labels days and toggles full-width tag and list rows', async () => {
  const root = createRoot();
  const get = (id: string) => root.container.queryAll(i => i.props.testID === id)[0].props;
  const services = { store: { getSnapshot: () => ({
    lists: [{ url: 'a', displayName: 'Work' }], tasks: [{ task: { tags: ['produce'] } }],
  }) } };
  await act(async () => root.render(<HomeScreen services={services as any} boards={[]} setBoards={jest.fn()}
    navigate={jest.fn()} active signOutLabel="Leave" onSignOut={jest.fn()} />));
  await act(async () => get('new-smart').onPress());
  expect(get('editor-name').autoFocus).toBe(true);
  await act(async () => get('Date-next').onPress());
  expect(get('filter-days').modifiers).toContainEqual(accessibilityLabel('Number of days including today'));
  for (const [kind, label] of [['tags', '#produce'], ['listUrls', 'Work']]) {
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
  await act(async () => root.render(<HomeScreen services={{} as any} boards={[]} setBoards={jest.fn()}
    navigate={navigate} active signOutLabel="Leave" onSignOut={jest.fn()} />));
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
  await act(async () => get('home-edit').onPress());
  checkLayout(scale >= 1.786);
  const info = get('list-0').children.props.children.at(-1).props;
  expect(info.systemName).toBe('info.circle');
  if (scale <= 1.353) expect(info.size).toBe(18);
  const custom = get('custom-0');
  expect(custom.children.props.children.at(-1).props.systemName).toBe('chevron.right');
  expect(custom.modifiers).not.toContainEqual(accessibilityHint('Edit LongCustomSmartListName'));
  await act(async () => custom.onPress());
  expect(navigate).toHaveBeenCalledWith('custom:s');
  await act(async () => root.unmount());
});
