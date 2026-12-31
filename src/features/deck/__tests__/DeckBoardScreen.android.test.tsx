import { act } from 'react';
import { AppState } from 'react-native';
import { createRoot } from 'test-renderer';

import type { TitleEvent } from '../../../../modules/forgor-compose';
import { androidTree } from '../../../__tests__/helpers/androidTree';
import { NavigationContext } from '../../../ui/navigation';
import * as board from '../board';
import { DeckBoardScreen } from '../DeckBoardScreen';
import { launchPlan } from './helpers/launch';

/** The board screen in Compose, over the real store: both views, dragging, swiping, typing, the sheets and Back. */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');
/** A jump goes on until `arrive`. */
let arrive = () => {};
const mockPager = {
  animateScrollToPage: jest.fn((_page: number) => new Promise<void>(resolve => { arrive = resolve; })),
  scrollToPage: jest.fn(async (_page: number) => {}),
};
jest.mock('@expo/ui/jetpack-compose', () => {
  const { useImperativeHandle, createElement } = jest.requireActual('react');
  return {
    ...jest.requireActual('@expo/ui/jetpack-compose'),
    HorizontalPager: ({ ref, ...props }: any) => {
      useImperativeHandle(ref, () => mockPager, []);
      return createElement('HorizontalPager', props);
    },
  };
});

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
let fx: Awaited<ReturnType<typeof launchPlan>>;
const goBack = jest.fn();
const onOpen = jest.fn();
const deleteBoard = jest.fn();

async function show(options: Parameters<typeof launchPlan>[0] = {}, view: 'list' | 'columns' = 'list', prepare?: () => void) {
  fx = await launchPlan(options);
  await fx.meta.setBoardPrefs(fx.board, { view });
  prepare?.();
  root = createRoot();
  screen = androidTree(root);
  await act(async () => root.render(
    <NavigationContext.Provider value={goBack}>
      <DeckBoardScreen session={fx.session} meta={fx.meta} onOpen={onOpen} active deleteBoard={deleteBoard} />
    </NavigationContext.Provider>,
  ));
}
afterEach(async () => {
  await act(async () => root.unmount());
  jest.restoreAllMocks();
  jest.useRealTimers();
  [goBack, onOpen, deleteBoard, mockPager.animateScrollToPage, mockPager.scrollToPage].forEach(mock => mock.mockClear());
});

const lists = () => screen.all('ReorderableList').map(l => l.props);
/** The scrolling list: the whole List view, or one page. */
const list = (page = 0) => lists()[page];
const keys = (page = 0): string[] => list(page).data.map(list(page).keyExtractor);
const at = (key: string, page = 0) => {
  const index = keys(page).indexOf(key);
  if (index < 0) throw new Error(`no row ${key} in ${keys(page)}`);
  return index;
};
const titles = (column: string) => fx.session.cardsOf(column).map(c => c.title);
const swipes = (id: string) => screen.all('SwipeAction').filter(a => a.props.testID.endsWith('-' + id))
  .map(({ props: { side, label } }) => `${side} ${label}`);
const swipe = (testID: string) => act(async () => screen.all('SwipeAction').find(a => a.props.testID === testID)!.props.onPress());
const change = (run: (tx: any) => void) => act(async () => { fx.workspace.store.transact(run); });
/** As a sync does it. */
const removeCard = (id: string) => change(tx => tx.remove('cards', id));
const setReadOnly = () => change(tx => tx.put('boards', fx.board, { ...tx.get('boards', fx.board).data, canEdit: false, canManage: false }));

const fields = () => screen.all('TitleField');
const field = () => fields()[0].props;
let count = 0;
beforeEach(() => { count = 0; });
const send = (kind: TitleEvent['kind'], text = '', more: Partial<TitleEvent> = {}) => act(async () => {
  const { move, line, uid, onTitle } = field();
  onTitle({ n: ++count, move, line, kind, row: uid, text, to: null, ...more });
});
const edit = async (id: string) => {
  await screen.press('card-title-' + id);
  await send('focus', fx.session.card(id)!.title);
};
function watchApp() {
  const listeners: [string, (state?: string) => void][] = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, listener: () => void) => {
    const entry: [string, () => void] = [type, listener];
    listeners.push(entry);
    return { remove: () => { listeners.splice(listeners.indexOf(entry), 1); } };
  }) as any);
  const tell = (type: string, state?: string) => act(async () => [...listeners].forEach(([t, listener]) => t === type && listener(state)));
  return { loseFocus: () => tell('blur'), change: (state: string) => tell('change', state) };
}

