import { DeckBoardController } from '../../../data/deck';
import { createDemoDeckStore } from '../../../data/demo/deckBoard';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { badgeInk, preview, dueChip, boardSelection, saveSelection, dropIndex } from '../board';

test('black or white by relative luminance, with Deck and picker colours', () => {
  expect(badgeInk('00FF00')).toBe('black');
  expect(badgeInk('#00f')).toBe('white');
  expect(badgeInk('777777')).toBe('black');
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
