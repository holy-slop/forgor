import { formatDue } from '../../../ui/dateFormat';
import { formatValue, NONE } from '../format';

const now = new Date(2026, 11, 24, 12);

test('an empty value is None', () => {
  for (const value of [undefined, null, '', []]) expect(formatValue('url', value, { now })).toBe(NONE);
  expect(formatValue('schedule', { due: undefined, start: undefined, recurrence: undefined }, { now })).toBe(NONE);
});

test('a schedule reads as its due date, start and repeat, through the app’s date formatting', () => {
  const schedule = {
    due: '2027-03-05',
    start: '2027-03-01',
    recurrence: { kind: 'structured', frequency: 'weekly', interval: 1, end: { kind: 'never' } },
  };
  expect(formatValue('schedule', schedule, { now })).toBe(
    `${formatDue('2027-03-05', now)}, Starts ${formatDue('2027-03-01', now)}, Repeats Weekly`,
  );
  expect(formatValue('schedule', { due: '2026-12-25' }, { now })).toBe('Tomorrow');
  expect(formatValue('schedule', { due: '2026-12-25', recurrence: { kind: 'custom', raw: 'FREQ=HOURLY' } }, { now }))
    .toBe('Tomorrow, Repeats (Custom)');
});

test('a card’s due date uses the date formatting too', () => {
  expect(formatValue('duedate', '2026-12-24T15:00:00.000Z', { now })).toBe(formatDue('2026-12-24T15:00:00.000Z', now));
  expect(formatValue('duedate', null, { now })).toBe(NONE);
});

test('tags are joined, by name for Deck tags', () => {
  expect(formatValue('tags', ['home', 'errand'])).toBe('home, errand');
  expect(formatValue('labels', [{ id: 1, title: 'Bug' }, { id: 2, title: 'UI' }])).toBe('Bug, UI');
});

test('a parent shows by its title when known; colours as hex; text as itself', () => {
  expect(formatValue('parentUid', 'p1', { taskTitle: (uid) => (uid === 'p1' ? 'Groceries' : undefined) })).toBe('Groceries');
  expect(formatValue('parentUid', 'p2', { taskTitle: () => undefined })).toBe('p2');
  expect(formatValue('parentUid', undefined)).toBe(NONE);
  expect(formatValue('color', 'ff9500')).toBe('#FF9500');
  expect(formatValue('displayName', 'Work')).toBe('Work');
});