describe('dragging in List view', () => {
  test("a drop inside the second column passes that column's own indexes to dropIndex", async () => {
    await show();
    const dropIndex = jest.spyOn(board, 'dropIndex');
    const { pricing, analytics } = fx.cards;
    await act(async () => {
      list().onMove(at(pricing), at(analytics) + 1);
      // Before it returns: otherwise the row would snap back.
      expect(titles(fx.columns.doing)).toEqual(['Set up analytics', 'Review the pricing page']);
    });
    expect(dropIndex).toHaveBeenCalledWith(0, 2);
    expect(titles(fx.columns.todo)).toHaveLength(4);
  });

  test('a drop where the card was changes nothing', async () => {
    await show();
    const move = jest.spyOn(fx.session, 'moveCard');
    await act(async () => list().onMove(at(fx.cards.analytics), at(fx.cards.analytics) + 1));
    expect(move).not.toHaveBeenCalled();
  });

  test('cards stay in their column; headings and what is around them never move', async () => {
    await show();
    const { data, sectionOf, isDraggable } = list();
    const inColumn = data.filter((item: any) => sectionOf(item) !== undefined && isDraggable(item));
    expect(inColumn.map(list().keyExtractor).sort()).toEqual(Object.values(fx.cards).sort());
    expect(sectionOf(data[at(fx.cards.pricing)])).toBe(fx.columns.doing);
    expect(sectionOf(data[at(fx.cards.pricing) - 1])).toBeUndefined();
    expect(sectionOf(data[0])).toBeUndefined();
  });

  test('a new card is no draggable row, and nothing is dragged while a title is edited', async () => {
    await show();
    await screen.press('add-card');
    const { data, isDraggable, editing } = list();
    expect(isDraggable(data[at(editing)])).toBe(false);
    expect(list().onMove).toBeUndefined();
  });

  test('nothing is dragged while a search narrows the cards', async () => {
    await show();
    await screen.press('board-search');
    await screen.type('list-search-field', 'page');
    expect(list().onMove).toBeUndefined();
    expect(keys().filter(key => Object.values(fx.cards).includes(key))).toEqual([fx.cards.announcement, fx.cards.pricing]);
  });
});

describe('swiping in List view', () => {
  test('without a done column: Mark Done and Move to…, Delete and Archive', async () => {
    await show({ synced: true });
    expect(swipes(fx.cards.announcement)).toEqual(['start Mark Done', 'start Move to…', 'end Delete', 'end Archive']);
    expect(swipes(fx.cards.venue)).toEqual(['start Mark Not Done', 'start Move to…', 'end Delete', 'end Archive']);
    // One turns into the other under the finger: with the same id it would take the running swipe over.
    const id = (card: string) => screen.all('SwipeAction').find(a => a.props.testID === 'done-' + card)!.props.id;
    expect(id(fx.cards.announcement)).not.toBe(id(fx.cards.venue));
    await swipe('done-' + fx.cards.announcement);
    expect(fx.session.card(fx.cards.announcement)!.done).not.toBeNull();
    await swipe('done-' + fx.cards.venue);
    expect(fx.session.card(fx.cards.venue)!.done).toBeNull();
  });

  test('with a done column no Mark Done, and no Archive on a board on this device', async () => {
    await show({ doneColumn: true });
    expect(swipes(fx.cards.announcement)).toEqual(['start Move to…', 'end Delete']);
  });

  test('a full swipe is only there at the end; it asks, and Cancel keeps the card', async () => {
    await show({ synced: true });
    const { announcement } = fx.cards;
    const rows = screen.all('SwipeRow').map(row => row.props);
    expect(rows).toHaveLength(7);
    expect(rows.every(row => row.endFullSwipe && !row.startFullSwipe)).toBe(true);
    // It runs the first action, which is Delete.
    await swipe('delete-' + announcement);
    expect(screen.texts()).toContain('Delete card?');
    await screen.press('cancel-remove-card');
    expect(fx.session.card(announcement)).toBeDefined();
    await swipe('delete-' + announcement);
    await screen.press('confirm-remove-card');
    expect(fx.session.card(announcement)).toBeUndefined();
    await swipe('archive-' + fx.cards.roadmap);
    await screen.press('confirm-remove-card');
    expect(titles(fx.columns.todo)).toEqual(['Order team T-shirts', 'Book a photographer']);
  });

  test('Move to… offers the other columns and puts the card at the end of one', async () => {
    await show();
    await swipe('move-' + fx.cards.announcement);
    expect(screen.has('move-to-' + fx.columns.todo)).toBe(false);
    await screen.press('move-to-' + fx.columns.doing);
    expect(titles(fx.columns.doing).at(-1)).toBe('Draft the announcement');
    expect(screen.all('Sheet')).toHaveLength(0);
  });

  test('the title being typed is stored before a swipe action asks', async () => {
    await show();
    await edit(fx.cards.analytics);
    await send('text', 'Set up stats');
    await swipe('delete-' + fx.cards.roadmap);
    expect(fx.session.card(fx.cards.analytics)!.title).toBe('Set up stats');
    expect(fields()).toHaveLength(0);
  });
});

