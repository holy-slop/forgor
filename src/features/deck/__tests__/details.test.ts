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

test('label options: unassigned board labels, most used first, filtered by the typed text', () => {
  const labels = [{ id: 1, title: 'Alpha', color: '000000' }, { id: 2, title: 'Beta', color: '000000' },
    { id: 3, title: 'Gamma', color: '000000' }];
  const cards = [[2], [2, 3], [3], [3]].map(ids => ({ labels: ids.map(id => labels[id - 1]) }));
  expect(labelOptions(labels, cards, [], '')).toEqual(['Gamma', 'Beta', 'Alpha']);
  expect(labelOptions(labels, cards, ['gamma'], '')).toEqual(['Beta', 'Alpha']);
  expect(labelOptions(labels, cards, [], 'ALP')).toEqual(['Alpha']);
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
