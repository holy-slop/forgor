import type { DeckCard, DeckStack } from '../../../data/deck/types';
import { DeckBoardController } from '../../../data/deck';
import { createDemoDeckStore } from '../../../data/demo/deckBoard';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import {
  pageDots, badgeBackground, badgeInk, boardSelection, dropIndex, dueBoundary, dueChip, entryRows, entryStillVisible, insertCard,
  filterCards, hasDoneColumn, loadSelection, preview, refreshBoard, rememberSelection, runLeading, rowLeading, saveSelection,
  type LeadingAction,
} from '../board';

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

test('persist per board across list switch, resolve temp IDs and fall back after deletion', async () => {
  const meta = new LocalMeta(new MemoryKeyValueStore());
  await saveSelection(meta, 1, 'columns', -2);
  expect(await meta.getBoardPrefs(1)).toBeNull();
  const id = boardSelection(-2, [1, 4], () => 4);
  await saveSelection(meta, 1, 'list', id);
  expect(await meta.getBoardPrefs(1)).toEqual({ view: 'list', currentStackId: 4 });
  expect(await meta.getBoardPrefs(2)).toBeNull();
  expect(boardSelection(4, [1], Number)).toBe(1);
  expect(boardSelection(undefined, [], Number)).toBeUndefined();
});

test('convert SwiftUI gaps to final indices, skip no-ops', () => {
  expect([0,1,2,3].map(to => dropIndex(1, to))).toEqual([0, undefined, undefined, 2]);
});