describe('the circle', () => {
  test('sets the done flag, and with a done column moves the card there', async () => {
    await show();
    await screen.press('check-card-' + fx.cards.analytics);
    expect(fx.session.card(fx.cards.analytics)!.done).not.toBeNull();
    await act(async () => root.unmount());
    await show({ doneColumn: true });
    await screen.press('check-card-' + fx.cards.analytics);
    expect(titles(fx.columns.done)).toContain('Set up analytics');
  });

  test('in Columns an arrow leads to the next column', async () => {
    await show({}, 'columns');
    expect(screen.spoken('card-next-' + fx.cards.announcement)).toBe('Move to In progress');
    await screen.press('card-next-' + fx.cards.announcement);
    expect(titles(fx.columns.doing).at(-1)).toBe('Draft the announcement');
  });
});

describe('Columns', () => {
  const pages = () => screen.all('HorizontalPager')[0].props;

  test('the pager shows one page per column, and Jump goes to the chosen one', async () => {
    await show({}, 'columns');
    expect(pages().children).toHaveLength(3);
    expect([0, 1, 2].map(page => keys(page).filter(key => Object.values(fx.cards).includes(key)).length)).toEqual([4, 2, 1]);
    expect(screen.spoken('board-pages')).toBe('Page 1 of 3');
    await screen.press('jump-menu');
    await screen.press('jump-' + fx.columns.done);
    expect(mockPager.animateScrollToPage).toHaveBeenLastCalledWith(2);
    expect(screen.spoken('board-pages')).toBe('Page 3 of 3');
    expect(screen.spoken('add-card')).toBe('New card in Done');
    // On its way there the pager passes the second column.
    await act(async () => pages().onCurrentPageChange(1));
    expect(screen.spoken('board-pages')).toBe('Page 3 of 3');
    await act(async () => { pages().onCurrentPageChange(2); pages().onSettledPageChange(2); arrive(); });
    expect(screen.spoken('board-pages')).toBe('Page 3 of 3');
    // The next one is the user's own.
    await act(async () => pages().onCurrentPageChange(1));
    expect(screen.spoken('board-pages')).toBe('Page 2 of 3');
    await act(async () => pages().onCurrentPageChange(2));
    expect(mockPager.animateScrollToPage).toHaveBeenCalledTimes(1);
    expect((await fx.meta.getBoardPrefs(fx.board))?.currentColumnId).toBe(fx.columns.done);
  });

  test('a swipe selects the column it goes to, without scrolling again', async () => {
    await show({}, 'columns');
    await act(async () => pages().onCurrentPageChange(1));
    expect(screen.spoken('add-card')).toBe('New card in In progress');
    await act(async () => pages().onSettledPageChange(1));
    expect(mockPager.animateScrollToPage).not.toHaveBeenCalled();
    expect(mockPager.scrollToPage).not.toHaveBeenCalled();
  });

  test('the selected column stays when another one goes', async () => {
    await show({}, 'columns');
    await act(async () => { pages().onCurrentPageChange(1); pages().onSettledPageChange(1); });
    await act(async () => fx.session.deleteColumn(fx.columns.todo));
    expect(mockPager.scrollToPage).toHaveBeenLastCalledWith(0);
    expect(screen.spoken('add-card')).toBe('New card in In progress');
  });

  test('cards have no swipe actions there, and are dragged within their page', async () => {
    await show({}, 'columns');
    expect(screen.all('SwipeAction')).toHaveLength(0);
    await act(async () => list(1).onMove(at(fx.cards.analytics, 1), at(fx.cards.pricing, 1)));
    expect(titles(fx.columns.doing)).toEqual(['Set up analytics', 'Review the pricing page']);
  });

  test('only the page being typed in has the title field; paging saves and ends the edit', async () => {
    await show({}, 'columns');
    await edit(fx.cards.announcement);
    expect(lists().map(l => l.editing)).toEqual([fx.cards.announcement, undefined, undefined]);
    expect(fields()).toHaveLength(1);
    expect(screen.has('board-pages')).toBe(false);
    expect(screen.has('add-card')).toBe(false);
    await send('text', 'Announce it');
    await act(async () => pages().onCurrentPageChange(1));
    expect(fields()).toHaveLength(0);
    expect(fx.session.card(fx.cards.announcement)!.title).toBe('Announce it');
    expect(screen.has('board-pages')).toBe(true);
  });

  test('the switch keeps the column', async () => {
    await show({}, 'columns');
    await act(async () => pages().onCurrentPageChange(1));
    await screen.press('view-switch');
    expect(screen.all('HorizontalPager')).toHaveLength(0);
    await screen.press('view-switch');
    expect(pages().initialPage).toBe(1);
  });
});

