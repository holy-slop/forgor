import { act } from 'react';
import { createRoot } from 'test-renderer';

import type { DragMove } from '../../../../modules/native-drag';
import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import type { EditableTitleProps } from '../../tasks/EditableTitle';
import { DeckBoardScreen } from '../DeckBoardScreen';

/**
 * Typing cards into one column must not render the board's other columns: in the Columns view
 * every column is a page (its own List of every card), so a render of all of them costs the whole
 * board on each Return, each focus report and each sync write, and a large board lagged while a
 * new card was added at the end of a column (the new row shows only after its focus round trip).
 */

/** The column of each `DragRows` rendered, in order. */
const mockRendered: string[] = [];
jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn() }));
jest.mock('../../../../modules/native-drag', () => {
  const actual = jest.requireActual('../../../../modules/native-drag/__mocks__');
  return { ...actual, DragRows: (props: { collection: string }) => {
    mockRendered.push(props.collection);
    return actual.DragRows(props);
  } };
});
/** How many `List`s were rendered: in the Columns view one per page. */
const mockLists = { count: 0 };
jest.mock('../../tasks/EditableTitle', () => ({
  EditableTitle: (props: EditableTitleProps) => jest.requireActual('react').createElement('EditableTitle', props),
}));
jest.mock('../../tasks/TaskRowControls', () => ({ CompletionCircle: 'Circle', InfoButton: 'InfoButton' }));
jest.mock('react-native', () => ({
  useWindowDimensions: () => ({ fontScale: 1 }), PlatformColor: (name: string) => 'platform:' + name,
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => key === 'scrollPosition' ? (state: object, options: object) => ({ scrollPosition: { state, ...options } })
    : key === 'shapes'
    ? { rectangle: () => 'rectangle', circle: () => 'circle', roundedRectangle: () => 'roundedRectangle' }
    : key === 'Animation' ? { easeOut: (value: unknown) => ({ easeOut: value }) }
    : key === 'animation' ? (curve: unknown, value: unknown) => ({ animation: value })
    : (value: unknown) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => new Proxy({
  Alert: Object.assign(() => null, { Trigger: 'Trigger', Actions: 'Actions', Message: 'Message' }),
  List: (props: object) => {
    mockLists.count++;
    return jest.requireActual('react').createElement('List', props);
  },
  Toolbar: Object.assign(({ children }: React.PropsWithChildren) => children, { Content: 'Content' }),
  SwipeActions: Object.assign((props: object) => jest.requireActual('react').createElement('SwipeActions', props),
    { Actions: 'Actions' }),
  useNativeState: (initial: string) => jest.requireActual('react').useState(() => {
    const state = { value: initial, set(next: string) { state.value = next; } };
    return state;
  })[0],
}, { get: (obj, key) => Reflect.get(obj, key) ?? key }));

type Root = ReturnType<typeof createRoot>;
const mounted = new Set<Root>();
afterEach(async () => {
  for (const root of mounted) await act(async () => root.unmount());
  mounted.clear();
  mockRendered.length = 0;
});

/** A board of three columns of 20 cards each, open in the Columns view (or `view`) on column A. */
async function renderBoard(view: 'columns' | 'list' = 'columns') {
  const columns = ['A', 'B', 'C'].map(title => ({ title, cards: Array.from({ length: 20 }, (_, i) => ({ title: title + i })) }));
  const { workspace, ids } = await makeWorkspace({ boards: [{ title: 'Big', columns }] });
  const session = workspace.boardSession(ids.Big);
  await workspace.meta.setBoardPrefs(session.boardId, { view, currentColumnId: ids.A });
  const root = createRoot();
  mounted.add(root);
  await act(async () => root.render(<DeckBoardScreen session={session} meta={workspace.meta} onOpen={jest.fn()} active />));
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  const find = (id: string) => root.container.queryAll(i => i.props.testID === id && typeof i.type === 'string')[0]?.props;
  const editors = () => root.container.queryAll(i => i.type === 'EditableTitle').map(i => i.props as EditableTitleProps);
  /** The columns rendered by `step`, each once. */
  const rendered = async (step: () => unknown) => {
    mockRendered.length = 0;
    await act(async () => { await step(); });
    return [...new Set(mockRendered)];
  };
  const position = () => root.container.queryAll(i => i.type === 'ScrollView')[0].props.modifiers
    .find((m: object) => 'scrollPosition' in m).scrollPosition;
  const drop = (move: DragMove) => root.container.queryAll(i => i.type === 'ScrollView')[0].props.modifiers
    .find((m: object) => 'dragContainer' in m).dragContainer.onMove(move);
  return { session, ids, find, editors, rendered, position, drop };
}

test('adding cards at the end of a column renders that column alone', async () => {
  const { session, ids, find, editors, rendered } = await renderBoard();
  // The + bubble opens a new card at the end of the shown column. Dragging goes off on the container
  // around all columns, so the others needn't know.
  expect(await rendered(() => find('add-card').onPress())).toEqual([ids.A]);
  const first = editors()[0];
  await act(async () => first.onFocusTitle(first.uid));
  // Return saves the card and opens the next one below it, the focus report retires the old field.
  expect(await rendered(() => first.onSubmitTitle(first.uid, 'New one'))).toEqual([ids.A]);
  const next = editors().find(e => e.uid !== first.uid)!;
  expect(await rendered(() => next.onFocusTitle(next.uid))).toEqual([ids.A]);
  // A write to the saved card (as sync stores its answer) renders its column only.
  const saved = session.cardsOf(ids.A).at(-1)!;
  expect(saved.title).toBe('New one');
  expect(await rendered(() => session.updateCard(saved.id, { description: 'Stored' }))).toEqual([ids.A]);
  expect(await rendered(() => next.onSubmitTitle(next.uid, ''))).toEqual([ids.A]);
  expect(editors()).toHaveLength(0);
  expect(find('add-card')).toBeDefined();
});

test('a card edited in one column, then a title tapped in another, renders just those two', async () => {
  const { ids, find, editors, rendered, session } = await renderBoard('list');
  const [a, b] = [session.cardsOf(ids.A)[3], session.cardsOf(ids.B)[5]];
  expect(await rendered(() => find('card-title-' + a.id).onPress())).toEqual([ids.A]);
  const field = editors()[0];
  await act(async () => field.onFocusTitle(field.uid));
  // A hand-off between columns: the old field retires in A while B's opens.
  expect(await rendered(() => find('card-title-' + b.id).onPress()).then(c => c.sort())).toEqual([ids.A, ids.B].sort());
  const target = editors().find(e => e.uid !== field.uid)!;
  expect(await rendered(() => target.onFocusTitle(target.uid))).toEqual([ids.A]);
});

test('turning the page, by a swipe or with Jump, renders no column', async () => {
  const { ids, find, rendered, position } = await renderBoard();
  const before = mockLists.count;
  expect(before).toBeGreaterThanOrEqual(3);
  expect(await rendered(() => position().onChange(ids.B))).toEqual([]);
  expect(find('add-card').modifiers).toContainEqual({ accessibilityLabel: 'New card in B' });
  expect(await rendered(() => find('jump-' + ids.C).onPress())).toEqual([]);
  expect(position().state.value).toBe(ids.C);
  expect(find('add-card').modifiers).toContainEqual({ accessibilityLabel: 'New card in C' });
  expect(mockLists.count).toBe(before);
});

test('a drop renders the two columns it changes, and the page turn after it none', async () => {
  const { session, ids, rendered, drop } = await renderBoard();
  const card = session.cardsOf(ids.A)[0].id;
  jest.useFakeTimers();
  try {
    expect(await rendered(() => drop({ id: card, collection: ids.B }))).toEqual([ids.A, ids.B]);
    expect(await rendered(() => jest.advanceTimersByTime(500))).toEqual([]);
  } finally {
    jest.useRealTimers();
  }
});
