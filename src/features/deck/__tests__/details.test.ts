import { cardDueToPicker, commentAge, labelColorOf, labelIdsOf, labelOptions, labelTitles, pickerToCardDue } from '../details';
import { dueParts, setDay, setTime, toggleTime } from '../../tasks/details/dueLogic';

test('comment ages handle clock skew, invalid dates and boundaries', () => {
  const age = (seconds: number) => commentAge(new Date(0).toISOString(), seconds * 1000);
  expect([-1, 59, 60, 3599, 3600, 86400, 172800].map(age))
    .toEqual(['Just now', 'Just now', '1 minute ago', '59 minutes ago', '1 hour ago', '1 day ago', '2 days ago']);
  expect(commentAge('', 0)).toBe('');
});

test('labels map ids to titles and titles back to ids, ignoring case and spaces', () => {
  const labels = [{ id: 1, title: 'To review', color: '317CCC' }, { id: -3, title: 'Bug', color: 'FF0000' }];
  expect(labelTitles(labels, [-3, 1, 9])).toEqual(['Bug', 'To review']);
  expect(labelIdsOf(labels, [' to REVIEW ', 'bug', 'unknown', 'BUG'])).toEqual([1, -3]);
  expect(labelColorOf(labels, ' bug ')).toBe('#FF0000');
  expect(labelColorOf(labels, 'none')).toBeUndefined();
});

describe('labels that differ only in case', () => {
  const labels = [{ id: 1, title: 'Bug', color: 'FF0000' }, { id: 2, title: 'bug', color: '00FF00' },
    { id: 3, title: 'X', color: '0000FF' }];
  test('exact titles map first, so each keeps its own id', () => {
    expect(labelIdsOf(labels, ['Bug', 'bug', 'X'], [1, 2])).toEqual([1, 2, 3]);
    expect(labelIdsOf(labels, ['bug', 'X'], [2])).toEqual([2, 3]);
    expect(labelIdsOf(labels, ['bug'], [1, 2])).toEqual([2]);
    expect(labelIdsOf(labels, ['Bug'], [1, 2])).toEqual([1]);
    expect(labelColorOf(labels, 'bug')).toBe('#00FF00');
  });
  test('an applied id keeps its identity when only a loose match is left', () => {
    // An applied id whose title matches only loosely keeps that id rather than jumping to another.
    expect(labelIdsOf(labels, [' BUG '], [2])).toEqual([2]);
    expect(labelIdsOf(labels, [' BUG '], [])).toEqual([1]);
  });
  test('both variants stay in the options', () => {
    const cards = [{ labels: [labels[0]] }];
    expect(labelOptions(labels, cards, ['Bug'], '', [])).toEqual(['bug', 'X']);
    expect(labelOptions(labels, cards, [], 'BU', [])).toEqual(['Bug', 'bug']);
  });
});

test('label options put recently used labels of this board first, then the most used', () => {
  const labels = [{ id: 1, title: 'Alpha', color: '000000' }, { id: 2, title: 'Beta', color: '000000' },
    { id: 3, title: 'Gamma', color: '000000' }];
  const cards = [[2], [2, 3], [3], [3]].map(ids => ({ labels: ids.map(id => labels[id - 1]) }));
  expect(labelOptions(labels, cards, [], '', ['Other board', 'Alpha', 'alpha'])).toEqual(['Alpha', 'Gamma', 'Beta']);
  expect(labelOptions(labels, cards, ['Alpha'], '', ['Alpha'])).toEqual(['Gamma', 'Beta']);
});

test('label options: unassigned board labels, most used first, filtered by the typed text', () => {
  const labels = [{ id: 1, title: 'Alpha', color: '000000' }, { id: 2, title: 'Beta', color: '000000' },
    { id: 3, title: 'Gamma', color: '000000' }];
  const cards = [[2], [2, 3], [3], [3]].map(ids => ({ labels: ids.map(id => labels[id - 1]) }));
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