describe('typing', () => {
  test('one field goes from card to card with Return, and letters typed at once are in the new one', async () => {
    await show();
    await edit(fx.cards.photographer);
    const native = field().handle;
    await send('text', 'Book a studio');
    await send('return', 'Book a studio');
    expect(titles(fx.columns.todo)).toEqual(['Draft the announcement', 'Order team T-shirts', 'Book a studio', 'Plan the Q1 roadmap']);
    await send('text', 'e');
    await send('return', 'eggs');
    await send('text', 'ham');
    expect(field().handle).toBe(native);
    expect(field().handle.blur).not.toHaveBeenCalled();
    expect(await screen.back()).toBe(true);
    expect(titles(fx.columns.todo)).toEqual(
      ['Draft the announcement', 'Order team T-shirts', 'Book a studio', 'eggs', 'ham', 'Plan the Q1 roadmap']);
    expect(fields()).toHaveLength(0);
    expect(goBack).not.toHaveBeenCalled();
  });

  test('Return keeps the rows of the cards just made: Backspace goes back into them', async () => {
    await show();
    await screen.press('add-card');
    await send('focus');
    await send('return', 'milk');
    const above = field().above.at(-1);
    expect(above).toMatchObject({ title: 'milk' });
    expect(keys()).toContain(above.uid);
    await send('up', '', { to: above.uid });
    expect(field().uid).toBe(above.uid);
    await send('text', 'milk!');
    await screen.back();
    expect(titles(fx.columns.todo).at(-1)).toBe('milk!');
    expect(titles(fx.columns.todo)).toHaveLength(5);
  });

  test('a tap on a card of another column takes the field there', async () => {
    await show();
    await edit(fx.cards.photographer);
    await send('text', 'Book a studio');
    await screen.press('card-title-' + fx.cards.pricing);
    expect(fx.session.card(fx.cards.photographer)!.title).toBe('Book a studio');
    expect(list().editing).toBe(fx.cards.pricing);
    expect(fields()).toHaveLength(1);
  });

  test('a new card left blank is none', async () => {
    await show();
    await screen.press('add-card');
    await send('focus');
    await screen.back();
    expect(titles(fx.columns.todo)).toHaveLength(4);
  });

  test('leaving the screen stores the title', async () => {
    await show();
    await edit(fx.cards.photographer);
    await send('text', 'Book a studio');
    await act(async () => root.render(<></>));
    expect(fx.session.card(fx.cards.photographer)!.title).toBe('Book a studio');
  });

  test('the title is stored when the window loses the focus, and typing goes on in the same card', async () => {
    const app = watchApp();
    await show();
    await screen.press('add-card');
    await send('focus');
    await send('text', 'mi');
    await app.loseFocus();
    expect(titles(fx.columns.todo).at(-1)).toBe('mi');
    await send('text', 'milk');
    await app.loseFocus();
    expect(titles(fx.columns.todo).slice(4)).toEqual(['milk']);
    // Emptied again, it is as new as before.
    await send('text', '');
    await screen.back();
    expect(titles(fx.columns.todo)).toHaveLength(4);
  });

  test('a board that has become read-only says so once, and not each time the window loses the focus', async () => {
    const app = watchApp();
    await show();
    await edit(fx.cards.photographer);
    await send('text', 'Book a studio');
    await setReadOnly();
    expect(fields()).toHaveLength(0);
    expect(screen.texts()).toContain('This board is read-only.');
    await app.loseFocus();
    await screen.press('notice-ok');
    await app.loseFocus();
    expect(screen.has('notice-ok')).toBe(false);
  });

  test('Back after a sync deletes the edited card leaves the screen, and the typed title is offered for a new card', async () => {
    await show();
    await edit(fx.cards.photographer);
    await send('text', 'Book a studio');
    await removeCard(fx.cards.photographer);
    expect(fields()).toHaveLength(0);
    expect(screen.texts().join()).toContain('This card is no longer available.');
    await screen.press('notice-ok');
    await screen.press('screen-back');
    expect(goBack).toHaveBeenCalledTimes(1);
    expect(await screen.back()).toBe(false);
    await screen.press('add-card');
    expect(field().title).toBe('Book a studio');
    await screen.back();
    expect(titles(fx.columns.todo).at(-1)).toBe('Book a studio');
    expect(fx.session.getSnapshot().recoveredTitle).toBeUndefined();
  });

  test('an untouched title is not written over a change from elsewhere', async () => {
    await show();
    await edit(fx.cards.photographer);
    await act(async () => fx.session.updateCard(fx.cards.photographer, { title: 'From elsewhere' }));
    await screen.back();
    expect(fx.session.card(fx.cards.photographer)!.title).toBe('From elsewhere');
  });

  test('the (i) stores the title and opens the card', async () => {
    await show();
    await edit(fx.cards.photographer);
    await send('text', 'Book a studio');
    await screen.press('card-info-' + fx.cards.photographer);
    expect(onOpen).toHaveBeenCalledWith(fx.board, fx.cards.photographer);
    expect(fx.session.card(fx.cards.photographer)!.title).toBe('Book a studio');
  });

  test('a title tapped in a search closes the search once it has the focus', async () => {
    await show();
    await screen.press('board-search');
    await screen.type('list-search-field', 'pricing');
    await edit(fx.cards.pricing);
    expect(screen.has('list-search-field')).toBe(false);
    expect(list().editing).toBe(fx.cards.pricing);
  });
});

