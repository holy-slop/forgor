import { act } from 'react';
import { AppState } from 'react-native';
import { createRoot } from 'test-renderer';

import type { TitleEvent } from '../../../../modules/forgor-compose';
import { androidTree } from '../../../__tests__/helpers/androidTree';
import { deleteElsewhere } from '../../__tests__/helpers/elsewhere';
import type { DragMove } from '../../../ui/dragMove';
import { NavigationContext } from '../../../ui/navigation';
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
const area = () => screen.all('DragArea')[0].props;
const drop = (move: DragMove) => act(async () => area().onMove(move));
/** What the area knows of the rows of a list: `T` is a column's title, `-` its placeholder. */
const places = (page = 0) => list(page).data.map(list(page).dropPlaceOf)
  .map((place: any) => place && `${{ title: 'T', placeholder: '-' }[place.zone as string] ?? ''}${Object.keys(fx.columns).find(key => (fx.columns as any)[key] === place.collection)}`);
const titles = (column: string) => fx.session.cardsOf(column).map(c => c.title);
const swipes = (id: string) => screen.all('SwipeAction').filter(a => a.props.testID.endsWith('-' + id))
  .map(({ props: { side, label } }) => `${side} ${label}`);
const swipe = (testID: string) => act(async () => screen.all('SwipeAction').find(a => a.props.testID === testID)!.props.onPress());
/** `then` runs before the screen has been drawn again. */
const change = (run: (tx: any) => void, then?: () => void) => act(async () => { fx.workspace.store.transact(run); then?.(); });
/** As a sync does it. */
const removeCard = (id: string, then?: () => void) => change(tx => tx.remove('cards', id), then);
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
  test('a card goes to another place in its column, before the drop returns', async () => {
    await show();
    const { pricing, analytics } = fx.cards;
    await act(async () => {
      area().onMove({ id: analytics, collection: fx.columns.doing, before: pricing });
      expect(titles(fx.columns.doing)).toEqual(['Set up analytics', 'Review the pricing page']);
    });
    expect(titles(fx.columns.todo)).toHaveLength(4);
  });

  test('a card goes to any other column: between its cards, to its end, and into an empty one', async () => {
    await show();
    const { columns: { todo, doing, done }, cards } = fx;
    await drop({ id: cards.photographer, collection: doing, before: cards.analytics });
    expect(titles(doing)).toEqual(['Review the pricing page', 'Book a photographer', 'Set up analytics']);
    await drop({ id: cards.photographer, collection: done });
    expect(titles(done).at(-1)).toBe('Book a photographer');
    for (const { id } of fx.session.cardsOf(doing)) await drop({ id, collection: todo, before: cards.announcement });
    expect(titles(doing)).toEqual([]);
    expect(places()).toContain('-doing');
    await drop({ id: cards.venue, collection: doing });
    expect(titles(doing)).toEqual(['Pick a venue']);
    expect(places()).not.toContain('-doing');
  });

  test('a drop where the card was, or whose card, column or neighbour a sync removed, changes nothing', async () => {
    await show();
    const { columns: { todo, doing, done }, cards } = fx;
    const move = jest.spyOn(fx.session, 'moveCard');
    await drop({ id: cards.analytics, collection: doing });
    await drop({ id: cards.pricing, collection: doing, before: cards.analytics });
    await removeCard(cards.analytics);
    await drop({ id: cards.pricing, collection: doing, before: cards.analytics });
    await drop({ id: cards.analytics, collection: todo });
    await act(async () => fx.session.deleteColumn(done));
    await drop({ id: cards.pricing, collection: done });
    expect(move).not.toHaveBeenCalled();
  });

  test('the area knows each card, and takes a title for its column', async () => {
    await show();
    expect(places()).toEqual([undefined,
      'Ttodo', 'todo', 'todo', 'todo', 'todo', 'Tdoing', 'doing', 'doing', 'Tdone', 'done', undefined]);
    expect(list().onMove).toBeUndefined();
    expect(area()).toMatchObject({ enabled: true, onTurn: undefined });
    // Sideways changes no level.
    expect(area().indent).toBeUndefined();
  });

  test('a new card takes no part, and nothing is dragged while a title is edited', async () => {
    await show();
    await screen.press('add-card');
    expect(places()[at(list().editing)]).toBeUndefined();
    expect(area().enabled).toBe(false);
  });

  test('nothing is dragged while the search is open', async () => {
    await show();
    await screen.press('board-search');
    expect(area().enabled).toBe(false);
    await screen.type('list-search-field', 'page');
    expect(area().enabled).toBe(false);
    expect(keys().filter(key => Object.values(fx.cards).includes(key))).toEqual([fx.cards.announcement, fx.cards.pricing]);
  });

  test('nothing is dragged under a sheet, on a board taken away, and on a read-only one', async () => {
    await show();
    await screen.press('board-menu');
    await screen.press('board-settings');
    expect(area().enabled).toBe(false);
    await act(async () => root.unmount());
    await show();
    await setReadOnly();
    expect(area().enabled).toBe(false);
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

  describe('a jump that a finger stops', () => {
    const jump = async () => {
      await show({}, 'columns');
      await screen.press('jump-menu');
      await screen.press('jump-' + fx.columns.done);
      await act(async () => pages().onScrollInProgressChange(true));
    };
    const said = () => [screen.spoken('board-pages'), screen.spoken('add-card')];

    test.each(['the call ends first', 'the pager rests first'])('before the next page leaves the board on the one shown (%s)', async order => {
      await jump();
      const rest = [() => arrive(), () => pages().onScrollInProgressChange(false)];
      for (const step of order.startsWith('the call') ? rest : rest.reverse()) await act(async () => step());
      expect(said()).toEqual(['Page 1 of 3', 'New card in To do']);
      expect((await fx.meta.getBoardPrefs(fx.board))?.currentColumnId).toBe(fx.columns.todo);
      expect(mockPager.animateScrollToPage).toHaveBeenCalledTimes(1);
    });

    test('halfway leaves it on the page in between', async () => {
      await jump();
      await act(async () => { pages().onCurrentPageChange(1); arrive(); });
      await act(async () => { pages().onScrollInProgressChange(false); pages().onSettledPageChange(1); });
      expect(said()).toEqual(['Page 2 of 3', 'New card in In progress']);
    });

    test('a second jump on the way goes on to its own page', async () => {
      await jump();
      const stopFirst = arrive;
      await act(async () => pages().onCurrentPageChange(1));
      await screen.press('jump-menu');
      await screen.press('jump-' + fx.columns.todo);
      await act(async () => { stopFirst(); pages().onScrollInProgressChange(false); pages().onScrollInProgressChange(true); });
      expect(said()[0]).toBe('Page 1 of 3');
      await act(async () => { pages().onCurrentPageChange(0); pages().onScrollInProgressChange(false); arrive(); });
      expect(said()[0]).toBe('Page 1 of 3');
      expect(mockPager.animateScrollToPage.mock.calls).toEqual([[2], [0]]);
    });

    test('without animations the end can come before the page', async () => {
      await jump();
      await act(async () => arrive());
      expect(said()[0]).toBe('Page 3 of 3');
    });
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

  test('a pager that fails to follow its column leaves the board on the one it shows', async () => {
    await show({}, 'columns');
    await act(async () => { pages().onCurrentPageChange(1); pages().onSettledPageChange(1); });
    mockPager.scrollToPage.mockRejectedValueOnce(new Error('no pager'));
    await act(async () => fx.session.deleteColumn(fx.columns.todo));
    expect(screen.spoken('add-card')).toBe('New card in Done');
  });

  test('cards have no swipe actions there', async () => {
    await show({}, 'columns');
    expect(screen.all('SwipeAction')).toHaveLength(0);
  });

  describe('dragging', () => {
    const turn = (by: number) => act(async () => area().onTurn(by));
    const pageNo = () => screen.spoken('board-pages');

    test('a card goes to another place in its page', async () => {
      await show({}, 'columns');
      expect(lists().map((_, page) => places(page))).toEqual([
        ['todo', 'todo', 'todo', 'todo', undefined], ['doing', 'doing', undefined], ['done', undefined]]);
      await drop({ id: fx.cards.analytics, collection: fx.columns.doing, before: fx.cards.pricing });
      expect(titles(fx.columns.doing)).toEqual(['Set up analytics', 'Review the pricing page']);
    });

    test('at the edge the pages turn one after another, and the one of the drop stays', async () => {
      await show({}, 'columns');
      await turn(-1);
      expect(mockPager.animateScrollToPage).not.toHaveBeenCalled();
      await turn(1);
      expect(pageNo()).toBe('Page 2 of 3');
      await turn(1);
      await turn(1);
      expect(mockPager.animateScrollToPage.mock.calls).toEqual([[1], [2]]);
      await drop({ id: fx.cards.photographer, collection: fx.columns.done });
      expect(titles(fx.columns.done)).toEqual(['Pick a venue', 'Book a photographer']);
      expect(pageNo()).toBe('Page 3 of 3');
      // That is where a later drag begins, and goes back to.
      await turn(-1);
      await act(async () => area().onCancel());
      expect(pageNo()).toBe('Page 3 of 3');
    });

    test('without a drop the page turns back, unless its column is gone', async () => {
      await show({}, 'columns');
      await turn(1);
      await turn(1);
      await act(async () => area().onCancel());
      expect(pageNo()).toBe('Page 1 of 3');
      expect(mockPager.animateScrollToPage).toHaveBeenLastCalledWith(0);
      await turn(1);
      await act(async () => fx.session.deleteColumn(fx.columns.todo));
      await act(async () => area().onCancel());
      expect(pageNo()).toBe('Page 1 of 2');
      expect(screen.spoken('add-card')).toBe('New card in In progress');
    });

    test('a drop on the page that is just leaving goes back to it', async () => {
      await show({}, 'columns');
      await turn(1);
      await drop({ id: fx.cards.photographer, collection: fx.columns.todo, before: fx.cards.announcement });
      expect(titles(fx.columns.todo)[0]).toBe('Book a photographer');
      expect(pageNo()).toBe('Page 1 of 3');
      expect(mockPager.animateScrollToPage).toHaveBeenLastCalledWith(0);
    });

    describe('before the turn has been drawn', () => {
      const ends = async (page: string, column: string, scrolls: number[][]) => {
        expect(pageNo()).toBe(page);
        expect(mockPager.animateScrollToPage.mock.calls).toEqual(scrolls);
        expect((await fx.meta.getBoardPrefs(fx.board))?.currentColumnId).toBe(column);
      };

      test('a drop on the page that was leaving keeps that page', async () => {
        await show({}, 'columns');
        await act(async () => {
          area().onTurn(1);
          area().onMove({ id: fx.cards.photographer, collection: fx.columns.todo, before: fx.cards.announcement });
        });
        expect(titles(fx.columns.todo)[0]).toBe('Book a photographer');
        await ends('Page 1 of 3', fx.columns.todo, []);
      });

      test('a drop on the page that was coming goes there', async () => {
        await show({}, 'columns');
        await act(async () => {
          area().onTurn(1);
          area().onMove({ id: fx.cards.photographer, collection: fx.columns.doing });
        });
        expect(titles(fx.columns.doing)).toContain('Book a photographer');
        await ends('Page 2 of 3', fx.columns.doing, [[1]]);
      });

      test('a cancel stays on the first page', async () => {
        await show({}, 'columns');
        await act(async () => { area().onTurn(1); area().onCancel(); });
        await ends('Page 1 of 3', fx.columns.todo, []);
      });

      test('a second turn goes one page further, and a cancel then goes back to the first', async () => {
        await show({}, 'columns');
        await act(async () => { area().onTurn(1); area().onTurn(1); });
        await ends('Page 3 of 3', fx.columns.done, [[2]]);
        await act(async () => { area().onTurn(-1); area().onCancel(); });
        await ends('Page 1 of 3', fx.columns.todo, [[2], [0]]);
      });

      test('a turn goes on from the page that a swipe has just reached', async () => {
        await show({}, 'columns');
        await act(async () => { pages().onCurrentPageChange(1); area().onTurn(1); });
        await ends('Page 3 of 3', fx.columns.done, [[2]]);
        await act(async () => area().onCancel());
        await ends('Page 2 of 3', fx.columns.doing, [[2], [1]]);
      });
    });

    test('a turn that the pager fails to make leaves the board on the page it shows, and can be made again', async () => {
      await show({}, 'columns');
      mockPager.animateScrollToPage.mockRejectedValueOnce(new Error('no pager'));
      await turn(1);
      expect(pageNo()).toBe('Page 1 of 3');
      expect(screen.spoken('add-card')).toBe('New card in To do');
      await turn(1);
      expect(mockPager.animateScrollToPage.mock.calls).toEqual([[1], [1]]);
      expect(pageNo()).toBe('Page 2 of 3');
    });

    test('a cancelled drag that turned no page leaves it alone', async () => {
      await show({}, 'columns');
      await act(async () => area().onCancel());
      expect(mockPager.animateScrollToPage).not.toHaveBeenCalled();
    });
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

  test('Backspace in the emptied title of a card asks what the swipe asks, and Cancel keeps the title', async () => {
    await show();
    const id = fx.cards.photographer;
    await edit(id);
    expect(field().asks).toBe(true);
    await send('text', '');
    await send('ask');
    expect(fields()).toHaveLength(0);
    expect(screen.has('confirm-remove-card')).toBe(true);
    await screen.press('cancel-remove-card');
    expect(fx.session.card(id)!.title).toBe('Book a photographer');
    await edit(id);
    await send('text', '');
    await send('ask');
    await screen.press('confirm-remove-card');
    expect(fx.session.card(id)).toBeUndefined();
    expect(titles(fx.columns.todo)).toHaveLength(3);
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

  test.each([['a card', 'Book a studio'], ['a new card', 'a long thought']])('on a board that becomes read-only the text of %s stays until the field is left', async (what, text) => {
    const app = watchApp();
    await show();
    if (what === 'a card') await edit(fx.cards.photographer);
    else {
      await screen.press('add-card');
      await send('focus');
    }
    await send('text', text);
    const { uid } = field();
    await setReadOnly();
    expect(field()).toMatchObject({ uid });
    expect(list().editing).toBe(uid);
    // To be copied. The board takes no more changes, and says nothing by itself.
    await send('return', text);
    await app.loseFocus();
    expect(field()).toMatchObject({ uid });
    expect(screen.has('notice-ok')).toBe(false);
    expect(await screen.back()).toBe(true);
    expect(fields()).toHaveLength(0);
    expect(screen.texts()).toContain('This board is read-only.');
    await screen.press('notice-ok');
    await app.loseFocus();
    expect(screen.has('notice-ok')).toBe(false);
    expect(titles(fx.columns.todo)).toEqual(['Draft the announcement', 'Order team T-shirts', 'Book a photographer', 'Plan the Q1 roadmap']);
    expect(await screen.back()).toBe(false);
  });

  test('a new card that a read-only board has refused is a card like any other afterwards', async () => {
    const app = watchApp();
    await show();
    await screen.press('add-card');
    await send('focus');
    await send('text', 'mi');
    await app.loseFocus();
    await send('text', 'milk');
    await setReadOnly();
    await screen.back();
    await screen.press('notice-ok');
    await change(tx => tx.put('boards', fx.board, { ...tx.get('boards', fx.board).data, canEdit: true, canManage: true }));
    const { id } = fx.session.cardsOf(fx.columns.todo).at(-1)!;
    await edit(id);
    // Emptied, a new card would go; this one keeps its title.
    await send('text', '');
    await screen.back();
    expect(fx.session.card(id)?.title).toBe('mi');
  });

  test.each([['a card', 'Book a studio'], ['a new card', 'a long thought']])('nor does Return take the text of %s from it, however long one waits', async (what, text) => {
    jest.useFakeTimers();
    await show();
    if (what === 'a card') await edit(fx.cards.photographer);
    else {
      await screen.press('add-card');
      await send('focus');
    }
    await send('text', text);
    const { uid } = field();
    await setReadOnly();
    await send('return', text);
    await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
    expect(list().editing).toBe(uid);
    expect(field()).toMatchObject({ uid, title: text });
    if (screen.has('notice-ok')) await screen.press('notice-ok');
    await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
    expect(screen.has('notice-ok')).toBe(false);
    expect(await screen.back()).toBe(true);
    expect(fields()).toHaveLength(0);
    await screen.press('notice-ok');
    await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
    expect(screen.has('notice-ok')).toBe(false);
    expect(await screen.back()).toBe(false);
    expect(titles(fx.columns.todo)).toHaveLength(4);
  });

  test('the arrow leaves a board that has become read-only while typing', async () => {
    await show();
    await edit(fx.cards.photographer);
    await send('text', 'Book a studio');
    await setReadOnly();
    await screen.press('screen-back');
    expect(goBack).toHaveBeenCalledTimes(1);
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

  /** As a sync does it. */
  const moveAway = (id: string, then?: () => void) =>
    change(tx => tx.put('cards', id, { ...tx.get('cards', id).data, columnId: fx.columns.doing }), then);
  const todo = () => {
    const [announcement, tshirts, photographer, roadmap] = fx.session.cardsOf(fx.columns.todo).map(c => c.id);
    return { announcement, tshirts, photographer, roadmap };
  };
    const shownIn = (column: string) => {
    const own = new Set(fx.session.cardsOf(column).map(c => c.id));
    return keys().filter(key => own.has(key) || key.startsWith('deck-'));
  };

  describe.each([['deleted', removeCard], ['moved to another column', moveAway]] as const)('when the card above is %s', (_what, goes) => {
    test('a new card stays where it is, on the screen and in the stored order', async () => {
      await show();
      const { announcement, tshirts, photographer, roadmap } = todo();
      await edit(announcement);
      await send('return', 'Draft the announcement');
      await send('text', 'new');
      const key: string = list().editing;
      await goes(announcement);
      expect(shownIn(fx.columns.todo)).toEqual([key, tshirts, photographer, roadmap]);
      expect(field().uid).toBe(key);
      await screen.back();
      expect(titles(fx.columns.todo)).toEqual(['new', 'Order team T-shirts', 'Book a photographer', 'Plan the Q1 roadmap']);
    });

    test('it stays below the cards that are left above it', async () => {
      await show();
      const { announcement, tshirts, photographer, roadmap } = todo();
      await edit(photographer);
      await send('return', 'Book a photographer');
      await send('text', 'new');
      const key: string = list().editing;
      // One came in above it since it was started.
      await act(async () => { fx.session.moveCard(roadmap, fx.columns.todo, 0); });
      await goes(tshirts);
      await goes(photographer);
      expect(shownIn(fx.columns.todo)).toEqual([roadmap, announcement, key]);
    });

    test('two cards typed ahead of JavaScript stay there, too', async () => {
      await show();
      const { announcement } = todo();
      await edit(announcement);
      const { move, line, uid, onTitle } = field();
      const tell = (kind: TitleEvent['kind'], ahead: number, text: string) =>
        onTitle({ n: ++count, move, line: line + ahead, kind, row: ahead ? `+${move}.${line + ahead}` : uid, text, to: null });
      await goes(announcement, () => {
        tell('return', 0, 'Draft the announcement');
        tell('return', 1, 'egg');
        tell('text', 2, 'ham');
      });
      await screen.back();
      expect(titles(fx.columns.todo)).toEqual(['egg', 'ham', 'Order team T-shirts', 'Book a photographer', 'Plan the Q1 roadmap']);
    });

    test('and one below a new card that goes', async () => {
      await show();
      const { announcement } = todo();
      await edit(announcement);
      await send('return', 'Draft the announcement');
      await send('return', 'egg');
      await send('text', 'ham');
      await goes(announcement);
      await goes(fx.session.cardsOf(fx.columns.todo)[0].id);
      await screen.back();
      expect(titles(fx.columns.todo)).toEqual(['ham', 'Order team T-shirts', 'Book a photographer', 'Plan the Q1 roadmap']);
    });
  });

  test('a new card from the + button stays last when others come', async () => {
    await show();
    await screen.press('add-card');
    await send('focus');
    await send('text', 'last');
    await act(async () => { fx.session.createCard(fx.columns.todo, 'from elsewhere'); });
    await screen.back();
    expect(titles(fx.columns.todo).slice(-2)).toEqual(['from elsewhere', 'last']);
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
    expect(area().enabled).toBe(false);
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
    expect(root.container.queryAll((i) => i.props.text === 'All columns and cards on this board, archived cards too, will be deleted.')).not.toHaveLength(0);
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

test('a board whose last column goes in Columns view offers to add one', async () => {
  await show({}, 'columns');
  for (const id of Object.values(fx.columns)) await act(async () => fx.session.deleteColumn(id));
  expect(screen.has('add-column')).toBe(true);
});

test('without the right to manage the board nothing offers to add a column', async () => {
  await show();
  for (const id of Object.values(fx.columns)) await act(async () => fx.session.deleteColumn(id));
  await change(tx => tx.put('boards', fx.board, { ...tx.get('boards', fx.board).data, canManage: false }));
  expect(screen.has('board-settings')).toBe(false);
  expect(screen.has('add-column')).toBe(false);
  expect(screen.texts()).toContain('No Columns');
});

describe('a board that is deleted elsewhere while it is open', () => {
  const MESSAGE = 'This board was deleted.';
  const goAway = async () => {
    let back = () => {};
    await act(async () => { back = deleteElsewhere(fx.workspace, fx.board); });
    return () => act(async () => back());
  };

  test.each(['list', 'columns'] as const)('says so in %s view and offers only Back, until it is there again', async view => {
    await show({}, view);
    const back = await goAway();
    expect(screen.texts()).toContain(MESSAGE);
    expect(screen.get('list-heading').props.text).toBe('Launch Plan');
    for (const id of ['add-card', 'add-column', 'jump-menu', 'gone-typed']) expect(screen.has(id)).toBe(false);
    for (const id of ['view-switch', 'board-search', 'board-menu']) expect(screen.isEnabled(id)).toBe(false);
    await screen.press('screen-back');
    expect(goBack).toHaveBeenCalledTimes(1);
    await back();
    expect(screen.texts()).not.toContain(MESSAGE);
    expect(screen.has('jump-menu')).toBe(view === 'columns');
    await screen.press('add-card');
    await send('focus');
    await send('text', 'One more');
    await screen.back();
    expect(titles(fx.columns.todo)).toContain('One more');
  });

  test.each(['a card', 'a new card'])('keeps the title typed for %s, and offers it for a new card when the board is back', async which => {
    await show();
    if (which === 'a card') await edit(fx.cards.photographer);
    else {
      await screen.press('add-card');
      await send('focus');
    }
    await send('text', 'Book a studio');
    const back = await goAway();
    expect(fields()).toEqual([]);
    expect(screen.has('notice-ok')).toBe(false);
    expect(screen.get('gone-typed').props.text).toBe('Book a studio');
    await back();
    expect(screen.texts().join()).toContain('Tap Add to resume your title');
    await screen.press('notice-ok');
    await screen.press('add-card');
    expect(field().title).toBe('Book a studio');
  });

  test('closes its settings', async () => {
    await show();
    await screen.press('board-menu');
    await screen.press('board-settings');
    expect(screen.all('Sheet')).toHaveLength(1);
    await goAway();
    expect(screen.all('Sheet')).toEqual([]);
  });

  test('deleted by the user on this device it says nothing', async () => {
    await show();
    await act(async () => fx.session.deleteBoard());
    expect(screen.texts()).not.toContain(MESSAGE);
  });
});
