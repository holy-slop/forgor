import { act } from 'react';
import { createRoot } from 'test-renderer';

import type { DragMove } from '../../../../modules/native-drag';
import { deleteCard, deleteColumn } from '../../../data/store/boards';
import type { EditableTitleProps } from '../../tasks/EditableTitle';
import { DeckBoardScreen } from '../DeckBoardScreen';
import { launchPlan } from './helpers/launch';

/** Dragging cards on a board, in List view and in Columns, and which column is selected after a drop. */

jest.mock('../../../../modules/native-drag');
jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn() }));
jest.mock('../../tasks/EditableTitle', () => ({
  EditableTitle: (props: EditableTitleProps) => jest.requireActual('react').createElement('EditableTitle', props),
}));
jest.mock('../../tasks/TaskRowControls', () => ({ CompletionCircle: 'Circle', InfoButton: 'InfoButton' }));
jest.mock('../BoardSettings', () => ({ BoardSettings: 'BoardSettings' }));
jest.mock('react-native', () => ({
  useWindowDimensions: () => ({ width: 402, fontScale: 1 }), PlatformColor: (name: string) => 'platform:' + name,
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => key === 'scrollPosition' ? (state: object, options: object) => ({ scrollPosition: { state, ...options } })
    : key === 'shapes'
    ? { rectangle: () => 'rectangle', circle: () => 'circle', roundedRectangle: () => 'roundedRectangle' }
    : key === 'Animation' ? { easeOut: (value: unknown) => ({ easeOut: value }) }
    : (value: unknown = true) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => new Proxy({
  Alert: Object.assign(() => null, { Trigger: 'Trigger', Actions: 'Actions', Message: 'Message' }),
  Toolbar: Object.assign(({ children }: React.PropsWithChildren) => children, { Content: 'Content' }),
  SwipeActions: Object.assign((props: object) => jest.requireActual('react').createElement('SwipeActions', props),
    { Actions: 'Actions' }),
  useNativeState: (initial: string) => jest.requireActual('react').useState(() => {
    const state = { value: initial, set(next: string) { state.value = next; } };
    return state;
  })[0],
}, { get: (obj, key) => Reflect.get(obj, key) ?? key }));

type Root = ReturnType<typeof createRoot>;
type Node = ReturnType<Root['container']['queryAll']>[number];
const mounted = new Set<Root>();
afterEach(async () => {
  for (const root of mounted) await act(async () => root.unmount());
  mounted.clear();
  jest.useRealTimers();
});

const modifier = (node: Node, name: string) => node.props.modifiers?.find((m: object) => name in m)?.[name];

/** The Launch Plan with a fourth, empty column, open on To do. */
async function setup(view: 'list' | 'columns', options: Parameters<typeof launchPlan>[0] = {}) {
  const plan = await launchPlan();
  const { session, meta, workspace, board } = plan;
  const columns = { ...plan.columns, empty: session.createColumn('Empty') };
  if (options.doneColumn) workspace.store.transact(tx =>
    tx.put('columns', columns.done, { ...tx.get('columns', columns.done)!.data, isDoneColumn: true }));
  if (options.readOnly) workspace.store.transact(tx =>
    tx.put('boards', board, { ...tx.get('boards', board)!.data, canEdit: false }));
  await meta.setBoardPrefs(session.boardId, { view, currentColumnId: columns.todo });
  const root = createRoot();
  mounted.add(root);
  const render = (active = true) => act(async () => root.render(
    <DeckBoardScreen session={session} meta={meta} onOpen={jest.fn()} active={active} />));
  await render();
  const all = (test: (node: Node) => boolean) => root.container.queryAll(test);
  const find = (id: string) => all(i => i.props.testID === id && typeof i.type === 'string')[0]?.props;
  const press = (id: string) => act(async () => find(id).onPress());
  const containers = () => all(i => !!modifier(i, 'dragContainer'));
  const drag = (): { onMove(move: DragMove): void; nesting?: boolean; enabled: boolean } =>
    modifier(containers()[0], 'dragContainer');
  const drop = (move: DragMove, onMove = drag().onMove) => act(async () => onMove(move));
  const pager = () => all(i => i.type === 'ScrollView' && i.props.axes === 'horizontal')[0];
  const position = () => modifier(pager(), 'scrollPosition');
  /** SwiftUI's scroll phase, with the page on screen. */
  const phase = (name: string, page = 0) => act(async () =>
    modifier(pager(), 'onScrollPhaseChange')(name, { contentOffsetX: page * 402, containerWidth: 402 }));
  const editors = () => all(i => i.type === 'EditableTitle').map(i => i.props as EditableTitleProps);
  /** Where + adds a card, so the selected column. */
  const selected = () => modifier(all(i => i.props.testID === 'add-card')[0], 'accessibilityLabel').replace('New card in ', '');
  const remembered = async () => (await meta.getBoardPrefs(session.boardId))?.currentColumnId;
  const moves = jest.spyOn(session, 'moveCard');
  return {
    ...plan, columns, root, render, all, find, press, containers, drag, drop, pager, position, phase, editors, selected, remembered, moves,
  };
}
type Screen = Awaited<ReturnType<typeof setup>>;

describe.each(['list', 'columns'] as const)('a drop in the %s view', view => {
  test('puts a card into an empty column', async () => {
    const { cards, columns, drop, moves, session } = await setup(view);
    await drop({ id: cards.tshirts, collection: columns.empty });
    expect(moves.mock.calls).toEqual([[cards.tshirts, columns.empty, 0]]);
    expect(session.cardsOf(columns.empty).map(c => c.id)).toEqual([cards.tshirts]);
  });

  test('puts a card before another, in its own column and in a later one', async () => {
    const { cards, columns, drop, session } = await setup(view);
    await drop({ id: cards.announcement, collection: columns.todo, before: cards.roadmap });
    expect(session.cardsOf(columns.todo).map(c => c.id))
      .toEqual([cards.tshirts, cards.photographer, cards.announcement, cards.roadmap]);
    await drop({ id: cards.announcement, collection: columns.doing, before: cards.analytics });
    expect(session.cardsOf(columns.doing).map(c => c.id)).toEqual([cards.pricing, cards.announcement, cards.analytics]);
  });

  test('into the done column marks the card done, as Move to… does', async () => {
    const { cards, columns, drop, session, all } = await setup(view, { doneColumn: true });
    await act(async () => session.moveCardToColumnEnd(cards.pricing, columns.done));
    await drop({ id: cards.announcement, collection: columns.done });
    const circle = (id: string) => all(i => i.type === 'Circle' && i.props.uid === 'card-' + id)[0].props;
    expect(circle(cards.announcement).completed).toBe(true);
    const { done, columnId } = session.card(cards.announcement)!;
    expect({ done, columnId }).toEqual({ done: session.card(cards.pricing)!.done, columnId: columns.done });
  });

  test('in place writes nothing', async () => {
    const { cards, columns, drop, moves } = await setup(view);
    await drop({ id: cards.tshirts, collection: columns.todo, before: cards.photographer });
    await drop({ id: cards.roadmap, collection: columns.todo });
    expect(moves).not.toHaveBeenCalled();
  });

  test.each(['card', 'column', 'next card'] as const)('moves nothing once a sync removed the %s', async gone => {
    const { cards, columns, drag, drop, moves, workspace } = await setup(view);
    const { onMove } = drag();
    await act(async () => workspace.store.transact(tx => {
      if (gone === 'card') deleteCard(tx, cards.tshirts);
      else if (gone === 'column') deleteColumn(tx, columns.doing);
      else deleteCard(tx, cards.analytics);
    }));
    const move = { id: cards.tshirts, collection: columns.doing, before: cards.analytics };
    await drop(move, onMove); // from before the sync arrived
    await drop(move);
    expect(moves).not.toHaveBeenCalled();
  });
});

describe('where a card can be dropped', () => {
  const zones = (nodes: Node[]) => nodes.map(i => modifier(i, 'dropZone')).filter(Boolean);

  test('List view: on every title and every "No cards" row, in one container around all columns', async () => {
    const { columns, all, containers, find, press } = await setup('list');
    const ids = [columns.todo, columns.doing, columns.done, columns.empty];
    const texts = all(i => i.type === 'Text');
    expect(zones(texts.filter(i => ['To do', 'In progress', 'Done', 'Empty'].includes(i.props.children)))).toEqual(ids);
    expect(zones(texts.filter(i => i.props.children === 'No cards'))).toEqual([columns.empty]);
    // The card lands where that row is, not below it.
    const placeholders = texts.filter(i => i.props.modifiers?.some((m: object) => 'placeholder' in m));
    expect(placeholders.map(i => i.props.children)).toEqual(['No cards']);
    expect(containers().map(i => i.type)).toEqual(['List']);
    expect(containers()[0].queryAll(i => i.type === 'DragRows').map(i => i.props.collection)).toEqual(ids);
    // Always there, on or off.
    await press('add-card');
    expect(find('add-card')).toBeUndefined();
    expect(containers()).toHaveLength(1);
  });

  test('Columns: on every whole page, in one container around all of them', async () => {
    const { columns, all, pager, containers } = await setup('columns');
    const ids = [columns.todo, columns.doing, columns.done, columns.empty];
    expect(zones(all(() => true))).toEqual(ids);
    expect(containers()).toEqual([pager()]);
    const pages = pager().queryAll(i => !!modifier(i, 'dropZone'));
    expect(pages.map(i => i.parent!.props.modifiers.find((m: object) => 'id' in m).id)).toEqual(ids);
    expect(pages.map(i => i.queryAll(j => j.type === 'DragRows').map(j => j.props.collection))).toEqual(ids.map(id => [id]));
  });
});

describe('Columns: titles', () => {
  test('every page has its own title above its cards, Jump stays outside the pages', async () => {
    const { all, pager } = await setup('columns');
    const pages = pager().queryAll(i => !!modifier(i, 'dropZone'));
    const titles = pages.map(page => {
      const [row, list] = page.children as Node[];
      expect(list.type).toBe('List');
      const [title] = row.queryAll(i => i.type === 'Text');
      expect(title.props.modifiers).toEqual(expect.arrayContaining([
        { font: { textStyle: 'title2', weight: 'bold' } }, { foregroundStyle: '#0082C9' }, { lineLimit: 2 },
      ]));
      // It leaves room for Jump.
      expect(row.queryAll(i => i.type === 'Image').map(i => [i.props.systemName, i.props.size, modifier(i, 'hidden')]))
        .toEqual([['rectangle.stack', 22, true]]);
      return title.props.children;
    });
    expect(titles).toEqual(['To do', 'In progress', 'Done', 'Empty']);
    expect(pager().queryAll(i => i.props.testID === 'jump-menu')).toHaveLength(0);
    expect(all(i => i.props.testID === 'jump-menu')).toHaveLength(1);
  });

  test('no title is seen or spoken twice', async () => {
    const { all } = await setup('columns');
    const visible = all(i => i.type === 'Text' && i.props.children === 'To do').filter(i => {
      for (let node: Node | null = i; node; node = node.parent) if (modifier(node, 'hidden')) return false;
      return true;
    });
    expect(visible).toHaveLength(1);
  });
});

describe('dragging is on only where a drop has a clear place', () => {
  const type = (s: Screen, text: string) => act(async () => s.find('list-search-field').onTextChange(text));
  const settings = (s: Screen) => s.all(i => i.type === 'BoardSettings')[0].props;

  describe.each(['list', 'columns'] as const)('%s view', view => {
    test.each<[string, (s: Screen) => Promise<unknown>, (s: Screen) => Promise<unknown>]>([
      ['with a card entry open',
        s => s.press('add-card'),
        s => act(async () => { const [field] = s.editors(); field.onSubmitTitle(field.uid, ''); })],
      ['while a title is edited',
        s => s.press('card-title-' + s.cards.tshirts),
        s => act(async () => { const [field] = s.editors(); field.onBlurTitle(field.uid, field.initialTitle); })],
      ['with an empty search open', s => s.press('board-search'), s => s.press('list-search-cancel')],
      ['with a search typed',
        async s => { await s.press('board-search'); await type(s, 'pricing'); },
        s => s.press('list-search-cancel')],
      ['with Board Settings open', s => s.press('board-settings'), s => act(async () => settings(s).onClose())],
      ['with the card sheet open', s => s.render(false), s => s.render(true)],
    ])('off %s', async (_, enter, leave) => {
      const s = await setup(view);
      expect(s.drag().enabled).toBe(true);
      await enter(s);
      expect(s.drag().enabled).toBe(false);
      await leave(s);
      expect(s.drag().enabled).toBe(true);
    });

    test('off on a board that is read-only, or that a sync removed', async () => {
      expect((await setup(view, { readOnly: true })).drag().enabled).toBe(false);
      const s = await setup(view);
      await act(async () => s.session.deleteBoard());
      expect(s.containers().map(i => modifier(i, 'dragContainer').enabled)).not.toContain(true);
    });
  });

  test('off with Move to… open', async () => {
    const s = await setup('list');
    await s.press('move-' + s.cards.tshirts);
    expect(s.drag().enabled).toBe(false);
    await s.press('deck-close');
    expect(s.drag().enabled).toBe(true);
  });
});

// The add-on turned the pages and left the drop's column on screen; SwiftUI's position doesn't know.
describe('the column selected after a drop', () => {
  async function dropped(view: 'list' | 'columns' = 'columns', to: 'doing' | 'todo' = 'doing') {
    const s = await setup(view);
    jest.useFakeTimers();
    await s.drop({ id: s.cards.tshirts, collection: s.columns[to] });
    const wait = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
    return { ...s, wait };
  }

  test('is the card\'s, once the page has stopped turning', async () => {
    const { wait, selected, position, columns, remembered } = await dropped();
    await wait(490);
    expect(selected()).toBe('To do');
    expect(position().state.value).toBe(columns.todo);
    await wait(10);
    expect(selected()).toBe('In progress');
    expect(position().state.value).toBe(columns.doing);
    expect(await remembered()).toBe(columns.doing);
  });

  test('is the one on screen also when nothing could move there', async () => {
    const s = await setup('columns');
    jest.useFakeTimers();
    await s.drop({ id: 'gone', collection: s.columns.done });
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(s.moves).not.toHaveBeenCalled();
    expect(s.selected()).toBe('Done');
  });

  test('stays as it is after a drop in the selected column, and in List view', async () => {
    const columns = await dropped('columns', 'todo');
    await columns.wait(1000);
    expect(columns.selected()).toBe('To do');
    jest.useRealTimers();
    const list = await dropped('list');
    await list.wait(1000);
    expect(await list.remembered()).toBe(list.columns.todo);
  });

  test('is where a swipe or Jump went meanwhile', async () => {
    const swipe = await dropped();
    await act(async () => swipe.position().onChange(swipe.columns.done));
    await swipe.wait(1000);
    expect(swipe.selected()).toBe('Done');
    jest.useRealTimers();
    const jump = await dropped();
    await jump.press('jump-' + jump.columns.empty);
    await jump.wait(1000);
    expect(jump.selected()).toBe('Empty');
    expect(jump.position().state.value).toBe(jump.columns.empty);
  });

  test('is where a swipe ended that SwiftUI didn\'t report: back at the old column, or not away at all', async () => {
    const back = await dropped();
    await back.phase('interacting', 1);
    await back.wait(1000);
    expect(back.selected()).toBe('To do');
    await back.phase('idle', 0);
    await back.wait(1000);
    expect(back.selected()).toBe('To do');
    jest.useRealTimers();
    const stayed = await dropped();
    await stayed.phase('interacting', 1);
    await stayed.phase('idle', 1);
    expect(stayed.selected()).toBe('In progress');
    expect(stayed.position().state.value).toBe(stayed.columns.doing);
  });

  test('a page that comes to rest without a swipe selects nothing early', async () => {
    const { phase, selected, wait } = await dropped();
    await phase('idle', 1);
    expect(selected()).toBe('To do');
    await wait(500);
    expect(selected()).toBe('In progress');
    await phase('interacting', 1);
    await phase('idle', 1);
    expect(selected()).toBe('In progress');
  });

  test('Jump back to the old column first tells SwiftUI where it is, or it would not scroll', async () => {
    const { press, position, columns, wait, selected } = await dropped();
    await press('jump-' + columns.todo);
    expect(position().state.value).toBe(columns.doing);
    await wait(500);
    expect(position().state.value).toBe(columns.todo);
    expect(selected()).toBe('To do');
  });

  test('is that of the last drop', async () => {
    const { drop, cards, columns, wait, selected } = await dropped();
    await wait(300);
    await drop({ id: cards.tshirts, collection: columns.done });
    await wait(300);
    expect(selected()).toBe('To do');
    await wait(200);
    expect(selected()).toBe('Done');
    await drop({ id: cards.tshirts, collection: columns.doing });
    await drop({ id: cards.tshirts, collection: columns.done });
    await wait(1000);
    expect(selected()).toBe('Done');
  });

  test('stays as it is if the card\'s column goes away', async () => {
    const { session, columns, wait, selected } = await dropped();
    await act(async () => session.deleteColumn(columns.doing));
    await wait(1000);
    expect(selected()).toBe('To do');
  });

  test('is remembered at once when the view is switched, and nothing happens after leaving the board', async () => {
    const list = await dropped();
    await act(async () => list.find('view-switch').onSelectionChange('list'));
    expect(await list.remembered()).toBe(list.columns.doing);
    await act(async () => list.find('view-switch').onSelectionChange('columns'));
    expect(list.selected()).toBe('In progress');
    jest.useRealTimers();
    const left = await dropped();
    await act(async () => left.root.unmount());
    mounted.delete(left.root);
    // What the late selection would do first.
    const reads = jest.spyOn(left.session, 'getSnapshot');
    await left.wait(1000);
    expect(reads).not.toHaveBeenCalled();
    expect(await left.remembered()).toBe(left.columns.todo);
  });

  test('+ adds to the column on screen, and its entry stays open', async () => {
    const { press, editors, wait, session, columns, position } = await dropped();
    await press('add-card');
    const [field] = editors();
    expect(field.label).toBe('New card title in In progress');
    await act(async () => { field.onFocusTitle(field.uid); });
    await wait(1000);
    expect(position().state.value).toBe(columns.doing);
    expect(editors().map(e => e.uid)).toEqual([field.uid]);
    await act(async () => field.onSubmitTitle(field.uid, 'Typed'));
    expect(session.cardsOf(columns.doing).at(-1)!.title).toBe('Typed');
  });
});
