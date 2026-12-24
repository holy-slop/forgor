import { act } from 'react';
import { createRoot } from 'test-renderer';

import { DeckBoardController } from '../../../data/deck';
import { opKey } from '../../../data/deck/boardRecords';
import { MemorySyncStore } from '../../../data/sync/store';
import { createDemoDeckStore } from '../../../data/demo/deckBoard';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import type { EditableTitleProps } from '../../tasks/EditableTitle';
import { DeckBoardScreen } from '../DeckBoardScreen';

/** Task 16b: card rows behave like task rows (edit the title in place, (i) for details, swipes). */

const mockFields = new Map<string, EditableTitleProps>();
const mockForEachMounts = { count: 0 };
jest.mock('../../tasks/EditableTitle', () => ({
  EditableTitle: (props: EditableTitleProps) => {
    mockFields.set(props.uid, props);
    return jest.requireActual('react').createElement('EditableTitle', props);
  },
}));
jest.mock('../../tasks/TaskRowControls', () => ({ CompletionCircle: 'Circle', InfoButton: 'InfoButton' }));
jest.mock('react-native', () => ({
  useWindowDimensions: () => ({ fontScale: 1 }), PlatformColor: (name: string) => 'platform:' + name,
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => key === 'shapes'
    ? { rectangle: () => 'rectangle', circle: () => 'circle', roundedRectangle: () => 'roundedRectangle' }
    : key === 'Animation' ? { easeOut: (value: unknown) => ({ easeOut: value }) }
    : key === 'animation' ? (curve: unknown, value: unknown) => ({ animation: value })
    : (value: unknown) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => new Proxy({
  Alert: Object.assign(({ isPresented, title, children }: any) =>
    isPresented ? jest.requireActual('react').createElement('Alert', { title }, children) : null,
    { Trigger: 'Trigger', Actions: 'Actions', Message: 'Message' }),
  List: Object.assign((props: object) => jest.requireActual('react').createElement('List', props), {
    // A host element carrying the row keys and `recycling`; `mockForEachMounts` counts remounts.
    ForEach: function ForEach({ data, children, keyExtractor, recycling }: any) {
      const React = jest.requireActual('react');
      React.useEffect(() => { mockForEachMounts.count++; }, []);
      return React.createElement('ForEach', { recycling, rowKeys: data.map(keyExtractor) },
        data.map((item: unknown, index: number) =>
          React.createElement(React.Fragment, { key: keyExtractor(item) }, children({ item, index }))));
    },
  }),
  TabView: Object.assign((props: object) => jest.requireActual('react').createElement('TabView', props), { Tab: 'Tab' }),
  Toolbar: Object.assign(({ children }: React.PropsWithChildren) => children, { Content: 'Content' }),
  SwipeActions: Object.assign((props: object) => jest.requireActual('react').createElement('SwipeActions', props),
    { Actions: 'Actions' }),
  useNativeState: (value: string) => ({ value }),
}, { get: (obj, key) => Reflect.get(obj, key) ?? key }));

type Root = ReturnType<typeof createRoot>;
const mounted = new Set<Root>();
afterEach(async () => {
  for (const root of mounted) await act(async () => root.unmount());
  mounted.clear();
  mockFields.clear();
});

async function renderBoard(view: 'list' | 'columns' = 'list') {
  const api = createDemoDeckStore();
  const controller = new DeckBoardController(api, (await api.listBoards())[0]);
  const meta = new LocalMeta(new MemoryKeyValueStore());
  await meta.setBoardPrefs(controller.boardId, { view });
  const onOpen = jest.fn();
  const root = createRoot();
  mounted.add(root);
  await act(async () => root.render(<DeckBoardScreen controller={controller} meta={meta} onOpen={onOpen} active />));
  await act(async () => { await controller.flush(); await new Promise(r => setTimeout(r, 0)); });
  const find = (id: string) => root.container.queryAll(i => i.props.testID === id && typeof i.type === 'string')[0]?.props;
  const press = (id: string) => act(async () => find(id).onPress());
  const editors = () => root.container.queryAll(i => i.type === 'EditableTitle').map(i => i.props as EditableTitleProps);
  /** The rows of the first column in order: `card-title-<id>` for a card, the field UID for an editor. */
  const order = () => root.container.queryAll(i => i.type === 'EditableTitle'
    || (typeof i.type === 'string' && /^card-title-\d+$/.test(i.props.testID ?? '')))
    .map(i => i.type === 'EditableTitle' ? i.props.uid as string : i.props.testID as string);
  const updates = jest.spyOn(controller, 'updateCard');
  const creates = jest.spyOn(controller, 'createCard');
  const listAnimation = () => (root.container.queryAll(i => i.type === 'List')[0].props.modifiers as object[])
    .find(m => 'animation' in m) as { animation: number };
  return { root, controller, onOpen, find, press, editors, order, updates, creates, listAnimation };
}

test('tapping a card title edits it in place and does not open the sheet', async () => {
  const { controller, onOpen, find, press, editors } = await renderBoard();
  const card = controller.card(101)!;
  expect(editors()).toHaveLength(0);
  // Like a task row: the (i) shows only on the row being edited.
  expect(find('card-info-101')).toBeUndefined();
  await press('card-title-101');
  expect(onOpen).not.toHaveBeenCalled();
  expect(editors()).toHaveLength(1);
  expect(editors()[0].initialTitle).toBe(card.title);
  expect(find('card-title-101')).toBeUndefined();
  expect(find('card-info-101')).toBeDefined();
  expect(find('card-info-102')).toBeUndefined();
});

test('(i) saves the typed title and opens the card sheet', async () => {
  const { controller, onOpen, press, editors, find } = await renderBoard();
  await press('card-title-101');
  const field = editors()[0];
  field.drafts.set(field.uid, 'Renamed');
  let titleWhenOpened: string | undefined;
  onOpen.mockImplementation((_board: number, id: number) => { titleWhenOpened = controller.card(id)?.title; });
  await press('card-info-101');
  expect(onOpen).toHaveBeenCalledWith(controller.boardId, 101);
  // The sheet reads the card when it opens: the edit is already saved.
  expect(titleWhenOpened).toBe('Renamed');
  expect(editors()).toHaveLength(0);
  expect(find('card-title-101')).toBeDefined();
});

test('Return on a non-empty title saves it and opens a new card entry below, in the same column', async () => {
  const { controller, press, editors, order, updates, creates } = await renderBoard();
  const [todo] = controller.getSnapshot().stacks;
  await press('card-title-101');
  const field = editors()[0];
  await act(async () => {
    field.drafts.set(field.uid, 'Renamed');
    field.onSubmitTitle(field.uid, 'Renamed');
  });
  expect(updates).toHaveBeenCalledWith(101, { title: 'Renamed' });
  expect(creates).not.toHaveBeenCalled();
  const next = editors().find(e => e.uid !== field.uid)!;
  expect(next.initialTitle).toBe('');
  // The new field takes focus: the edited row goes back to a card row, the entry sits right below.
  await act(async () => next.onFocusTitle(next.uid));
  expect(editors().map(e => e.uid)).toEqual([next.uid]);
  const rows = order();
  expect(rows.indexOf(next.uid)).toBe(rows.indexOf('card-title-101') + 1);
  expect(rows[rows.indexOf(next.uid) + 1]).toBe('card-title-' + todo.cards[1].id);
  // Typing and Return saves it there, in the same column.
  await act(async () => {
    next.drafts.set(next.uid, 'Below');
    next.onSubmitTitle(next.uid, 'Below');
  });
  const cards = controller.cardsOf(todo.id);
  expect(cards[1].title).toBe('Below');
});

test('Backspace on an empty new entry removes it and edits the card above; the row count animates', async () => {
  const { controller, press, editors, order, creates, listAnimation } = await renderBoard();
  await press('card-title-101');
  const field = editors()[0];
  await act(async () => field.onSubmitTitle(field.uid, controller.card(101)!.title));
  const blank = editors().find(e => e.uid !== field.uid)!;
  await act(async () => blank.onFocusTitle(blank.uid));
  const withEntry = listAnimation().animation;
  await act(async () => blank.onBackspaceEmpty(blank.uid));
  const above = editors().find(e => e.uid !== blank.uid)!;
  expect(above.initialTitle).toBe(controller.card(101)!.title);
  // The blank stays (keyboard hand-off) until the card above has focus, then leaves promptly.
  await act(async () => above.onFocusTitle(above.uid));
  expect(editors().map(e => e.uid)).toEqual([above.uid]);
  expect(order()).not.toContain(blank.uid);
  expect(listAnimation().animation).not.toBe(withEntry);
  expect(creates).not.toHaveBeenCalled();
});

test.each(['return', 'blur', 'leave'] as const)('an unchanged title writes nothing (%s)', async how => {
  const { controller, press, editors, updates, creates, root } = await renderBoard();
  const title = controller.card(102)!.title;
  await press('card-title-102');
  const field = editors()[0];
  field.drafts.set(field.uid, title + ' ');
  await act(async () => {
    if (how === 'return') field.onSubmitTitle(field.uid, title + ' ');
    else if (how === 'blur') field.onBlurTitle(field.uid, title + ' ');
    else root.unmount();
  });
  if (how === 'leave') mounted.delete(root);
  await act(async () => controller.flush());
  expect(updates).not.toHaveBeenCalled();
  expect(creates).not.toHaveBeenCalled();
});

test('the list rows swipe left to Delete and Archive, each asking first', async () => {
  const { controller, root, find, press } = await renderBoard();
  const archive = jest.spyOn(controller, 'archiveCard');
  const remove = jest.spyOn(controller, 'deleteCard');
  const row = root.container.queryAll(i => i.type === 'SwipeActions'
    && i.queryAll(j => j.props.testID === 'card-title-101').length > 0)[0];
  const trailing = row.queryAll(i => i.type === 'Actions' && i.props.edge === 'trailing')[0];
  expect(trailing.props.allowsFullSwipe).toBe(true);
  expect(trailing.queryAll(i => typeof i.props.testID === 'string').map(i => i.props.testID))
    .toEqual(['delete-101', 'archive-101']);
  // Mark Done and Move stay on the leading edge (no done column on the demo board).
  const leading = row.queryAll(i => i.type === 'Actions' && i.props.edge === 'leading')[0];
  expect(leading.queryAll(i => typeof i.props.testID === 'string').map(i => i.props.testID))
    .toEqual(['done-101', 'move-101']);

  await press('delete-101');
  expect(root.container.queryAll(i => i.type === 'Alert')[0].props.title).toBe('Delete card?');
  expect(remove).not.toHaveBeenCalled();
  await press('cancel-remove-card');
  expect(root.container.queryAll(i => i.type === 'Alert')).toHaveLength(0);
  expect(remove).not.toHaveBeenCalled();

  await press('archive-101');
  expect(root.container.queryAll(i => i.type === 'Alert')[0].props.title).toBe('Archive card?');
  await press('confirm-remove-card');
  expect(archive).toHaveBeenCalledWith(101);
  expect(find('card-title-101')).toBeUndefined();
});

// Stage 5 feedback: Columns rows look like reminders. Their commands live in the card sheet (Column,
// Archive, Delete) and on the row's leading control; Columns view has no swipe (it pages columns).
test('Columns-view rows have no ••• menu, no swipe and no row commands', async () => {
  const { root, find, press } = await renderBoard('columns');
  const ids = () => root.container.queryAll(i => typeof i.props.testID === 'string').map(i => i.props.testID as string);
  expect(ids().filter(id => id.startsWith('card-title-')).length).toBeGreaterThan(0);
  expect(ids().filter(id => /^(card-menu|move|done|archive|delete)-\d+$/.test(id))).toEqual([]);
  expect(root.container.queryAll(i => i.type === 'Menu' && i.queryAll(j => j.props.testID === 'card-title-101').length > 0))
    .toHaveLength(0);
  expect(root.container.queryAll(i => i.type === 'SwipeActions')).toHaveLength(0);
  // As on a task row: no (i) until the title is tapped, then only on that row.
  expect(ids().filter(id => id.startsWith('card-info-'))).toEqual([]);
  await press('card-title-101');
  expect(ids().filter(id => id.startsWith('card-info-'))).toEqual(['card-info-101']);
  expect(find('card-menu-101')).toBeUndefined();
});

test.each(['list', 'columns'] as const)('an edited row has no Done button beside its (i) (%s view)', async view => {
  const { root, find, press, editors } = await renderBoard(view);
  await press('card-title-101');
  expect(editors()).toHaveLength(1);
  expect(find('finish-card')).toBeUndefined();
  const [row] = root.container.queryAll(i => i.type === 'HStack' && i.queryAll(j => j.type === 'EditableTitle').length > 0);
  expect(row.queryAll(i => i.type === 'Button' && i.props.label === 'Done')).toHaveLength(0);
  // The (i) is the edited row's last element, after the full-width title: it stays at the trailing edge.
  const kids = row.children.filter((c): c is typeof row => typeof c !== 'string');
  expect(kids.map(k => k.type)).toEqual([expect.anything(), 'VStack', 'InfoButton']);
  expect(kids[1].props.modifiers).toContainEqual({ frame: { maxWidth: Infinity, alignment: 'leading' } });
});

test.each(['return', 'blur', 'leave'] as const)('a changed title is saved when editing ends (%s)', async how => {
  const { controller, press, editors, updates, root } = await renderBoard();
  await press('card-title-102');
  const field = editors()[0];
  field.drafts.set(field.uid, 'Changed ');
  await act(async () => {
    if (how === 'return') field.onSubmitTitle(field.uid, 'Changed ');
    else if (how === 'blur') field.onBlurTitle(field.uid, 'Changed ');
    else root.unmount();
  });
  if (how === 'leave') mounted.delete(root);
  await act(async () => controller.flush());
  expect(updates).toHaveBeenCalledTimes(1);
  expect(updates).toHaveBeenCalledWith(102, { title: 'Changed' });
  expect(controller.card(102)!.title).toBe('Changed');
});

test.each(['return', 'blur'] as const)('a new card is saved when editing ends (%s)', async how => {
  const { controller, find, editors, creates } = await renderBoard();
  const [todo] = controller.getSnapshot().stacks;
  await act(async () => find('add-card').onPress());
  const field = editors()[0];
  field.drafts.set(field.uid, 'Fresh');
  await act(async () => {
    if (how === 'return') field.onSubmitTitle(field.uid, 'Fresh');
    else field.onBlurTitle(field.uid, 'Fresh');
  });
  await act(async () => controller.flush());
  expect(creates).toHaveBeenCalledTimes(1);
  expect(controller.cardsOf(todo.id).at(-1)!.title).toBe('Fresh');
  // Return opens a new empty row below; blur ends editing.
  expect(editors()).toHaveLength(how === 'return' ? 2 : 0);
});

test('Columns view: tapping a title edits it in place there too', async () => {
  const { onOpen, press, editors, find } = await renderBoard('columns');
  await press('card-title-101');
  expect(onOpen).not.toHaveBeenCalled();
  expect(editors()).toHaveLength(1);
  expect(find('card-info-101')).toBeDefined();
});

test('tapping another card of the column while editing hands the keyboard to it', async () => {
  const { controller, press, editors, updates } = await renderBoard();
  await press('card-title-101');
  const first = editors()[0];
  first.drafts.set(first.uid, 'Renamed');
  await press('card-title-102');
  expect(updates).toHaveBeenCalledWith(101, { title: 'Renamed' });
  // The first field stays mounted until the second reports focus.
  const second = editors().find(e => e.uid !== first.uid)!;
  expect(second.initialTitle).toBe(controller.card(102)!.title);
  expect(editors()).toHaveLength(2);
  await act(async () => second.onFocusTitle(second.uid));
  expect(editors().map(e => e.uid)).toEqual([second.uid]);
});

// Fix round 1: one row list per column, editors keyed like their card, hand-offs across columns.

/** The first column's row list (the one holding card 101 or its editor). */
const firstList = (root: Root) => root.container.queryAll(i => i.type === 'ForEach')[0];

test.each(['list', 'columns'] as const)('a column keeps one row list while a title is edited (%s view)', async view => {
  const { root, press, editors } = await renderBoard(view);
  const before = { mounts: mockForEachMounts.count, recycling: firstList(root).props.recycling };
  expect(firstList(root).props.rowKeys).toContain('101');
  await press('card-title-101');
  expect(editors()).toHaveLength(1);
  // The edited card's row keeps its key: the row stays, only its content becomes the editor.
  expect(firstList(root).props.rowKeys).toContain('101');
  expect(firstList(root).props.recycling).toBe(before.recycling);
  // A tap elsewhere (or a scroll) ends editing: the field blurs.
  const field = editors()[0];
  await act(async () => field.onBlurTitle(field.uid, field.initialTitle));
  expect(editors()).toHaveLength(0);
  expect(firstList(root).props.rowKeys).toContain('101');
  expect(firstList(root).props.recycling).toBe(before.recycling);
  expect(mockForEachMounts.count).toBe(before.mounts);
});

test('a new card entry uses the same row list as the column', async () => {
  const { root, find, editors } = await renderBoard();
  const mounts = mockForEachMounts.count;
  await act(async () => find('add-card').onPress());
  expect(editors()).toHaveLength(1);
  // Return on the empty row ends editing and drops it.
  const field = editors()[0];
  await act(async () => field.onSubmitTitle(field.uid, ''));
  expect(editors()).toHaveLength(0);
  expect(mockForEachMounts.count).toBe(mounts);
  expect(firstList(root).props.rowKeys).toContain('101');
});

test('a tap on a title in another column keeps the old field mounted until the new one has focus', async () => {
  const { controller, press, editors, updates } = await renderBoard();
  const [todo, doing] = controller.getSnapshot().stacks;
  await press('card-title-101');
  const first = editors()[0];
  await act(async () => first.onFocusTitle(first.uid));
  first.drafts.set(first.uid, 'Renamed');
  await press('card-title-' + doing.cards[0].id);
  expect(updates).toHaveBeenCalledWith(101, { title: 'Renamed' });
  const second = editors().find(e => e.uid !== first.uid)!;
  expect(second.initialTitle).toBe(doing.cards[0].title);
  // Both fields are mounted: the old one keeps the keyboard until the new one reports focus.
  expect(editors().map(e => e.uid)).toEqual([first.uid, second.uid]);
  await act(async () => second.onFocusTitle(second.uid));
  expect(editors().map(e => e.uid)).toEqual([second.uid]);
  expect(controller.cardsOf(todo.id)[0].title).toBe('Renamed');
});

test('the retiring field gives way after 800 ms if focus never arrives', async () => {
  const { controller, press, editors } = await renderBoard();
  // Fake timers only once the board has loaded (loading waits on real timers).
  jest.useFakeTimers();
  try {
    const [, doing] = controller.getSnapshot().stacks;
    await press('card-title-101');
    await press('card-title-' + doing.cards[0].id);
    expect(editors()).toHaveLength(2);
    await act(async () => { jest.advanceTimersByTime(800); });
    expect(editors()).toHaveLength(1);
  } finally {
    jest.useRealTimers();
  }
});

test('a title tap during a board search keeps a focused field at every step', async () => {
  const { find, press, editors } = await renderBoard();
  await act(async () => find('board-search').onPress());
  await act(async () => find('list-search-field').onTextChange('TAX'));
  // The search field has the keyboard; the tapped title's field mounts beside it.
  await press('card-title-105');
  expect(find('list-search-field')).toBeDefined();
  const field = editors()[0];
  expect(field).toBeDefined();
  // Only once the title's field reports focus does the search close.
  await act(async () => field.onFocusTitle(field.uid));
  expect(find('list-search-field')).toBeUndefined();
  expect(editors().map(e => e.uid)).toEqual([field.uid]);
});

test('two quick taps keep the focused field until the last tapped one has focus', async () => {
  const { press, editors } = await renderBoard();
  await press('card-title-101');
  const focused = editors()[0];
  await act(async () => focused.onFocusTitle(focused.uid));
  await press('card-title-102');
  const skipped = editors().find(e => e.uid !== focused.uid)!;
  // A second tap before 102's field reported focus: 101's field still has the keyboard.
  await press('card-title-103');
  const last = editors().find(e => e.uid !== focused.uid && e.uid !== skipped.uid)!;
  expect(editors().map(e => e.uid)).toEqual([focused.uid, last.uid]);
  await act(async () => last.onFocusTitle(last.uid));
  expect(editors().map(e => e.uid)).toEqual([last.uid]);
});

// Fix round 2.

test('a second quick tap restarts the 800 ms fallback of the field that keeps the keyboard', async () => {
  const { press, editors } = await renderBoard();
  jest.useFakeTimers();
  try {
    await press('card-title-101');
    const focused = editors()[0];
    await act(async () => focused.onFocusTitle(focused.uid));
    await press('card-title-102');
    await act(async () => { jest.advanceTimersByTime(500); });
    await press('card-title-103');
    // 900 ms after the first tap, 400 ms after the second: 101's field still hands over.
    await act(async () => { jest.advanceTimersByTime(400); });
    expect(editors().map(e => e.uid)).toContain(focused.uid);
    await act(async () => { jest.advanceTimersByTime(400); });
    expect(editors().map(e => e.uid)).not.toContain(focused.uid);
  } finally {
    jest.useRealTimers();
  }
});

test.each(['list', 'columns'] as const)('dragging the %s view list dismisses the keyboard interactively', async view => {
  const { root } = await renderBoard(view);
  const lists = root.container.queryAll(i => i.type === 'List');
  expect(lists.length).toBeGreaterThan(0);
  for (const list of lists) expect(list.props.modifiers).toContainEqual({ scrollDismissesKeyboard: 'interactively' });
});

it('shows the device store’s trouble with the board’s saved changes as a status line', async () => {
  const api = createDemoDeckStore();
  const board = (await api.listBoards())[0];
  const records = new MemorySyncStore();
  (records as unknown as { rows: Map<string, string> }).rows.set(opKey(board.id, 1), '{nope');
  const controller = new DeckBoardController(api, board, { records });
  await controller.hydrate();
  const root = createRoot();
  mounted.add(root);
  await act(async () => root.render(<DeckBoardScreen controller={controller} meta={new LocalMeta(new MemoryKeyValueStore())}
    onOpen={jest.fn()} active />));
  const texts = root.container.queryAll(i => i.type === 'Text').map(i => i.props.children);
  expect(texts).toContain("Saved changes for this board couldn't be read.");
});

it('shows the account’s offline status line with the changes waiting, under the storage line', async () => {
  const api = createDemoDeckStore();
  const board = (await api.listBoards())[0];
  const records = new MemorySyncStore();
  (records as unknown as { rows: Map<string, string> }).rows.set(opKey(board.id, 1), '{nope');
  const controller = new DeckBoardController(api, board, { records });
  await controller.hydrate();
  const listeners = new Set<() => void>();
  let snapshot = { offline: true, waitingCount: 2 };
  const account = { subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)), getSnapshot: () => snapshot };
  const root = createRoot();
  mounted.add(root);
  await act(async () => root.render(<DeckBoardScreen controller={controller} meta={new LocalMeta(new MemoryKeyValueStore())}
    onOpen={jest.fn()} active account={account} />));
  const texts = () => root.container.queryAll(i => i.type === 'Text').map(i => i.props.children);
  expect(texts()).toEqual(expect.arrayContaining(["Saved changes for this board couldn't be read.", 'Offline · 2 changes waiting']));
  expect(texts().indexOf("Saved changes for this board couldn't be read.")).toBeLessThan(texts().indexOf('Offline · 2 changes waiting'));
  act(() => {
    snapshot = { offline: false, waitingCount: 2 };
    for (const l of [...listeners]) l();
  });
  expect(texts().some(t => typeof t === 'string' && t.startsWith('Offline'))).toBe(false);
});
