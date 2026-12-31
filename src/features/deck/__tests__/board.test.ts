import type { Card, Column } from '../../../model';
import {
  pageDots, badgeBackground, badgeInk, boardSelection, cardDrop, cardLabels, dropIndex, dueBoundary, dueChip, entryRows, entryStillVisible,
  insertCard, filterCards, hasDoneColumn, loadSelection, preview, rememberSelection, runLeading, rowLeading, type ColumnView,
  type LeadingAction,
} from '../board';
import { launchPlan } from './helpers/launch';

test('black or white by relative luminance, with Deck and picker colours', () => {
  expect(badgeInk('00FF00')).toBe('black');
  expect(badgeInk('#00f')).toBe('white');
  expect(badgeInk('317CCC')).toBe('white');
  expect(badgeInk('888888')).toBe('black');
  expect(badgeInk('bad colour')).toBe('black');
});

test('preview keeps visible content and identifiers', () => {
  expect(preview('## Goal\n> **hello** *world*\n- [x] [help](url)\n1. ~~later~~\n\n`launch_event_id` ![alt](url)'))
    .toBe('Goal\nhello world\nhelp\nlater\n\nlaunch_event_id alt');
  expect(preview('~~~ts\nconst a = 1\n~~~\n<b>test</b>')).toBe('const a = 1\ntest');
});

test('date only stays local through end of day, timed uses instant, done never red', () => {
  const now = new Date(2026, 6, 4, 22);
  const due = new Date(2026, 6, 4, 12, 35).toISOString();
  expect(dueChip('2026-07-04', false, now, 'en-US')).toEqual({ text: 'Jul 4', overdue: false });
  expect(dueChip('2026-07-03', false, now).overdue).toBe(true);
  expect(dueChip(due, false, now, 'en-US').text).toContain('12:35');
  expect(dueChip(due, false, now).overdue).toBe(true);
  expect(dueChip(due, true, now).overdue).toBe(false);
});

test('remember the view and the column id per board, and fall back to the first column after a delete', async () => {
  const { meta, session, ids } = await launchPlan();
  await rememberSelection(meta, session, 'columns', ids['In progress']);
  expect(await meta.getBoardPrefs(session.boardId)).toEqual({ view: 'columns', currentColumnId: ids['In progress'] });
  expect(await meta.getBoardPrefs('other')).toBeNull();
  expect(boardSelection(ids['In progress'], [ids['To do'], ids['In progress']])).toBe(ids['In progress']);
  // A deleted column (or an old numeric id) falls back to the first column.
  expect(boardSelection('gone', [ids['To do']])).toBe(ids['To do']);
  expect(boardSelection(4, [ids['To do']])).toBe(ids['To do']);
  expect(boardSelection(undefined, [])).toBeUndefined();
});

test('convert SwiftUI gaps to final indices, skip no-ops', () => {
  expect([0,1,2,3].map(to => dropIndex(1, to))).toEqual([0, undefined, undefined, 2]);
});

describe('cardDrop', () => {
  const columns = [['A', 'a1', 'a2', 'a3'], ['B'], ['C', 'c1', 'c2']]
    .map(([id, ...cards]) => ({ id, title: id, cards: cards.map(card => ({ id: card })) }) as unknown as ColumnView);

  test.each<[string, string, string | undefined, number]>([
    ['a1', 'A', 'a3', 1],
    ['a1', 'A', undefined, 2],
    ['a3', 'A', 'a1', 0],
    ['a1', 'B', undefined, 0],
    ['a1', 'C', 'c2', 1],
    ['a1', 'C', undefined, 2],
  ])('%s to %s before %s: index %i', (id, collection, before, index) => {
    expect(cardDrop(columns, { id, collection, before })).toEqual({ cardId: id, columnId: collection, index });
  });

  test.each<[string, string, string, string | undefined]>([
    ['in place', 'a2', 'A', 'a3'],
    ['in place at the end', 'a3', 'A', undefined],
    ['an unknown card', 'x', 'A', 'a3'],
    ['an unknown column', 'a1', 'X', undefined],
    ['an unknown next card', 'a1', 'C', 'x'],
    ['a next card in another column', 'a1', 'C', 'a3'],
    ['before itself', 'a1', 'A', 'a1'],
  ])('%s: nothing', (_, id, collection, before) => {
    expect(cardDrop(columns, { id, collection, before })).toBeUndefined();
  });
});

