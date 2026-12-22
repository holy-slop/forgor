import { act } from 'react';
import { createRoot } from 'test-renderer';
import { DeckBoardController } from '../../../data/deck';
import { createDemoDeckStore } from '../../../data/demo/deckBoard';
import { PageDots } from '../DeckBoardScreen';
import { BoardSheet, type Panel } from '../BoardSheet';
import { useDeckNotices } from '../useDeckNotices';
import { NEXT_NOTICE_DELAY_MS } from '../../../ui/components/NoticeAlert';
import { Cards } from '../Cards';
import { CardDetailsSheet } from '../CardDetailsSheet';
import { NewLabelSheet } from '../CardLabels';
import { shortPreview } from '../preview';

jest.mock('../../tasks/TaskRowControls', () => ({ CompletionCircle: 'Circle' }));
jest.mock('../CardEntry', () => ({}));
jest.mock('../CardDescriptionField', () => ({ CardDescriptionField: 'CardDescriptionField' }));
let mockFontScale = 1;
jest.mock('react-native', () => ({ useWindowDimensions: () => ({ fontScale: mockFontScale }) }));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => key === 'shapes' ? { rectangle: () => 'rectangle', circle: () => 'circle' } : (value: unknown) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => new Proxy({
  ConfirmationDialog: Object.assign(({ children }: React.PropsWithChildren) => children,
    { Trigger: 'Trigger', Actions: 'Actions', Message: 'Message' }),
  Alert: Object.assign(({ isPresented, title, children }: any) =>
    isPresented ? jest.requireActual('react').createElement('Alert', { title }, children) : null,
    { Trigger: 'Trigger', Actions: 'Actions', Message: 'Message' }),
  List: Object.assign(({ children }: React.PropsWithChildren) => children, { ForEach: ({ data, children }: any) => children({ item: data[0] }) }),
  Toolbar: Object.assign(({ children }: React.PropsWithChildren) => children, { Content: 'Content' }),
  ContextMenu: Object.assign(({ children }: React.PropsWithChildren) => children, { Trigger: 'Trigger', Items: 'Items' }),
  SwipeActions: Object.assign(({ children }: React.PropsWithChildren) => children, { Actions: 'Actions' }),
  useNativeState: (value: string) => ({ value }),
}, { get: (obj, key) => Reflect.get(obj, key) ?? key }));

async function setup() {
  const api = createDemoDeckStore();
  const controller = new DeckBoardController(api, (await api.listBoards())[0]);
  await controller.refresh();
  return controller;
}

test('fallback strips Markdown before shortening at a whole word', () => {
  const source = '*old*\n1. [pricing page](url)\n> next';
  expect(shortPreview(source, 18)).toBe('old pricing page…');
  expect(shortPreview(source, 30)).toBe('old pricing page next');
});

test.each([true, false])('board preview and spoken count with columns=%s', async columns => {
  const controller = await setup();
  const stack = controller.getSnapshot().stacks[0];
  const root = createRoot();
  const actions = { controller, accent: 'blue', open: jest.fn(), move: jest.fn(), refresh: jest.fn() };
  for (const commentsCount of [1, 2]) {
    const card = { ...stack.cards[0], description: '**Summary**', commentsCount, duedate: null };
    await act(async () => root.render(<Cards actions={actions} stack={{ ...stack, cards: [card] }}
      columns={columns} close={jest.fn()} />));
    const find = (key: string, value: string) => root.container.queryAll(i => i.props[key] === value)[0].props;
    expect(find('children', 'Summary').modifiers).toContainEqual({ font: { textStyle: 'subheadline' } });
    expect(find('children', 'Summary').modifiers).toContainEqual({ lineLimit: 2 });
    expect(find('testID', 'open-card-' + card.id).modifiers).toContainEqual({
      accessibilityLabel: expect.stringContaining(commentsCount === 1 ? '1 comment,' : '2 comments,'),
    });
  }
  await act(async () => root.unmount());
});