test('demo column and draft can be created together, then reopened after a move', async () => {
  const api = createDemoDeckStore();
  const [board] = await api.listBoards();
  const controller = new DeckBoardController(api, board);
  const meta = new LocalMeta(new MemoryKeyValueStore());
  await controller.refresh();
  const temp = controller.createStack('Review');
  const card = controller.createCard(temp, 'first');
  controller.updateCard(card, { title: 'second' });
  controller.moveStack(temp, 0);
  await controller.flush();
  const stacks = controller.getSnapshot().stacks;
  const id = boardSelection(temp, stacks.map(s => s.id), n => controller.resolveId(n));
  await saveSelection(meta, board.id, 'columns', id);
  const reopened = new DeckBoardController(api, board);
  await reopened.refresh();
  expect(reopened.getSnapshot().stacks[0].id).toBe(id);
  expect(await meta.getBoardPrefs(board.id)).toEqual({ view: 'columns', currentStackId: id });
  expect(reopened.cardsOf(id)[0].title).toBe('second');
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

test('pending selection survives leaving and resolves without a mounted screen', async () => {
  const api = createDemoDeckStore();
  const [board] = await api.listBoards();
  const ctl = new DeckBoardController(api, board);
  const meta = new LocalMeta(new MemoryKeyValueStore());
  await ctl.refresh();
  const temp = ctl.createStack('Review');
  const saved = rememberSelection(meta, ctl, 'columns', temp);
  expect((await loadSelection(meta, ctl))?.currentStackId).toBe(temp);
  await saved;
  expect(await meta.getBoardPrefs(board.id)).toEqual({ view: 'columns', currentStackId: ctl.resolveId(temp) });
});

test('insert at the edited row gap even through temporary IDs', async () => {
  const api = createDemoDeckStore();
  const [board] = await api.listBoards();
  const ctl = new DeckBoardController(api, board);
  await ctl.refresh();
  const stack = ctl.getSnapshot().stacks[0];
  const first = insertCard(ctl, stack.id, 1, 'first');
  insertCard(ctl, stack.id, 2, 'second');
  expect(ctl.cardsOf(stack.id)[1].id).toBe(first);
  await ctl.flush();
  await ctl.refresh();
  expect(ctl.cardsOf(stack.id).slice(1, 3).map(c => c.title)).toEqual(['first', 'second']);
});

test('due boundaries use next local midnight or exact instant', () => {
  expect(dueBoundary('2026-07-04')).toBe(new Date(2026,6,5).getTime());
  expect(dueBoundary('2026-07-04T12:00:00Z')).toBe(Date.UTC(2026,6,4,12));
});

test('retiring draft keeps its key through create and focus transfer in either direction', async () => {
  const api = createDemoDeckStore();
  const ctl = new DeckBoardController(api, (await api.listBoards())[0]);
  await ctl.refresh();
  const stack = ctl.getSnapshot().stacks[0];
  const id = insertCard(ctl, stack.id, 1, 'draft');
  const previous = { uid: 'old', index: 1, card: id, initial: '' };
  const blank = { uid: 'new', index: 2, initial: '' };
  const rows = () => entryRows(ctl, ctl.cardsOf(stack.id), previous, blank);
  expect(rows().slice(1, 3)).toEqual([previous, blank]);
  await ctl.flush();
  expect(rows().slice(1, 3)).toEqual([previous, blank]);
  const back = entryRows(ctl, ctl.cardsOf(stack.id), blank, previous);
  expect(back.slice(1, 3)).toEqual([previous, blank]);
  expect(back.length).toBe(stack.cards.length + 2);
});

test('a later selection wins over pending creation', async () => {
  const api = createDemoDeckStore();
  const ctl = new DeckBoardController(api, (await api.listBoards())[0]);
  await ctl.refresh();
  const meta = new LocalMeta(new MemoryKeyValueStore());
  const first = ctl.getSnapshot().stacks[0].id;
  const saving = rememberSelection(meta, ctl, 'columns', ctl.createStack('Review'));
  await rememberSelection(meta, ctl, 'list', first);
  await saving;
  expect(await loadSelection(meta, ctl)).toEqual({ view: 'list', currentStackId: first });
});

test.each(['move', 'delete'])('inline entry releases Add on remote card %s', async action => {
  const api = createDemoDeckStore();
  const [board] = await api.listBoards();
  const ctl = new DeckBoardController(api, board);
  await ctl.refresh();
  const [stack, other] = ctl.getSnapshot().stacks;
  const card = stack.cards[0];
  const field = { uid: 'back', card: card.id, index: 0, initial: card.title };
  const rows = () => entryRows(ctl, ctl.cardsOf(stack.id), undefined, field);
  expect(rows()).toContain(field);
  const ref = { boardId: board.id, stackId: stack.id, cardId: card.id };
  if (action === 'move') await api.moveCard(ref, { stackId: other.id, order: 0 });
  else await api.deleteCard(ref);
  await ctl.refresh();
  expect(rows()).not.toContain(field);
  expect(entryStillVisible(ctl, stack.id, field)).toBe(false);
});

test('page dots keep the active column visible on wide boards, without an add page', () => {
  expect(pageDots(3, 1)).toEqual([0, 1, 2]);
  expect(pageDots(12, 0)).toEqual([0, 1, 2, 3, 4]);
  expect(pageDots(12, 6)).toEqual([4, 5, 6, 7, 8]);
  expect(pageDots(12, 11)).toEqual([7, 8, 9, 10, 11]);
});

test('filterCards matches title and description ignoring case and diacritics', () => {
  const card = (id: number, title: string, description = '') => ({ id, title, description }) as DeckCard;
  const cards = [card(1, 'Café menu'), card(2, 'Plan', 'Ask the STRASSE team'), card(3, 'Other', 'nothing here')];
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

test.each(['flush', 'refresh'] as const)('board and card refresh handle a rejected %s', async method => {
  const api = createDemoDeckStore();
  const controller = new DeckBoardController(api, (await api.listBoards())[0]);
  jest.spyOn(controller, method).mockRejectedValueOnce(new Error('unavailable'));
  const notify = jest.fn();
  await expect(refreshBoard(controller, notify)).resolves.toBeUndefined();
  expect(notify).toHaveBeenCalledWith('Could not refresh the board. Try again.');
});

test('hasDoneColumn true when any stack isDoneColumn', () => {
  const stack = (id: number, isDoneColumn?: boolean) => ({ id, title: 'S', order: id, isDoneColumn }) as DeckStack;
  expect(hasDoneColumn([])).toBe(false);
  expect(hasDoneColumn([stack(1), stack(2, false)])).toBe(false);
  expect(hasDoneColumn([stack(1), stack(2, true)])).toBe(true);
});

describe('rowLeading: the control before a card row\'s title (owner request after stage 4)', () => {
  const stack = (id: number, isDoneColumn = false) => ({ id, title: 'S' + id, order: id, cards: [], isDoneColumn }) as DeckStack;
  const plain = [stack(1), stack(2), stack(3)];
  const doneLast = [stack(1), stack(2), stack(3, true)];
  const doneMiddle = [stack(1), stack(2, true), stack(3)];
  const doneFirst = [stack(1, true), stack(2), stack(3)];
  const move = (stackId: number): LeadingAction => ({ kind: 'move', stackId });
  const setDone = (done: boolean): LeadingAction => ({ kind: 'setDone', done });
  const circle = (checked: boolean, action: LeadingAction) => ({ kind: 'circle', checked, action });
  const next = (stackId: number) => ({ kind: 'next', action: move(stackId) });

  test('list view without a done column: the circle toggles Deck\'s done flag', () => {
    expect(rowLeading(plain, 1, false, 'list')).toEqual(circle(false, setDone(true)));
    expect(rowLeading(plain, 3, true, 'list')).toEqual(circle(true, setDone(false)));
  });

  test('list view with a done column: checking moves the card there, unchecking moves it out', () => {
    // Done column last.
    expect(rowLeading(doneLast, 1, false, 'list')).toEqual(circle(false, move(3)));
    expect(rowLeading(doneLast, 3, true, 'list')).toEqual(circle(true, move(2)));
    // Done column in the middle: back to the column just before it.
    expect(rowLeading(doneMiddle, 1, false, 'list')).toEqual(circle(false, move(2)));
    expect(rowLeading(doneMiddle, 3, false, 'list')).toEqual(circle(false, move(2)));
    expect(rowLeading(doneMiddle, 2, true, 'list')).toEqual(circle(true, move(1)));
    // Done column first: back to the first other column.
    expect(rowLeading(doneFirst, 1, true, 'list')).toEqual(circle(true, move(2)));
    expect(rowLeading(doneFirst, 3, false, 'list')).toEqual(circle(false, move(1)));
  });

  test('list view with a done column: the column, not the done flag, checks the circle (R11)', () => {
    // A done card outside the done column: empty, and checking moves it in.
    expect(rowLeading(doneLast, 2, true, 'list')).toEqual(circle(false, move(3)));
    expect(rowLeading(doneMiddle, 1, true, 'list')).toEqual(circle(false, move(2)));
    // A card in the done column without the flag: checked, and unchecking moves it out.
    expect(rowLeading(doneLast, 3, false, 'list')).toEqual(circle(true, move(2)));
    expect(rowLeading(doneFirst, 1, false, 'list')).toEqual(circle(true, move(2)));
  });

  test('columns view without a done column: an arrow to the next column, the circle on the last', () => {
    expect(rowLeading(plain, 1, false, 'columns')).toEqual(next(2));
    expect(rowLeading(plain, 2, true, 'columns')).toEqual(next(3));
    expect(rowLeading(plain, 3, false, 'columns')).toEqual(circle(false, setDone(true)));
    expect(rowLeading(plain, 3, true, 'columns')).toEqual(circle(true, setDone(false)));
  });

  test('columns view, done column last: an empty circle before it, a checked one in it', () => {
    expect(rowLeading(doneLast, 1, false, 'columns')).toEqual(next(2));
    expect(rowLeading(doneLast, 2, false, 'columns')).toEqual(circle(false, move(3)));
    expect(rowLeading(doneLast, 2, true, 'columns')).toEqual(circle(false, move(3)));
    expect(rowLeading(doneLast, 3, true, 'columns')).toEqual(circle(true, move(2)));
    expect(rowLeading(doneLast, 3, false, 'columns')).toEqual(circle(true, move(2)));
  });

  test('columns view, done column in the middle: the last column\'s circle moves to the done column', () => {
    expect(rowLeading(doneMiddle, 1, false, 'columns')).toEqual(circle(false, move(2)));
    expect(rowLeading(doneMiddle, 2, true, 'columns')).toEqual(circle(true, move(1)));
    expect(rowLeading(doneMiddle, 3, false, 'columns')).toEqual(circle(false, move(2)));
    expect(rowLeading(doneMiddle, 3, true, 'columns')).toEqual(circle(false, move(2)));
  });

  test('columns view, done column first', () => {
    expect(rowLeading(doneFirst, 1, true, 'columns')).toEqual(circle(true, move(2)));
    expect(rowLeading(doneFirst, 2, false, 'columns')).toEqual(next(3));
    expect(rowLeading(doneFirst, 3, false, 'columns')).toEqual(circle(false, move(1)));
  });

  test('a lone done column or an unknown column falls back to the done flag', () => {
    for (const view of ['list', 'columns'] as const) {
      expect(rowLeading([stack(1, true)], 1, true, view)).toEqual(circle(true, setDone(false)));
      expect(rowLeading(plain, 9, false, view)).toEqual(circle(false, setDone(true)));
    }
  });

  test('the first done column counts', () => {
    const two = [stack(1), stack(2, true), stack(3, true)];
    expect(rowLeading(two, 1, false, 'list')).toEqual(circle(false, move(2)));
  });
});

test('runLeading goes through setDone or moveCardToStackEnd', async () => {
  const api = createDemoDeckStore();
  const controller = new DeckBoardController(api, (await api.listBoards())[0]);
  await controller.refresh();
  const setDone = jest.spyOn(controller, 'setDone');
  const moveToEnd = jest.spyOn(controller, 'moveCardToStackEnd');
  const [todo, doing] = controller.getSnapshot().stacks;
  const card = todo.cards[0].id;
  runLeading(controller, card, { kind: 'setDone', done: true });
  expect(setDone).toHaveBeenCalledWith(card, true);
  runLeading(controller, card, { kind: 'move', stackId: doing.id });
  expect(moveToEnd).toHaveBeenCalledWith(card, doing.id);
  expect(controller.card(card)?.stackId).toBe(doing.id);
  await controller.flush();
});