test('a column and a card can be created together, then reopened after a move', async () => {
  const { meta, session } = await launchPlan();
  const column = session.createColumn('Review');
  const card = session.createCard(column, 'first');
  session.updateCard(card, { title: 'second' });
  session.moveColumn(column, 0);
  await rememberSelection(meta, session, 'columns', column);
  expect(session.getSnapshot().columns[0].id).toBe(column);
  expect(await meta.getBoardPrefs(session.boardId)).toEqual({ view: 'columns', currentColumnId: column });
  expect(session.cardsOf(column)[0].title).toBe('second');
});

test.each([
  ['[read][ref] [read][] [ref]\n\n[ref]: link\n[read]: other', 'read read ref'],
  ['| Name | Qty |\n| :--- | ---: |\n| **tea** | 2 |', 'Name Qty\ntea 2'],
  ['[title](a(b(c)d)e).', 'title.'],
  ['![caption](path(foo))', 'caption'],
  ['`**abc**`\n~~~md\n# code\n~~~', '**abc**\n# code'],
  ['_one_ **two** ~~three~~', 'one two three'],
  ['## Plan ##', 'Plan'],
  ['- [ ] tea\n* [X] cake', 'tea\ncake'],
])('preview %s', (input, plain) => expect(preview(input)).toBe(plain));

test('a selection being stored is what a reopened board reads', async () => {
  const { meta, session, ids } = await launchPlan();
  const saved = rememberSelection(meta, session, 'columns', ids.Done);
  expect(await loadSelection(meta, session)).toEqual({ view: 'columns', currentColumnId: ids.Done });
  await saved;
  expect(await meta.getBoardPrefs(session.boardId)).toEqual({ view: 'columns', currentColumnId: ids.Done });
});

test('insert at the edited row gap', async () => {
  const { session, ids } = await launchPlan();
  const column = ids['To do'];
  const first = insertCard(session, column, 1, 'first');
  insertCard(session, column, 2, 'second');
  expect(session.cardsOf(column)[1].id).toBe(first);
  expect(session.cardsOf(column).slice(1, 3).map(c => c.title)).toEqual(['first', 'second']);
  // At the end: no move.
  insertCard(session, column, session.cardsOf(column).length, 'last');
  expect(session.cardsOf(column).at(-1)?.title).toBe('last');
});

test('due boundaries use next local midnight or exact instant', () => {
  expect(dueBoundary('2026-07-04')).toBe(new Date(2026,6,5).getTime());
  expect(dueBoundary('2026-07-04T12:00:00Z')).toBe(Date.UTC(2026,6,4,12));
});

test('a retiring draft keeps its place through create and focus transfer in either direction', async () => {
  const { session, ids } = await launchPlan();
  const column = ids['To do'];
  const id = insertCard(session, column, 1, 'draft');
  const previous = { uid: 'old', index: 1, card: id, initial: '' };
  const blank = { uid: 'new', index: 2, initial: '' };
  expect(entryRows(session.cardsOf(column), previous, blank).slice(1, 3)).toEqual([previous, blank]);
  const back = entryRows(session.cardsOf(column), blank, previous);
  expect(back.slice(1, 3)).toEqual([previous, blank]);
  expect(back.length).toBe(session.cardsOf(column).length + 1);
});

test('a later selection wins over one still being stored', async () => {
  const { meta, session, ids } = await launchPlan();
  const saving = rememberSelection(meta, session, 'columns', session.createColumn('Review'));
  await rememberSelection(meta, session, 'list', ids['To do']);
  await saving;
  expect(await loadSelection(meta, session)).toEqual({ view: 'list', currentColumnId: ids['To do'] });
});

test.each(['move', 'delete'])('an inline entry lets go of its card when the card is gone (%s)', async action => {
  const { session, ids } = await launchPlan();
  const column = ids['To do'];
  const card = session.cardsOf(column)[0];
  const field = { uid: 'back', card: card.id, index: 0, initial: card.title };
  const rows = () => entryRows(session.cardsOf(column), undefined, field);
  expect(rows()).toContain(field);
  if (action === 'move') session.moveCard(card.id, ids['In progress'], 0);
  else session.deleteCard(card.id);
  expect(rows()).not.toContain(field);
  expect(entryStillVisible(session, column, field)).toBe(false);
});