test('New Label is prefilled with the typed name and creates the label', async () => {
  const controller = await setup();
  const created = jest.fn();
  const close = jest.fn();
  const root = createRoot();
  await act(async () => root.render(<NewLabelSheet name="Fresh" controller={controller} onCreated={created}
    onClose={close} alert={null} />));
  const find = (id: string) => root.container.queryAll(i => i.props.testID === id)[0].props;
  expect(find('new-label-title').text.value).toBe('Fresh');
  await act(async () => find('create-card-label').onPress());
  const label = controller.getSnapshot().board.labels.find(l => l.title === 'Fresh')!;
  expect(created).toHaveBeenCalledTimes(1);
  expect(controller.resolveId(created.mock.calls[0][0])).toBe(label.id);
  expect(close).toHaveBeenCalled();
  await act(async () => root.unmount());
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

test.each([3, 4, 5, 11, 13])('wide board visibly and audibly identifies page %i', async page => {
  const root = createRoot();
  await act(async () => root.render(<PageDots count={12} current={page - 1} />));
  const position = page === 13 ? 'New Column' : page + ' of 12';
  expect(root.container.queryAll(i => i.props.children === position)).toHaveLength(1);
  expect(root.container.queryAll(i => i.type === 'HStack')[0].props.modifiers)
    .toContainEqual({ accessibilityLabel: page === 13 ? position : 'Page ' + position });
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

test('six columns and an add page retain five sliding dots', async () => {
  const root = createRoot();
  for (const [current, text] of [[5, '6 of 6'], [6, 'New Column']] as const) {
    await act(async () => root.render(<PageDots count={6} current={current} />));
    expect(root.container.queryAll(i => i.props.children === text)).toHaveLength(1);
    expect(root.container.queryAll(i => i.type === 'Image')).toHaveLength(5);
  }
  await act(async () => root.unmount());
});

test('label changes return to the manager and each deletion describes its consequences', async () => {
  const controller = await setup();
  const { board, stacks } = controller.getSnapshot();
  const label = board.labels[0];
  const actions = { controller, accent: '#007AFF', open: jest.fn(), move: jest.fn(), refresh: jest.fn() };
  const show = jest.fn();
  const root = createRoot();
  const render = (panel: Panel) => act(async () => root.render(
    <BoardSheet panel={panel} actions={actions} show={show} select={jest.fn()} />));
  const find = (id: string) => root.container.queryAll(i => i.props.testID === id)[0].props;
  await render({ kind: 'Add Label' });
  find('deck-title').text.value = 'New';
  await act(async () => find('deck-save').onPress());
  expect(show).toHaveBeenLastCalledWith({ kind: 'Labels' });
  show.mockClear();
  await render({ kind: 'Edit Label', label });
  find('deck-title').text.value = 'Edited';
  await act(async () => find('deck-save').onPress());
  expect(show).toHaveBeenLastCalledWith({ kind: 'Labels' });
  show.mockClear();
  for (const [panel, message] of [
    [{ kind: 'Delete Board' }, 'All columns and cards on this board will be deleted.'],
    [{ kind: 'Delete Column', stack: stacks[0] }, 'All cards in this column will also be deleted.'],
    [{ kind: 'Delete Label', label }, 'This label will be removed from all cards.'],
  ] as const) {
    await render(panel);
    const name = 'label' in panel ? label.title : 'stack' in panel ? stacks[0].title : board.title;
    expect(root.container.queryAll(i => i.props.title === `${panel.kind} “${name}”?`)).toHaveLength(1);
    expect(root.container.queryAll(i => i.props.children === message)).toHaveLength(1);
    expect(find('deck-confirm').role).toBe('destructive');
    expect(find('deck-cancel-delete').role).toBe('cancel');
  }
  await act(async () => find('deck-confirm').onPress());
  expect(show).toHaveBeenLastCalledWith({ kind: 'Labels' });
  await render({ kind: 'Reorder Columns' });
  expect(find('finish-reorder-columns').label).toBe('Done');
  await render({ kind: 'Rename/Recolour' });
  expect(root.container.queryAll(i => i.props.testID?.startsWith('color-'))).toHaveLength(12);
  expect(find('custom-color').selection).toBeDefined();
  await act(async () => root.unmount());
});

test('Deck queues batched controller and local notices without clearing a later event', async () => {
  const controller = await setup();
  const label = controller.getSnapshot().board.labels[0];
  const root = createRoot();
  let notify!: (value: string) => void;
  function Screen() {
    const queue = useDeckNotices(controller);
    notify = queue.notify;
    return queue.alert;
  }
  jest.useFakeTimers();
  try {
    await act(async () => root.render(<Screen />));
    await act(async () => controller.recoverTitle('draft'));
    const first = controller.getSnapshot().notice;
    await act(async () => {
      notify('local');
      controller.createLabel(label.title, label.color);
      controller.createLabel(label.title, label.color);
      notify('local');
    });
    const last = controller.getSnapshot().notice;
    expect(last).not.toBe(first);
    for (const [index, message] of [first, 'local', last, last, 'local'].entries()) {
      expect(root.container.queryAll(i => i.props.children === message)).toHaveLength(1);
      const ok = root.container.queryAll(i => i.props.testID === 'notice-ok')[0].props.onPress;
      await act(async () => { ok(); ok(); });
      expect(controller.getSnapshot().notice).toBe(index < 3 ? last : undefined);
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
  const controller = await setup();
  const id = controller.getSnapshot().stacks[0].cards[0].id;
  const root = createRoot();
  try {
    await act(async () => root.render(<CardDetailsSheet controller={controller} cardId={id} onClose={jest.fn()} />));
    const field = (id: string) => root.container.queryAll(i => i.props.testID === id)[0].props;
    const title = field('card-title');
    const composer = field('add-comment-field');
    const limits = (props: typeof title) => props.modifiers.filter((m: object) => 'lineLimit' in m);
    expect({
      axis: title.axis ?? 'horizontal', titleLimits: limits(title),
      placeholder: composer.placeholder, commentLimits: limits(composer),
    }).toEqual(scale === 1 ? {
      axis: 'horizontal', titleLimits: [], placeholder: 'Add a comment', commentLimits: [],
    } : {
      axis: 'vertical', titleLimits: [{ lineLimit: undefined }], placeholder: 'Comment', commentLimits: [{ lineLimit: 4 }],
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
