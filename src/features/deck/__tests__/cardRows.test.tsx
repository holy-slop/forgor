import { act } from 'react';
import { createRoot } from 'test-renderer';

import { DeckBoardController } from '../../../data/deck';
import { createDemoDeckStore } from '../../../data/demo/deckBoard';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import type { EditableTitleProps } from '../../tasks/EditableTitle';
import { DeckBoardScreen } from '../DeckBoardScreen';

/** Task 16b: card rows behave like task rows (edit the title in place, (i) for details, swipes). */

const mockFields = new Map<string, EditableTitleProps>();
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
    ForEach: ({ data, children, keyExtractor }: any) => data.map((item: unknown, index: number) =>
      jest.requireActual('react').createElement(jest.requireActual('react').Fragment, { key: keyExtractor(item) },
        children({ item, index }))),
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

test.each(['return', 'blur', 'done', 'leave'] as const)('an unchanged title writes nothing (%s)', async how => {
  const { controller, press, editors, find, updates, creates, root } = await renderBoard();
  const title = controller.card(102)!.title;
  await press('card-title-102');
  const field = editors()[0];
  field.drafts.set(field.uid, title + ' ');
  await act(async () => {
    if (how === 'return') field.onSubmitTitle(field.uid, title + ' ');
    else if (how === 'blur') field.onBlurTitle(field.uid, title + ' ');
    else if (how === 'done') find('finish-card').onPress();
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

test('the Columns ••• menu holds Archive and Delete, which ask first', async () => {
  const { controller, root, press } = await renderBoard('columns');
  const remove = jest.spyOn(controller, 'deleteCard');
  const menu = root.container.queryAll(i => i.props.testID === 'card-menu-101' && typeof i.type === 'string')[0];
  expect(menu.queryAll(i => typeof i.props.testID === 'string' && i.props.testID !== 'card-menu-101')
    .map(i => i.props.testID)).toEqual(['move-101', 'done-101', 'archive-101', 'delete-101']);
  // No swipe in Columns view: a horizontal swipe pages between columns.
  expect(root.container.queryAll(i => i.type === 'SwipeActions')).toHaveLength(0);
  await press('delete-101');
  expect(root.container.queryAll(i => i.type === 'Alert')[0].props.title).toBe('Delete card?');
  await press('confirm-remove-card');
  expect(remove).toHaveBeenCalledWith(101);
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
