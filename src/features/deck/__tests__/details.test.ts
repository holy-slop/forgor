import type { Card } from '../../../model';
import {
  cardDraftOf, cardDueToPicker, cardWrites, commentAge, labelColorOf, labelIdsOf, labelOptions, labelTitles, pickerToCardDue,
  type CardDraft,
} from '../details';
import { dueParts, setDay, setTime, toggleTime } from '../../tasks/details/dueLogic';

/** A label of board `b`. */
const label = (id: string, title: string, color: string) => ({ id, boardId: 'b', title, color });

test('comment ages handle clock skew, invalid dates and boundaries', () => {
  const age = (seconds: number) => commentAge(new Date(0).toISOString(), seconds * 1000);
  expect([-1, 59, 60, 3599, 3600, 86400, 172800].map(age))
    .toEqual(['Just now', 'Just now', '1 minute ago', '59 minutes ago', '1 hour ago', '1 day ago', '2 days ago']);
  expect(commentAge('', 0)).toBe('');
});

test('labels map ids to titles and titles back to ids, ignoring case and spaces', () => {
  const labels = [label('1', 'To review', '317CCC'), label('3', 'Bug', '#FF0000')];
  expect(labelTitles(labels, ['3', '1', '9'])).toEqual(['Bug', 'To review']);
  expect(labelIdsOf(labels, [' to REVIEW ', 'bug', 'unknown', 'BUG'])).toEqual(['1', '3']);
  expect(labelColorOf(labels, ' bug ')).toBe('#FF0000');
  expect(labelColorOf(labels, 'none')).toBeUndefined();
});

describe('labels that differ only in case', () => {
  const labels = [label('1', 'Bug', 'FF0000'), label('2', 'bug', '00FF00'), label('3', 'X', '0000FF')];
  test('exact titles map first, so each keeps its own id', () => {
    expect(labelIdsOf(labels, ['Bug', 'bug', 'X'], ['1', '2'])).toEqual(['1', '2', '3']);
    expect(labelIdsOf(labels, ['bug', 'X'], ['2'])).toEqual(['2', '3']);
    expect(labelIdsOf(labels, ['bug'], ['1', '2'])).toEqual(['2']);
    expect(labelIdsOf(labels, ['Bug'], ['1', '2'])).toEqual(['1']);
    expect(labelColorOf(labels, 'bug')).toBe('#00FF00');
  });
  test('an applied id keeps its identity when only a loose match is left', () => {
    // An applied id whose title matches only loosely keeps that id rather than jumping to another.
    expect(labelIdsOf(labels, [' BUG '], ['2'])).toEqual(['2']);
    expect(labelIdsOf(labels, [' BUG '], [])).toEqual(['1']);
  });
  test('both variants stay in the options', () => {
    const cards = [{ labelIds: ['1'] }];
    expect(labelOptions(labels, cards, ['Bug'], '', [])).toEqual(['bug', 'X']);
    expect(labelOptions(labels, cards, [], 'BU', [])).toEqual(['Bug', 'bug']);
  });
});

test('label options put recently used labels of this board first, then the most used', () => {
  const labels = [label('1', 'Alpha', '000000'), label('2', 'Beta', '000000'), label('3', 'Gamma', '000000')];
  const cards = [['2'], ['2', '3'], ['3'], ['3']].map(labelIds => ({ labelIds }));
  expect(labelOptions(labels, cards, [], '', ['Other board', 'Alpha', 'alpha'])).toEqual(['Alpha', 'Gamma', 'Beta']);
  expect(labelOptions(labels, cards, ['Alpha'], '', ['Alpha'])).toEqual(['Gamma', 'Beta']);
});

test('label options: unassigned board labels, most used first, filtered by the typed text', () => {
  const labels = [label('1', 'Alpha', '000000'), label('2', 'Beta', '000000'), label('3', 'Gamma', '000000')];
  const cards = [['2'], ['2', '3'], ['3'], ['3']].map(labelIds => ({ labelIds }));
  expect(labelOptions(labels, cards, [], '', [])).toEqual(['Gamma', 'Beta', 'Alpha']);
  expect(labelOptions(labels, cards, ['Gamma'], '', [])).toEqual(['Beta', 'Alpha']);
  expect(labelOptions(labels, cards, [], 'ALP', [])).toEqual(['Alpha']);
});

test('round-trips an all-day and a timed due', () => {
  for (const due of ['2026-12-24', '2026-12-24T09:30:00.000Z', '2027-01-01T00:00:00.000Z']) {
    expect(cardDueToPicker(due)).toBe(due);
    expect(pickerToCardDue(cardDueToPicker(due))).toBe(due);
  }
  // What the picker itself writes also survives the trip.
  const timed = setTime('2026-12-24', 9, 30);
  expect(pickerToCardDue(cardDueToPicker(timed))).toBe(timed);
  expect(dueParts(cardDueToPicker('2026-12-24'))?.timed).toBe(false);
  expect(dueParts(cardDueToPicker('2026-12-24T09:30:00.000Z'))?.timed).toBe(true);
  expect(setDay(cardDueToPicker('2026-12-24'), '2026-12-25')).toBe('2026-12-25');
  expect(toggleTime('2026-12-24', false, new Date())).toBe('2026-12-24');
});

test('null and undefined map to each other', () => {
  expect(cardDueToPicker(null)).toBeUndefined();
  expect(pickerToCardDue(undefined)).toBeNull();
  expect(pickerToCardDue('')).toBeNull();
});

describe('cardWrites', () => {
  const d: CardDraft = { title: 'Card', description: 'Body\n', due: null, labelIds: ['1', '2'], columnId: 'c10', done: false };

  test('no changes, and the same labels in another order, write nothing', () => {
    expect(cardWrites(d, { ...d })).toEqual([]);
    expect(cardWrites(d, { ...d, labelIds: ['2', '1'] })).toEqual([]);
    expect(cardWrites(d, { ...d, description: 'Body\n' })).toEqual([]);
  });

  test('orders writes fields, description, labels, done, move', () => {
    const draft: CardDraft = { title: ' New ', description: 'Changed', due: '2026-01-01', labelIds: ['2', '3'], columnId: 'c11', done: true };
    expect(cardWrites(d, draft)).toEqual([
      { kind: 'fields', patch: { title: 'New', due: '2026-01-01' } },
      { kind: 'description', markdown: 'Changed' },
      { kind: 'label', labelId: '1', on: false },
      { kind: 'label', labelId: '3', on: true },
      { kind: 'done', done: true },
      { kind: 'move', columnId: 'c11' },
    ]);
  });

  test('a blank or untouched untrimmed title writes nothing; clearing a due writes null', () => {
    expect(cardWrites(d, { ...d, title: '   ' })).toEqual([]);
    const base = { ...d, title: ' X ', due: '2026-01-01' };
    expect(cardWrites(base, { ...base })).toEqual([]);
    expect(cardWrites(base, { ...base, due: null })).toEqual([{ kind: 'fields', patch: { due: null } }]);
    expect(cardWrites(d, { ...d, labelIds: ['1', '2', '3', '3'] })).toEqual([{ kind: 'label', labelId: '3', on: true }]);
  });

  test('cardDraftOf maps a card', () => {
    const card = { title: 'T', description: 'D', due: null, columnId: 'c4', done: '2026-01-01T00:00:00Z', labelIds: ['7'] } as Card;
    expect(cardDraftOf(card)).toEqual({ title: 'T', description: 'D', due: null, labelIds: ['7'], columnId: 'c4', done: true });
  });
});
