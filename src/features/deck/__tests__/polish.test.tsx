import { act } from 'react';
import { createRoot } from 'test-renderer';
import { DeckBoardScreen, PageDots } from '../DeckBoardScreen';
import { labelColor } from '../../../ui/shownColor';
import { BoardSettings } from '../BoardSettings';
import { useDeckNotices } from '../useDeckNotices';
import { NEXT_NOTICE_DELAY_MS } from '../../../ui/components/NoticeAlert';
import { Cards } from '../Cards';
import type { CardEntry } from '../CardEntry';
import { CardDetailsSheet } from '../CardDetailsSheet';
import { NewLabelSheet } from '../CardLabels';
import { shortPreview } from '../preview';
import { launchPlan } from './helpers/launch';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { setBoardLocation } from '../../../data/store/boards';

jest.mock('../../../../modules/native-drag');
jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn() }));
jest.mock('../../tasks/TaskRowControls', () => ({ CompletionCircle: 'Circle', InfoButton: 'InfoButton' }));
jest.mock('../../tasks/EditableTitle', () => ({ EditableTitle: 'EditableTitle' }));
jest.mock('../CardDescriptionField', () => ({ CardDescriptionField: 'CardDescriptionField' }));
let mockFontScale = 1;
// Due chips re-render on foreground (AppState).
jest.mock('react-native', () => ({
  useWindowDimensions: () => ({ fontScale: mockFontScale }), PlatformColor: (name: string) => 'platform:' + name,
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => key === 'scrollPosition' ? (state: object, options: object) => ({ scrollPosition: { state, ...options } })
    : key === 'shapes'
    ? { rectangle: () => 'rectangle', circle: () => 'circle', roundedRectangle: () => 'roundedRectangle' }
    : key === 'Animation' ? { easeOut: (value: unknown) => ({ easeOut: value }) }
    : (value: unknown) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => new Proxy({
  ConfirmationDialog: Object.assign(({ children }: React.PropsWithChildren) => children,
    { Trigger: 'Trigger', Actions: 'Actions', Message: 'Message' }),
  Alert: Object.assign(({ isPresented, title, children }: any) =>
    isPresented ? jest.requireActual('react').createElement('Alert', { title }, children) : null,
    { Trigger: 'Trigger', Actions: 'Actions', Message: 'Message' }),
  List: Object.assign(({ children, modifiers }: any) => jest.requireActual('react').createElement('List', { modifiers }, children), {
    ForEach: ({ data, children, onMove }: any) => jest.requireActual('react').createElement('ForEach', { onMove },
      data.map((item: unknown, index: number) =>
        jest.requireActual('react').createElement(jest.requireActual('react').Fragment, { key: index }, children({ item, index })))),
  }),
  Toolbar: Object.assign(({ children }: React.PropsWithChildren) => children, { Content: 'Content' }),
  ContextMenu: Object.assign(({ children }: React.PropsWithChildren) => children, { Trigger: 'Trigger', Items: 'Items' }),
  SwipeActions: Object.assign(({ children }: React.PropsWithChildren) => children, { Actions: 'Actions' }),
  useNativeState: (initial: string) => jest.requireActual('react').useState(() => {
    const state = { value: initial, set(next: string) { state.value = next; } };
    return state;
  })[0],
}, { get: (obj, key) => Reflect.get(obj, key) ?? key }));

/** No card entry open: a column shows just its cards. */
const idleEntry = {
  active: undefined, rows: (column: { cards: never[] }) => column.cards, draftRows: () => 0,
} as unknown as CardEntry;

const setup = launchPlan;

test('fallback strips Markdown before shortening at a whole word', () => {
  const source = '*old*\n1. [pricing page](url)\n> next';
  expect(shortPreview(source, 18)).toBe('old pricing page…');
  expect(shortPreview(source, 30)).toBe('old pricing page next');
});

test.each([true, false])('board preview and spoken count with columns=%s', async columns => {
  const { session, cards } = await setup();
  const { columns: [column], labels } = session.getSnapshot();
  const root = createRoot();
  const actions = { session, labels, accent: 'blue', open: jest.fn(), move: jest.fn(), edit: jest.fn(), remove: jest.fn(),
    refresh: jest.fn(), doneColumn: false, layout: [], lead: jest.fn(), archivable: false };
  for (const commentsCount of [1, 2]) {
    session.writeComment(cards.photographer, { kind: 'add', message: 'Comment ' + commentsCount });
    const card = { ...session.card(cards.photographer)!, description: '**Summary**', due: null };
    await act(async () => root.render(<Cards actions={actions} column={{ ...column, cards: [card] }}
      columns={columns} entry={idleEntry} />));
    const find = (key: string, value: string) => root.container.queryAll(i => i.props[key] === value)[0].props;
    // The description sits where a task's notes go, in the same footnote size.
    expect(find('children', 'Summary').modifiers).toContainEqual({ font: { textStyle: 'footnote' } });
    expect(find('children', 'Summary').modifiers).toContainEqual({ lineLimit: 2 });
    expect(find('testID', 'card-title-' + card.id).modifiers).toContainEqual({
      accessibilityLabel: expect.stringContaining(commentsCount === 1 ? '1 comment,' : '2 comments,'),
    });
  }
  await act(async () => root.unmount());
});

test('New Tag is prefilled with the typed name and creates the tag on Done', async () => {
  const { session } = await setup();
  const created = jest.fn();
  const close = jest.fn();
  const root = createRoot();
  await act(async () => root.render(<NewLabelSheet name="Fresh" session={session} onCreated={created}
    onClose={close} alert={null} />));
  const find = (id: string) => root.container.queryAll(i => i.props.testID === id)[0].props;
  expect(find('new-label-title').text.value).toBe('Fresh');
  // Reminders' New List header: Cancel, a bold "New Tag" and Done.
  expect(root.container.queryAll(i => i.props.children === 'New Tag')).toHaveLength(1);
  expect(find('cancel-new-label').label).toBe('Cancel');
  expect(find('create-card-label').label).toBe('Done');
  expect(find('create-card-label').modifiers).toContainEqual({ disabled: false });
  // A grid of round swatches; the chosen one is ringed and announced as selected.
  const swatches = root.container.queryAll(i => typeof i.props.testID === 'string' && i.props.testID.startsWith('new-label-swatch-'));
  expect(swatches).toHaveLength(12);
  await act(async () => find('new-label-swatch-Purple').onPress());
  expect(find('new-label-swatch-Purple').modifiers).toContainEqual({ accessibilityLabel: 'Purple, selected' });
  expect(find('new-label-swatch-Red').modifiers).toContainEqual({ accessibilityLabel: 'Red' });
  expect(find('new-label-color').selection).toBe('#AF52DE');
  await act(async () => find('create-card-label').onPress());
  const label = session.getSnapshot().labels.find(l => l.title === 'Fresh')!;
  expect(label.color).toBe('#AF52DE');
  expect(created).toHaveBeenCalledTimes(1);
  expect(created).toHaveBeenCalledWith(label.id);
  expect(close).toHaveBeenCalled();
  await act(async () => root.unmount());
});

test('New Tag keeps Done disabled while the name is blank or taken', async () => {
  const { session } = await setup();
  const taken = session.getSnapshot().labels[0].title;
  const root = createRoot();
  const find = (id: string) => root.container.queryAll(i => i.props.testID === id)[0].props;
  await act(async () => root.render(<NewLabelSheet name="  " session={session} onCreated={jest.fn()}
    onClose={jest.fn()} alert={null} />));
  expect(find('create-card-label').modifiers).toContainEqual({ disabled: true });
  await act(async () => find('new-label-title').onTextChange(taken));
  expect(find('create-card-label').modifiers).toContainEqual({ disabled: true });
  expect(root.container.queryAll(i => i.props.children === 'A tag with this name already exists.')).toHaveLength(1);
  await act(async () => root.unmount());
});

test('the comment composer sends with an icon-only button that is disabled while blank', async () => {
  const { session, cards, workspace } = await setup();
  const id = cards.photographer;
  const accent = '#' + session.getSnapshot().board.color.replace(/^#/, '').toUpperCase();
  const root = createRoot();
  const find = (testID: string) => root.container.queryAll(i => i.props.testID === testID && typeof i.type === 'string')[0];
  try {
    await act(async () => root.render(withWorkspace(workspace, <CardDetailsSheet session={session} cardId={id} onClose={jest.fn()} />)));
    const send = find('send-comment');
    expect(send.props.label).toBeUndefined();
    expect(send.props.systemImage).toBeUndefined();
    expect(send.queryAll(i => i.type === 'Image').map(i => i.props.systemName)).toEqual(['arrow.up.circle.fill']);
    expect(send.props.modifiers).toContainEqual({ accessibilityLabel: 'Send' });
    expect(send.props.modifiers).toContainEqual({ tint: accent });
    expect(send.props.modifiers).toContainEqual({ disabled: true });
    await act(async () => session.setCommentDraft(id, 'Looks good'));
    expect(find('send-comment').props.modifiers).toContainEqual({ disabled: false });
    // A rounded, filled field without a border, as in iOS composers.
    const field = find('add-comment-field').props;
    expect(field.placeholder).toBe('Add Comment');
    expect(field.axis).toBe('vertical');
    expect(field.modifiers).toContainEqual({ textFieldStyle: 'plain' });
    expect(field.modifiers).toContainEqual({ textInputAutocapitalization: 'never' });
    expect(field.modifiers.some((m: object) => 'background' in m)).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

test.each([
  ['- - nested bullet', 'nested bullet'],
  ['1. Item\n\n    ```js\n    const star = "*x*";\n    ```', 'Item const star = "*x*";'],
  ['`` x```y `` then *hello*', 'x```y then hello'],
  ['[pricing page](https://example.test/a_(b) "Price ) details")', 'pricing page'],
  ['[Plan [v2]](https://example.test/a_(b))', 'Plan [v2]'],
  ['| A | B |\n| --- | --- |\n| a\\|b | `x\\|y` |', 'A B a|b x|y'],
  ['- outer\n  1. inner', 'outer inner'],
  ['[pricing page](https://example.test/a_(b))', 'pricing page'],
  ['| A | B |\n| --- | --- |\n| a | b |', 'A B a b'],
])('visible Markdown text for %s', (input, expected) => expect(shortPreview(input)).toBe(expected));

test.each([
  '日本語の文章は普通このように空白なしで書きます。'.repeat(20),
  'x'.repeat(241) + ' readable words afterward',
])('keeps a readable excerpt without spaces', source => {
  const result = shortPreview(source);
  expect(result.length).toBeGreaterThan(200);
  expect(result.length).toBeLessThanOrEqual(240);
  expect(result).toBe(source.slice(0, result.length - 1) + '…');
});

test('keeps complete graphemes at the cutoff', () => {
  expect(shortPreview('👍🏽'.repeat(10), 8)).toBe('👍🏽…');
});

test.each([3, 4, 5, 11, 12])('wide board visibly and audibly identifies page %i', async page => {
  const root = createRoot();
  await act(async () => root.render(<PageDots count={12} current={page - 1} />));
  const position = page + ' of 12';
  expect(root.container.queryAll(i => i.props.children === position)).toHaveLength(1);
  expect(root.container.queryAll(i => i.type === 'HStack')[0].props.modifiers)
    .toContainEqual({ accessibilityLabel: 'Page ' + position });
  await act(async () => root.unmount());
});

test('without Segmenter, prefers spaces and keeps Unicode code points intact', () => {
  const descriptor = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')!;
  Object.defineProperty(Intl, 'Segmenter', { value: undefined });
  try {
    expect(shortPreview('old pricing page next', 18)).toBe('old pricing page…');
    expect(shortPreview('😀'.repeat(10), 6)).toBe('😀😀…');
    expect(shortPreview('😀'.repeat(10), 1)).toBe('😀…');
  } finally {
    Object.defineProperty(Intl, 'Segmenter', descriptor);
  }
});

test('six columns retain five sliding dots and no add page', async () => {
  const root = createRoot();
  for (const current of [0, 5]) {
    await act(async () => root.render(<PageDots count={6} current={current} />));
    expect(root.container.queryAll(i => i.props.children === `${current + 1} of 6`)).toHaveLength(1);
    expect(root.container.queryAll(i => i.props.children === 'New Column')).toHaveLength(0);
    expect(root.container.queryAll(i => i.type === 'Image')).toHaveLength(5);
  }
  // A short board shows only its dots.
  await act(async () => root.render(<PageDots count={3} current={1} />));
  expect(root.container.queryAll(i => i.type === 'Image')).toHaveLength(3);
  expect(root.container.queryAll(i => i.type === 'Text')).toHaveLength(0);
  await act(async () => root.unmount());
});

test('Deck queues batched board and local notices without clearing a later event', async () => {
  const { session } = await setup();
  const root = createRoot();
  let notify!: (value: string) => void;
  function Screen() {
    const queue = useDeckNotices(session);
    notify = queue.notify;
    return queue.alert;
  }
  jest.useFakeTimers();
  try {
    await act(async () => root.render(<Screen />));
    await act(async () => session.recoverTitle('draft'));
    const first = session.getSnapshot().notice;
    await act(async () => {
      notify('local');
      // The board says the same thing twice: it shows twice.
      session.note('Couldn’t save the card.');
      session.note('Couldn’t save the card.');
      notify('local');
    });
    const last = session.getSnapshot().notice;
    expect(last).not.toBe(first);
    for (const [index, message] of [first, 'local', last, last, 'local'].entries()) {
      expect(root.container.queryAll(i => i.props.children === message)).toHaveLength(1);
      const ok = root.container.queryAll(i => i.props.testID === 'notice-ok')[0].props.onPress;
      await act(async () => { ok(); ok(); });
      expect(session.getSnapshot().notice).toBe(index < 3 ? last : undefined);
      expect(root.container.queryAll(i => i.props.testID === 'notice-ok')).toHaveLength(0);
      await act(async () => { jest.advanceTimersByTime(NEXT_NOTICE_DELAY_MS); });
    }
    expect(root.container.queryAll(i => i.props.testID === 'notice-ok')).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    jest.useRealTimers();
  }
});

test.each([1, 1.6])('card sheet title and composer at font scale %s', async scale => {
  mockFontScale = scale;
  const { session, cards, workspace } = await setup();
  const id = cards.announcement;
  const root = createRoot();
  try {
    await act(async () => root.render(withWorkspace(workspace, <CardDetailsSheet session={session} cardId={id} onClose={jest.fn()} />)));
    const field = (id: string) => root.container.queryAll(i => i.props.testID === id)[0].props;
    const title = field('card-title');
    const composer = field('add-comment-field');
    const limits = (props: typeof title) => props.modifiers.filter((m: object) => 'lineLimit' in m);
    expect({
      axis: title.axis ?? 'horizontal', titleLimits: limits(title),
      placeholder: composer.placeholder, commentLimits: limits(composer),
    }).toEqual(scale === 1 ? {
      axis: 'horizontal', titleLimits: [], placeholder: 'Add Comment', commentLimits: [],
    } : {
      axis: 'vertical', titleLimits: [{ lineLimit: undefined }], placeholder: 'Add Comment', commentLimits: [{ lineLimit: 4 }],
    });
    // The composer is the last row of the Comments section, with the 10 pt row chrome, at every size.
    const section = root.container.queryAll(i => i.type === 'Section'
      && i.queryAll(j => j.props.children === 'Comments').length > 0)[0];
    const rows = section.queryAll(i => i.props.testID === 'add-comment-field');
    expect(rows).toHaveLength(1);
    const container = section.queryAll(i => (i.type === 'HStack' || i.type === 'VStack')
      && i.queryAll(j => j.props.testID === 'add-comment-field').length > 0).at(-1)!;
    expect(container.props.modifiers).toContainEqual({ listRowInsets: { top: 10, bottom: 10, leading: 16, trailing: 16 } });
  } finally {
    await act(async () => root.unmount());
  }
});

// A failed assertion must not leave a board mounted: its due timers would keep Jest alive.
const mounted = new Set<ReturnType<typeof createRoot>>();
afterEach(async () => {
  for (const root of mounted) await act(async () => root.unmount());
  mounted.clear();
});

async function renderBoard(view: 'list' | 'columns', { doneColumn = false, empty = false } = {}) {
  const { session, meta, cards, columns } = await launchPlan({ doneColumn });
  if (empty) for (const column of session.getSnapshot().columns) session.deleteColumn(column.id);
  await meta.setBoardPrefs(session.boardId, { view });
  const root = createRoot();
  mounted.add(root);
  await act(async () => root.render(<DeckBoardScreen session={session} meta={meta} onOpen={jest.fn()} active />));
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  const all = (id: string) => root.container.queryAll(i => typeof i.props.testID === 'string' && i.props.testID.startsWith(id));
  const find = (id: string) => root.container.queryAll(i => i.props.testID === id)[0]?.props;
  return { root, session, all, find, cards, columns };
}

test('a board whose view the device already knows opens in it on the first render, with no read', async () => {
  const { session, meta } = await launchPlan({});
  await meta.setBoardPrefs(session.boardId, { view: 'columns' });
  const read = jest.spyOn(meta, 'getBoardPrefs');
  const root = createRoot();
  mounted.add(root);
  await act(async () => root.render(<DeckBoardScreen session={session} meta={meta} onOpen={jest.fn()} active />));
  expect(root.container.queryAll(i => i.props.testID === 'view-switch')[0]?.props.selection).toBe('columns');
  expect(read).not.toHaveBeenCalled();
});

test.each(['list', 'columns'] as const)('column header has no count (%s view)', async view => {
  const { root, session, all } = await renderBoard(view);
  const { columns } = session.getSnapshot();
  expect(columns.length).toBeGreaterThan(0);
  const header = root.container.queryAll(i => i.type === 'Text' && i.props.children === columns[0].title)[0];
  expect(header).toBeDefined();
  // Nothing beside the title: in Columns view its line, and the one with Jump over it, hold no other text.
  if (view === 'columns') {
    const lines = root.container.queryAll(i => i.type === 'HStack' && i.children.some(c => typeof c !== 'string'
      && c.type === 'Group' && c.children.some(t => typeof t !== 'string' && t.props.children === columns[0].title)));
    expect(lines.map(line => line.queryAll(i => i.type === 'Text').map(i => i.props.children)))
      .toEqual([[columns[0].title], [columns[0].title]]);
    expect(lines.map(line => line.queryAll(i => i.props.testID === 'jump-menu').length)).toEqual([0, 1]);
  }
  expect(root.container.queryAll(i => (i.props.modifiers ?? []).some((m: { accessibilityLabel?: string }) =>
    /^\d+ cards?$/.test(m.accessibilityLabel ?? '')))).toHaveLength(0);
  // The column ••• menu moved to Board Settings.
  expect(all('column-menu-')).toHaveLength(0);
});

test('columns view has no add page', async () => {
  const { root, session, all } = await renderBoard('columns');
  const { columns: stacks } = session.getSnapshot();
  const pager = () => root.container.queryAll(i => i.type === 'ScrollView' && i.props.axes === 'horizontal')[0];
  const position = () => pager().props.modifiers.find((m: object) => 'scrollPosition' in m).scrollPosition;
  const pages = pager().queryAll(i => i.type === 'Group')
    .map(i => i.props.modifiers.find((m: object) => 'id' in m)?.id).filter(Boolean);
  expect(pages).toEqual(stacks.map(s => s.id));
  expect(position().state.value).toBe(stacks[0].id);
  expect(all('jump-add')).toHaveLength(0);
  expect(all('jump-').map(i => i.props.testID)).toEqual(['jump-menu', ...stacks.map(s => 'jump-' + s.id)]);
  // Paging selects a real column.
  await act(async () => {
    position().state.value = stacks[1].id;
    position().onChange(stacks[1].id);
  });
  expect(all('add-card')[0].props.modifiers).toContainEqual({ accessibilityLabel: 'New card in ' + stacks[1].title });
  // Jump scrolls to its column.
  await act(async () => all('jump-' + stacks[0].id)[0].props.onPress());
  expect(position().state.value).toBe(stacks[0].id);
});

test('jump has no text label', async () => {
  const { find } = await renderBoard('columns');
  const jump = find('jump-menu');
  expect(typeof jump.label).not.toBe('string');
  expect(jump.systemImage).toBeUndefined();
  expect(jump.label.props.systemName).toBe('rectangle.stack');
  expect(jump.label.props.color).toBe('#0082C9');
  expect(jump.modifiers).toContainEqual({ accessibilityLabel: 'Jump to column' });
});

test.each([false, true])('Mark Done hidden on done-column boards (done column: %s)', async doneColumn => {
  for (const view of ['list', 'columns'] as const) {
    const { root, all } = await renderBoard(view, { doneColumn });
    expect(all('card-title-').length).toBeGreaterThan(0);
    // The List-view swipe action; Columns rows have no row commands (stage 5: no ••• menu).
    expect(all('done-').length > 0).toBe(view === 'list' && !doneColumn);
    // The row circle stays (owner request after stage 4: it moves the card to the done column).
    expect(root.container.queryAll(i => i.type === 'Circle').length > 0).toBe(true);
    expect(all('card-menu-')).toHaveLength(0);
    await act(async () => root.unmount());
    mounted.delete(root);
  }
});

/** Owner request after stage 4: the circle in List view, the (->) to the next column in Columns view. */
describe('leading row control', () => {
  let S!: Awaited<ReturnType<typeof launchPlan>>['columns'];
  let C!: Awaited<ReturnType<typeof launchPlan>>['cards'];
  const circle = (root: ReturnType<typeof createRoot>, id: string) =>
    root.container.queryAll(i => i.type === 'Circle' && i.props.uid === `card-${id}`)[0]?.props;
  async function spied(view: 'list' | 'columns', doneColumn: boolean) {
    const board = await renderBoard(view, { doneColumn });
    ({ cards: C, columns: S } = board);
    const setDone = jest.spyOn(board.session, 'setDone');
    const moveToEnd = jest.spyOn(board.session, 'moveCardToColumnEnd');
    return { ...board, setDone, moveToEnd };
  }

  test('list view on a done-column board: a circle on every card, moving to and from the done column', async () => {
    const { root, all, setDone, moveToEnd } = await spied('list', true);
    expect(all('card-next-')).toHaveLength(0);
    for (const id of Object.values(C)) expect(circle(root, id)).toBeDefined();
    expect(circle(root, C.announcement).completed).toBe(false);
    expect(circle(root, C.venue).completed).toBe(true);
    expect(circle(root, C.venue).color).toBe('#0082C9');
    await act(async () => circle(root, C.announcement).onToggle());
    expect(moveToEnd).toHaveBeenLastCalledWith(C.announcement, S.done);
    await act(async () => circle(root, C.venue).onToggle());
    expect(moveToEnd).toHaveBeenLastCalledWith(C.venue, S.doing);
    expect(setDone).not.toHaveBeenCalled();
  });

  test('list view without a done column: the circle sets the done flag', async () => {
    const { root, all, setDone, moveToEnd } = await spied('list', false);
    expect(all('card-next-')).toHaveLength(0);
    await act(async () => circle(root, C.pricing).onToggle());
    expect(setDone).toHaveBeenLastCalledWith(C.pricing, true);
    expect(moveToEnd).not.toHaveBeenCalled();
  });

  test('columns view on a done-column board: (->) to the next column, a circle before and in the done column', async () => {
    const { root, all, find, setDone, moveToEnd } = await spied('columns', true);
    // To do: the arrow, tinted with the board colour, named after the next column.
    expect(circle(root, C.announcement)).toBeUndefined();
    const arrow = find(`card-next-${C.announcement}`);
    expect(arrow.modifiers).toContainEqual({ accessibilityLabel: 'Move to In progress' });
    const image = root.container.queryAll(i => i.props.testID === `card-next-${C.announcement}`)[0]
      .queryAll(i => i.type === 'Image')[0].props;
    expect(image).toMatchObject({ systemName: 'arrow.right.circle', size: 22, color: '#0082C9' });
    await act(async () => arrow.onPress());
    expect(moveToEnd).toHaveBeenLastCalledWith(C.announcement, S.doing);
    // In progress: the next column is the done column, so an empty circle.
    expect(all(`card-next-${C.analytics}`)).toHaveLength(0);
    expect(circle(root, C.analytics).completed).toBe(false);
    await act(async () => circle(root, C.analytics).onToggle());
    expect(moveToEnd).toHaveBeenLastCalledWith(C.analytics, S.done);
    // Done: a checked circle that moves the card back.
    expect(circle(root, C.venue).completed).toBe(true);
    await act(async () => circle(root, C.venue).onToggle());
    expect(moveToEnd).toHaveBeenLastCalledWith(C.venue, S.doing);
    expect(setDone).not.toHaveBeenCalled();
  });

  test('columns view without a done column: the last column keeps the done-flag circle', async () => {
    const { root, all, find, setDone, moveToEnd } = await spied('columns', false);
    expect(find(`card-next-${C.pricing}`).modifiers).toContainEqual({ accessibilityLabel: 'Move to Done' });
    expect(all(`card-next-${C.venue}`)).toHaveLength(0);
    expect(circle(root, C.venue).completed).toBe(true);
    await act(async () => circle(root, C.venue).onToggle());
    expect(setDone).toHaveBeenLastCalledWith(C.venue, false);
    expect(moveToEnd).not.toHaveBeenCalled();
  });

  test('a card being edited keeps its leading control; its (->) ends the entry first', async () => {
    const { root, find, moveToEnd } = await spied('columns', true);
    await act(async () => find(`card-title-${C.announcement}`).onPress());
    expect(root.container.queryAll(i => i.type === 'EditableTitle')).toHaveLength(1);
    const arrow = find(`card-next-${C.announcement}`);
    expect(arrow.modifiers).toContainEqual({ accessibilityLabel: 'Move to In progress' });
    await act(async () => arrow.onPress());
    expect(moveToEnd).toHaveBeenLastCalledWith(C.announcement, S.doing);
    expect(root.container.queryAll(i => i.type === 'EditableTitle')).toHaveLength(0);
  });

  test('a new card\'s draft row shows the control it gets once saved', async () => {
    const { root, find } = await renderBoard('columns', { doneColumn: true });
    await act(async () => find('add-card').onPress());
    const editor = root.container.queryAll(i => i.type === 'EditableTitle')[0];
    const row = editor.parent!.parent!;
    expect(row.type).toBe('HStack');
    expect(row.queryAll(i => i.type === 'Image').map(i => i.props))
      .toEqual([expect.objectContaining({ systemName: 'arrow.right.circle', size: 22, color: '#0082C9' })]);
  });
});

test('board toolbar: search before the menu, which holds Board Settings and Refresh', async () => {
  const { root, find } = await renderBoard('list');
  const items = root.container.queryAll(i => i.type === 'ToolbarItem' && i.props.placement === 'topBarTrailing')
    .map(i => i.queryAll(j => typeof j.props.testID === 'string')[0].props.testID);
  expect(items).toEqual(['board-search', 'board-menu']);
  expect(find('board-search').systemImage).toBe('magnifyingglass');
  const menu = root.container.queryAll(i => i.props.testID === 'board-menu')[0];
  const top = menu.children.filter((c): c is typeof menu => typeof c !== 'string').map(c => c.props.testID);
  expect(top).toEqual(['board-settings', 'board-refresh']);
  expect(find('board-settings').label).toBe('Board Settings');
  expect(find('board-settings').systemImage).toBe('gearshape');
});

test('board menu has only Board Settings and Refresh', async () => {
  const { root, find, all } = await renderBoard('list');
  // Board Settings is a button now, not a submenu of the former commands.
  const settings = root.container.queryAll(i => i.props.testID === 'board-settings')[0];
  expect(settings.type).toBe('Button');
  expect(settings.children).toHaveLength(0);
  const menu = root.container.queryAll(i => i.props.testID === 'board-menu')[0];
  expect(menu.queryAll(i => typeof i.props.testID === 'string').map(i => i.props.testID))
    .toEqual(['board-settings', 'board-refresh']);
  expect(all('settings-name')).toHaveLength(0);
  await act(async () => find('board-settings').onPress());
  expect(find('settings-name').text.value).toBe('Launch Plan');
  expect(root.container.queryAll(i => i.props.children === 'Board Settings')).toHaveLength(1);
  await act(async () => find('settings-cancel').onPress());
  expect(all('settings-name')).toHaveLength(0);
});

test('the empty board\'s Add Column opens Board Settings on its Add Column page', async () => {
  const { root, find } = await renderBoard('list', { empty: true });
  // The empty state's button is its `actions` prop.
  const empty = root.container.queryAll(i => i.props.actions?.props.testID === 'add-column')[0];
  await act(async () => empty.props.actions.props.onPress());
  expect(root.container.queryAll(i => i.props.children === 'Add Column').length).toBeGreaterThan(0);
  expect(find('settings-name').text.value).toBe('');
  await act(async () => find('settings-name').onTextChange('First'));
  await act(async () => find('settings-save').onPress());
  // Back on the settings page, with the new column listed.
  expect(root.container.queryAll(i => i.props.children === 'Board Settings')).toHaveLength(1);
  expect(root.container.queryAll(i => typeof i.props.testID === 'string' && i.props.testID.startsWith('column-rename-')))
    .toHaveLength(1);
});

test.each(['list', 'columns'] as const)('board search filters cards by title and description (%s view)', async view => {
  const { root, all, find, cards } = await renderBoard(view);
  const before = all('card-title-').length;
  expect(find('list-search-field')).toBeUndefined();
  await act(async () => find('board-search').onPress());
  expect(all('add-card')).toHaveLength(0);
  // "tax" is only in the pricing card's description.
  await act(async () => find('list-search-field').onTextChange('TAX'));
  expect(all('card-title-').map(i => i.props.testID)).toEqual(['card-title-' + cards.pricing]);
  // In Columns view the other pages show that nothing matched.
  expect(root.container.queryAll(i => i.props.children === 'No matching cards'))
    .toHaveLength(view === 'list' ? 0 : 2);
  await act(async () => find('list-search-cancel').onPress());
  expect(all('card-title-')).toHaveLength(before);
});

test('no page dots while a card entry is open in Columns view', async () => {
  const { root, find } = await renderBoard('columns');
  const dots = () => root.container.queryAll(i => i.type === 'HStack'
    && (i.props.modifiers ?? []).some((m: { accessibilityLabel?: string }) => /^Page \d/.test(m.accessibilityLabel ?? '')));
  expect(dots()).toHaveLength(1);
  await act(async () => find('add-card').onPress());
  expect(root.container.queryAll(i => i.type === 'EditableTitle')).toHaveLength(1);
  // The keyboard would lift the overlay over the row being typed.
  expect(dots()).toHaveLength(0);
});

/** Board Settings rendered on its own, with finders for ids, visible texts and the open alert. */
async function renderSettings(props: Partial<React.ComponentProps<typeof BoardSettings>> = {},
  options: Parameters<typeof setup>[0] = {}) {
  const plan = await setup(options);
  const { session } = plan;
  const close = jest.fn();
  const root = createRoot();
  mounted.add(root);
  await act(async () => root.render(<BoardSettings session={session} onClose={close} {...props} />));
  const find = (id: string) => root.container.queryAll(i => i.props.testID === id)[0]?.props;
  const texts = () => root.container.queryAll(i => typeof i.props.children === 'string').map(i => i.props.children as string);
  const alerts = () => root.container.queryAll(i => i.type === 'Alert').map(i => i.props.title as string);
  const press = (id: string) => act(async () => find(id).onPress());
  const type = (id: string, text: string) => act(async () => find(id).onTextChange(text));
  return { ...plan, root, close, find, texts, alerts, press, type };
}

test('board settings lists columns with add, rename and delete', async () => {
  const { root, session, find, texts, alerts, press, type } = await renderSettings();
  const { board, columns: stacks } = session.getSnapshot();
  // Reminders' list info: Cancel, a bold title and Done over a colour badge and the centred name.
  expect(texts()).toContain('Board Settings');
  expect(find('settings-cancel').label).toBe('Cancel');
  expect(find('settings-save').label).toBe('Done');
  expect(find('settings-name').text.value).toBe(board.title);
  expect(find('settings-name').modifiers).toContainEqual({ multilineTextAlignment: 'center' });
  expect(find('settings-name').modifiers).toContainEqual({ textInputAutocapitalization: 'never' });
  // Every column has rename and delete, then an Add Column row.
  for (const stack of stacks) {
    expect(find(`column-rename-${stack.id}`).modifiers).toContainEqual({ accessibilityLabel: 'Rename ' + stack.title });
    expect(find(`column-delete-${stack.id}`).modifiers).toContainEqual({ accessibilityLabel: 'Delete ' + stack.title });
  }
  expect(root.container.queryAll(i => i.type === 'Section').map(i => i.props.title)).toContain('Columns');

  await press('settings-add-column');
  expect(texts()).toContain('Add Column');
  expect(find('settings-name').text.value).toBe('');
  expect(find('settings-save').modifiers).toContainEqual({ disabled: true });
  await type('settings-name', ' Later ');
  await press('settings-save');
  expect(session.getSnapshot().columns.map(s => s.title)).toEqual([...stacks.map(s => s.title), 'Later']);
  expect(texts()).toContain('Board Settings');

  await press(`column-rename-${stacks[1].id}`);
  expect(texts()).toContain('Rename Column');
  expect(find('settings-name').text.value).toBe(stacks[1].title);
  await type('settings-name', 'Doing');
  await press('settings-save');
  expect(session.getSnapshot().columns[1].title).toBe('Doing');
  // Cancel on a column page goes back without a change.
  await press(`column-rename-${stacks[1].id}`);
  await type('settings-name', 'Nope');
  await press('settings-cancel');
  expect(session.getSnapshot().columns[1].title).toBe('Doing');
  expect(texts()).toContain('Board Settings');

  // Delete asks first and says what goes with the column.
  await press(`column-delete-${stacks[1].id}`);
  expect(alerts()).toEqual(['Delete Column “Doing”?']);
  expect(texts()).toContain('All cards in this column will also be deleted.');
  await press('deck-cancel-delete');
  expect(alerts()).toEqual([]);
  await press(`column-delete-${stacks[1].id}`);
  await press('deck-confirm');
  expect(session.getSnapshot().columns.map(s => s.id)).not.toContain(stacks[1].id);

  // Drag to reorder: the column list reports SwiftUI's gap, the session gets the final index.
  const moveColumn = jest.spyOn(session, 'moveColumn');
  const current = session.getSnapshot().columns;
  const columns = root.container.queryAll(i => i.type === 'ForEach')[0];
  await act(async () => columns.props.onMove([0], 2));
  expect(moveColumn).toHaveBeenCalledWith(current[0].id, 1);
  // The list is in edit mode so the drag handles show.
  expect(root.container.queryAll(i => i.type === 'List')[0].props.modifiers)
    .toContainEqual({ environment: 'editMode' }); // the mock keeps the first argument
});

test('board settings rename and recolour on Done, and archive and delete ask first', async () => {
  for (const action of ['archive', 'delete'] as const) {
    // Archive Board is there only for a board that syncs (it has an archive to go back to).
    const { session, close, find, texts, alerts, press, type } = await renderSettings({}, { synced: action === 'archive' });
    const { board } = session.getSnapshot();
    const update = jest.spyOn(session, 'updateBoard');
    // Cancel keeps the board as it was.
    await type('settings-name', 'Other');
    await press('settings-cancel');
    expect(update).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    close.mockClear();
    if (action === 'archive') {
      // Twelve ringed swatches and a custom colour, as on the New Tag page.
      await press('color-Red');
      expect(find('color-Red').modifiers).toContainEqual({ accessibilityLabel: 'Red, selected' });
      expect(find('settings-color').selection).toBe('#FF3B30');
      // The column pages keep the draft.
      await press('settings-add-column');
      await press('settings-cancel');
      expect(find('settings-color').selection).toBe('#FF3B30');
      await type('settings-name', 'Launch');
      await press('settings-save');
      expect(update).toHaveBeenCalledWith({ title: 'Launch', color: '#FF3B30' });
      expect(close).toHaveBeenCalledTimes(1);
      close.mockClear();
    }
    const kind = action === 'archive' ? 'Archive Board' : 'Delete Board';
    const remove = jest.spyOn(session, action === 'archive' ? 'archiveBoard' : 'deleteBoard');
    await press(action + '-board');
    expect(alerts()).toEqual([`${kind} “${session.getSnapshot().board.title}”?`]);
    if (action !== 'archive') expect(texts()).toContain('All columns and cards on this board, archived cards too, will be deleted.');
    expect(remove).not.toHaveBeenCalled();
    await press('deck-confirm');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(board).toBeDefined();
  }
});

test('a board kept only on the device offers Delete Board but no Archive Board', async () => {
  const { find } = await renderSettings();
  expect(find('archive-board')).toBeUndefined();
  expect(find('delete-board')).toBeDefined();
});

test('moving a synced board to the device hides Archive Board', async () => {
  const { workspace, session, find } = await renderSettings({}, { synced: true });
  expect(find('archive-board')).toBeDefined();
  await act(async () => workspace.store.transact(tx => setBoardLocation(tx, session.getSnapshot().board.id, null)));
  expect(find('archive-board')).toBeUndefined();
  expect(find('delete-board')).toBeDefined();
});

test('board settings edit tags on the New Tag page and never say label', async () => {
  const { root, session, find, texts, alerts, press, type } = await renderSettings();
  const label = session.getSnapshot().labels[0];
  const visible = () => [
    ...texts(),
    ...root.container.queryAll(i => typeof i.props.label === 'string').map(i => i.props.label as string),
    ...root.container.queryAll(i => typeof i.props.title === 'string').map(i => i.props.title as string),
    ...root.container.queryAll(i => Array.isArray(i.props.modifiers)).flatMap(i => i.props.modifiers)
      .flatMap((m: { accessibilityLabel?: string }) => typeof m?.accessibilityLabel === 'string' ? [m.accessibilityLabel] : []),
  ].filter(text => !text.includes(label.title));
  const noLabel = () => expect(visible().filter(text => /label/i.test(text))).toEqual([]);
  expect(root.container.queryAll(i => i.type === 'Section').map(i => i.props.title)).toContain('Tags');
  expect(find('add-label').modifiers).toContainEqual({ accessibilityLabel: 'Add Tag' });
  noLabel();

  // New Tag: the same page as from a card, a badge, the centred name and the ringed swatches.
  await press('add-label');
  expect(texts()).toContain('New Tag');
  expect(root.container.queryAll(i => typeof i.props.testID === 'string' && i.props.testID.startsWith('new-label-swatch-')))
    .toHaveLength(12);
  noLabel();
  await type('new-label-title', 'Fresh');
  await press('new-label-swatch-Purple');
  await press('create-card-label');
  expect(session.getSnapshot().labels.find(l => l.title === 'Fresh')?.color).toBe('#AF52DE');
  expect(texts()).toContain('Board Settings');

  // Edit Tag: prefilled; a taken name keeps Done disabled.
  await press(`edit-label-${label.id}`);
  expect(texts()).toContain('Edit Tag');
  expect(find('new-label-title').text.value).toBe(label.title);
  noLabel();
  await type('new-label-title', 'Fresh');
  expect(find('save-label').modifiers).toContainEqual({ disabled: true });
  await type('new-label-title', 'Renamed');
  await press('save-label');
  expect(session.getSnapshot().labels.find(l => l.id === label.id)?.title).toBe('Renamed');

  await press(`delete-label-${label.id}`);
  expect(alerts()).toEqual(['Delete Tag “Renamed”?']);
  expect(texts()).toContain('This tag will be removed from all cards.');
  await press('deck-confirm');
  expect(session.getSnapshot().labels.map(l => l.id)).not.toContain(label.id);
});

test('board settings Done compares with what the sheet opened with, not the live board', async () => {
  const { workspace, session, close, press } = await renderSettings();
  const opened = session.getSnapshot().board;
  // The board changes while the sheet is open: another device renamed it.
  await act(async () => workspace.store.transact(tx => tx.put('boards', opened.id, { ...opened, title: 'Remote' })));
  expect(session.getSnapshot().board.title).toBe('Remote');
  const update = jest.spyOn(session, 'updateBoard');
  await press('settings-save');
  expect(update).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  // A colour change keeps the live title instead of writing back the one the sheet opened with.
  await press('color-Red');
  await press('settings-save');
  expect(update.mock.calls).toEqual([[{ color: '#FF3B30' }]]);
});

// A rename alone sends no colour: normalizing would upper-case a lowercase server colour.
test('board settings rename-only Done sends the title alone', async () => {
  const { session, press, type } = await renderSettings();
  const update = jest.spyOn(session, 'updateBoard');
  await type('settings-name', 'Launch');
  await press('settings-save');
  expect(update.mock.calls).toEqual([[{ title: 'Launch' }]]);
});

/** The board's first label and second column, given surrounding spaces (and a lowercase colour) on the server. */
async function spacedSettings() {
  const settings = await renderSettings();
  const { workspace, session } = settings;
  const { labels: [label], columns: [, stack] } = session.getSnapshot();
  await act(async () => workspace.store.transact((tx) => {
    tx.put('labels', label.id, { ...label, title: ' Spaced ', color: 'ff3b30' });
    tx.put('columns', stack.id, { ...tx.get('columns', stack.id)!.data, title: ' Column ' });
  }));
  return { ...settings, label: session.getSnapshot().labels.find(l => l.id === label.id)!, stack };
}

test('a tag without a colour is as grey in Board Settings as on its cards', async () => {
  const { workspace, session, root } = await renderSettings();
  const [label] = session.getSnapshot().labels;
  await act(async () => workspace.store.transact(tx => tx.put('labels', label.id, { ...label, color: '' })));
  const row = root.container.queryAll(i => i.props.testID === `edit-label-${label.id}`)[0];
  const badge = row.queryAll(i => i.props.systemName === 'tag.fill')[0];
  expect(JSON.stringify(badge.props.modifiers)).toContain(labelColor(''));
});

// Final review 2: Edit Tag writes only what changed (byte-for-byte rule), like Board Settings.
test('edit tag: rename-only Done sends the title alone, colour-only Done the colour alone', async () => {
  const { session, press, type, label } = await spacedSettings();
  const update = jest.spyOn(session, 'updateLabel');
  await press(`edit-label-${label.id}`);
  await type('new-label-title', 'Renamed');
  await press('save-label');
  expect(update.mock.calls).toEqual([[label.id, { title: 'Renamed' }]]);
  update.mockClear();
  await press(`edit-label-${label.id}`);
  await press('new-label-swatch-Purple');
  await press('save-label');
  expect(update.mock.calls).toEqual([[label.id, { color: '#AF52DE' }]]);
});

test('edit tag: an untouched Done writes nothing, even with spaces around the title', async () => {
  const { session, press, label } = await spacedSettings();
  const update = jest.spyOn(session, 'updateLabel');
  await press(`edit-label-${label.id}`);
  await press('save-label');
  expect(update).not.toHaveBeenCalled();
});

// Final review 9: Rename Column compares trimmed on both sides.
test('rename column: an untouched Done writes nothing, even with spaces around the title', async () => {
  const { session, press, type, stack } = await spacedSettings();
  const rename = jest.spyOn(session, 'renameColumn');
  await press(`column-rename-${stack.id}`);
  await press('settings-save');
  await press(`column-rename-${stack.id}`);
  await type('settings-name', 'Column  ');
  await press('settings-save');
  expect(rename).not.toHaveBeenCalled();
  expect(session.getSnapshot().columns[1].title).toBe(' Column ');
  await press(`column-rename-${stack.id}`);
  await type('settings-name', 'Later');
  await press('settings-save');
  expect(rename.mock.calls).toEqual([[stack.id, 'Later']]);
});