test('page dots keep the active column visible on wide boards, without an add page', () => {
  expect(pageDots(3, 1)).toEqual([0, 1, 2]);
  expect(pageDots(12, 0)).toEqual([0, 1, 2, 3, 4]);
  expect(pageDots(12, 6)).toEqual([4, 5, 6, 7, 8]);
  expect(pageDots(12, 11)).toEqual([7, 8, 9, 10, 11]);
});

test('filterCards matches title and description ignoring case and diacritics', () => {
  const card = (id: string, title: string, description = '') => ({ id, title, description }) as Card;
  const cards = [card('1', 'Café menu'), card('2', 'Plan', 'Ask the STRASSE team'), card('3', 'Other', 'nothing here')];
  expect(filterCards(cards, 'CAFE')).toEqual([cards[0]]);
  expect(filterCards(cards, 'straße')).toEqual([cards[1]]);
  // Every word must match, in the title or the description.
  expect(filterCards(cards, 'plan team')).toEqual([cards[1]]);
  expect(filterCards(cards, 'plan menu')).toEqual([]);
  expect(filterCards(cards, '  ')).toBe(cards);
});

test('white badge text has at least 4.5:1 contrast even on borderline blues', () => {
  expect(badgeBackground('00FF00').toUpperCase()).toBe('#00FF00');
  expect(badgeBackground('000055')).toBe('#000055');
  for (const raw of ['317CCC', '777777', '7B7B7B']) {
    const hex = badgeBackground(raw);
    const [r, g, b] = [1, 3, 5].map(i => ((parseInt(hex.slice(i, i + 2), 16) / 255 + 0.055) / 1.055) ** 2.4);
    expect(badgeInk(raw)).toBe('white');
    expect(1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
});

test('a card names its labels by id, in the board\'s label order', async () => {
  const { session, ids } = await launchPlan();
  const { labels } = session.getSnapshot();
  expect(cardLabels(session.card(ids['Plan the Q1 roadmap'])!, labels).map(l => l.title)).toEqual(['Design', 'Later']);
  expect(cardLabels({ labelIds: ['gone'] }, labels)).toEqual([]);
});

test('hasDoneColumn true when any column isDoneColumn', () => {
  const column = (id: string, isDoneColumn?: boolean) => ({ id, title: 'S', order: 0, isDoneColumn }) as Column;
  expect(hasDoneColumn([])).toBe(false);
  expect(hasDoneColumn([column('1'), column('2', false)])).toBe(false);
  expect(hasDoneColumn([column('1'), column('2', true)])).toBe(true);
});

describe('rowLeading: the control before a card row\'s title (owner request after stage 4)', () => {
  const stack = (id: number, isDoneColumn = false) => ({ id: String(id), isDoneColumn });
  const plain = [stack(1), stack(2), stack(3)];
  const doneLast = [stack(1), stack(2), stack(3, true)];
  const doneMiddle = [stack(1), stack(2, true), stack(3)];
  const doneFirst = [stack(1, true), stack(2), stack(3)];
  const move = (columnId: number): LeadingAction => ({ kind: 'move', columnId: String(columnId) });
  const setDone = (done: boolean): LeadingAction => ({ kind: 'setDone', done });
  const circle = (checked: boolean, action: LeadingAction) => ({ kind: 'circle', checked, action });
  const next = (columnId: number) => ({ kind: 'next', action: move(columnId) });

  test('list view without a done column: the circle toggles Deck\'s done flag', () => {
    expect(rowLeading(plain, '1', false, 'list')).toEqual(circle(false, setDone(true)));
    expect(rowLeading(plain, '3', true, 'list')).toEqual(circle(true, setDone(false)));
  });

  test('list view with a done column: checking moves the card there, unchecking moves it out', () => {
    // Done column last.
    expect(rowLeading(doneLast, '1', false, 'list')).toEqual(circle(false, move(3)));
    expect(rowLeading(doneLast, '3', true, 'list')).toEqual(circle(true, move(2)));
    // Done column in the middle: back to the column just before it.
    expect(rowLeading(doneMiddle, '1', false, 'list')).toEqual(circle(false, move(2)));
    expect(rowLeading(doneMiddle, '3', false, 'list')).toEqual(circle(false, move(2)));
    expect(rowLeading(doneMiddle, '2', true, 'list')).toEqual(circle(true, move(1)));
    // Done column first: back to the first other column.
    expect(rowLeading(doneFirst, '1', true, 'list')).toEqual(circle(true, move(2)));
    expect(rowLeading(doneFirst, '3', false, 'list')).toEqual(circle(false, move(1)));
  });

  test('list view with a done column: the column, not the done flag, checks the circle (R11)', () => {
    // A done card outside the done column: empty, and checking moves it in.
    expect(rowLeading(doneLast, '2', true, 'list')).toEqual(circle(false, move(3)));
    expect(rowLeading(doneMiddle, '1', true, 'list')).toEqual(circle(false, move(2)));
    // A card in the done column without the flag: checked, and unchecking moves it out.
    expect(rowLeading(doneLast, '3', false, 'list')).toEqual(circle(true, move(2)));
    expect(rowLeading(doneFirst, '1', false, 'list')).toEqual(circle(true, move(2)));
  });

  test('columns view without a done column: an arrow to the next column, the circle on the last', () => {
    expect(rowLeading(plain, '1', false, 'columns')).toEqual(next(2));
    expect(rowLeading(plain, '2', true, 'columns')).toEqual(next(3));
    expect(rowLeading(plain, '3', false, 'columns')).toEqual(circle(false, setDone(true)));
    expect(rowLeading(plain, '3', true, 'columns')).toEqual(circle(true, setDone(false)));
  });

  test('columns view, done column last: an empty circle before it, a checked one in it', () => {
    expect(rowLeading(doneLast, '1', false, 'columns')).toEqual(next(2));
    expect(rowLeading(doneLast, '2', false, 'columns')).toEqual(circle(false, move(3)));
    expect(rowLeading(doneLast, '2', true, 'columns')).toEqual(circle(false, move(3)));
    expect(rowLeading(doneLast, '3', true, 'columns')).toEqual(circle(true, move(2)));
    expect(rowLeading(doneLast, '3', false, 'columns')).toEqual(circle(true, move(2)));
  });

  test('columns view, done column in the middle: the last column\'s circle moves to the done column', () => {
    expect(rowLeading(doneMiddle, '1', false, 'columns')).toEqual(circle(false, move(2)));
    expect(rowLeading(doneMiddle, '2', true, 'columns')).toEqual(circle(true, move(1)));
    expect(rowLeading(doneMiddle, '3', false, 'columns')).toEqual(circle(false, move(2)));
    expect(rowLeading(doneMiddle, '3', true, 'columns')).toEqual(circle(false, move(2)));
  });

  test('columns view, done column first', () => {
    expect(rowLeading(doneFirst, '1', true, 'columns')).toEqual(circle(true, move(2)));
    expect(rowLeading(doneFirst, '2', false, 'columns')).toEqual(next(3));
    expect(rowLeading(doneFirst, '3', false, 'columns')).toEqual(circle(false, move(1)));
  });

  test('a lone done column or an unknown column falls back to the done flag', () => {
    for (const view of ['list', 'columns'] as const) {
      expect(rowLeading([stack(1, true)], '1', true, view)).toEqual(circle(true, setDone(false)));
      expect(rowLeading(plain, '9', false, view)).toEqual(circle(false, setDone(true)));
    }
  });

  test('the first done column counts', () => {
    const two = [stack(1), stack(2, true), stack(3, true)];
    expect(rowLeading(two, '1', false, 'list')).toEqual(circle(false, move(2)));
  });
});

test('runLeading goes through setDone or moveCardToColumnEnd', async () => {
  const { session, ids } = await launchPlan();
  const setDone = jest.spyOn(session, 'setDone');
  const moveToEnd = jest.spyOn(session, 'moveCardToColumnEnd');
  const card = ids['Draft the announcement'];
  runLeading(session, card, { kind: 'setDone', done: true });
  expect(setDone).toHaveBeenCalledWith(card, true);
  expect(session.card(card)?.done).toBeTruthy();
  runLeading(session, card, { kind: 'move', columnId: ids['In progress'] });
  expect(moveToEnd).toHaveBeenCalledWith(card, ids['In progress']);
  expect(session.card(card)?.columnId).toBe(ids['In progress']);
  expect(session.cardsOf(ids['In progress']).at(-1)?.id).toBe(card);
});