describe('a read-only board', () => {
  test.each(['list', 'columns'] as const)('has no editing controls in %s', async view => {
    await show({ readOnly: true, synced: true }, view);
    const { announcement } = fx.cards;
    expect(screen.has('add-card')).toBe(false);
    expect(screen.all('SwipeAction')).toHaveLength(0);
    expect(list().onMove).toBeUndefined();
    expect(screen.has('check-card-' + announcement)).toBe(false);
    expect(screen.has('card-next-' + announcement)).toBe(false);
    expect(screen.isEnabled('card-title-' + announcement)).toBe(false);
    expect(screen.has('board-settings')).toBe(false);
    await screen.press('card-info-' + announcement);
    expect(onOpen).toHaveBeenCalledWith(fx.board, announcement);
  });
});

test('dates are drawn again on another day', async () => {
  const app = watchApp();
  jest.useFakeTimers({ now: new Date(2026, 0, 5, 23, 50), doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'] });
  await show();
  expect(screen.texts('card-title-' + fx.cards.roadmap)).toContain('Tomorrow');
  const today = () => {
    expect(screen.texts('card-title-' + fx.cards.roadmap)).toContain('Today');
    expect(screen.spoken('card-title-' + fx.cards.roadmap)).toContain('Due Today');
  };
  // With the board on the screen at midnight.
  await act(async () => jest.advanceTimersByTime(11 * 60_000));
  today();
  jest.setSystemTime(new Date(2026, 0, 5, 12));
  await act(async () => fx.session.updateCard(fx.cards.roadmap, { title: 'Plan the roadmap' }));
  expect(screen.texts('card-title-' + fx.cards.roadmap)).toContain('Tomorrow');
  // And after a night in the background.
  await app.change('background');
  jest.setSystemTime(new Date(2026, 0, 6, 8));
  await app.change('active');
  today();
});

test('typing in one card draws no other', async () => {
  await show();
  const before = screen.modifiersOf('card-title-' + fx.cards.pricing);
  await edit(fx.cards.photographer);
  await send('return', 'Book a studio');
  await send('return', 'eggs');
  expect(screen.modifiersOf('card-title-' + fx.cards.pricing)).toBe(before);
});

describe('Board Settings', () => {
  const open = async (options: Parameters<typeof launchPlan>[0] = {}) => {
    await show(options);
    await screen.press('board-menu');
    await screen.press('board-settings');
  };
  const settings = () => lists().at(-1)!;
  const row = (id: string) => settings().data.map(settings().keyExtractor).indexOf(id);
  const names = () => fx.session.getSnapshot().columns.map(c => c.title);

  test('is one scrolling list in which the columns, and only they, are dragged', async () => {
    await open();
    const { data, keyExtractor, sectionOf } = settings();
    expect(data.filter((item: any) => sectionOf(item) !== undefined).map(keyExtractor)).toEqual(Object.values(fx.columns));
    expect(settings().keepMounted).toContain(keyExtractor(data[0]));
    await act(async () => {
      settings().onMove(row(fx.columns.done), row(fx.columns.todo));
      expect(names()).toEqual(['Done', 'To do', 'In progress']);
    });
  });

  test('renames and recolours on Done, and only what changed', async () => {
    await open();
    const update = jest.spyOn(fx.session, 'updateBoard');
    await screen.type('settings-name', 'Launch');
    await screen.press('settings-save');
    expect(update).toHaveBeenCalledWith({ title: 'Launch' });
    expect(screen.all('Sheet')).toHaveLength(0);
  });

  test('a column is added, renamed and deleted; Back in its page returns to the main one', async () => {
    await open();
    await screen.press('settings-add-column');
    await screen.back();
    expect(screen.has('settings-add-column')).toBe(true);
    await screen.press('settings-add-column');
    await screen.type('settings-name', 'Later');
    // What was typed is worth a question.
    await screen.back();
    await screen.press('settings-cancel-keep');
    await screen.press('settings-save');
    expect(names()).toEqual(['To do', 'In progress', 'Done', 'Later']);
    await screen.press('column-rename-' + fx.columns.doing);
    await screen.type('settings-name', 'Doing');
    await screen.press('settings-save');
    await screen.press('column-delete-' + fx.columns.done);
    await screen.press('deck-cancel-delete');
    expect(names()).toEqual(['To do', 'Doing', 'Done', 'Later']);
    await screen.press('column-delete-' + fx.columns.done);
    await screen.press('deck-confirm');
    expect(names()).toEqual(['To do', 'Doing', 'Later']);
  });

  test("the board's new name survives a visit to another page, and closing asks", async () => {
    await open();
    await screen.type('settings-name', 'Launch');
    await screen.press('add-label');
    // The page has nothing unsaved, the board has.
    await screen.leaveSheet('swipe');
    expect(screen.has('settings-add-column')).toBe(true);
    await screen.back();
    expect(screen.has('settings-cancel-discard')).toBe(true);
    await screen.press('settings-cancel-keep');
    await screen.press('settings-save');
    expect(fx.session.getSnapshot().board.title).toBe('Launch');
  });

  test('a tag is added, changed and deleted', async () => {
    await open();
    const tags = () => fx.session.getSnapshot().labels.map(l => l.title);
    await screen.press('add-label');
    await screen.type('new-label-title', 'Later');
    expect(screen.isEnabled('create-card-label')).toBe(false);
    await screen.type('new-label-title', 'Printing');
    await screen.press('create-card-label');
    expect(tags()).toContain('Printing');
    await screen.press('edit-label-' + fx.labels.design);
    await screen.type('new-label-title', 'Drawing');
    await screen.press('save-label');
    expect(tags()).toContain('Drawing');
    await screen.press('delete-label-' + fx.labels.later);
    await screen.press('deck-confirm');
    expect(tags()).not.toContain('Later');
  });

  test('Archive Board only on an account, Delete Board through the app', async () => {
    await open();
    expect(screen.has('archive-board')).toBe(false);
    await screen.press('delete-board');
    await screen.press('deck-confirm');
    expect(deleteBoard).toHaveBeenCalled();
    await act(async () => root.unmount());
    await open({ synced: true });
    await screen.press('archive-board');
    await screen.press('deck-confirm');
    expect(fx.session.getSnapshot().removed).toBe('archived');
  });
});

test('an empty board opens Board Settings on Add Column', async () => {
  await show();
  for (const id of Object.values(fx.columns)) await act(async () => fx.session.deleteColumn(id));
  await screen.press('add-column');
  await screen.type('settings-name', 'First');
  await screen.press('settings-save');
  expect(fx.session.getSnapshot().columns.map(c => c.title)).toEqual(['First']);
});
