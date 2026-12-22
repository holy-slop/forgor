import { cardDueToPicker, commentAge, labelChoices, changeDue, pickerToCardDue, titleSession } from '../details';
import { dueParts, setDay, setTime, toggleTime } from '../../tasks/details/dueLogic';

test('comment ages handle clock skew, invalid dates and boundaries', () => {
  const age = (seconds: number) => commentAge(new Date(0).toISOString(), seconds * 1000);
  expect([-1, 59, 60, 3599, 3600, 86400, 172800].map(age))
    .toEqual(['Just now', 'Just now', '1 minute ago', '59 minutes ago', '1 hour ago', '1 day ago', '2 days ago']);
  expect(commentAge('', 0)).toBe('');
});

test('picker follows optimistic assignments by ID in board order', () => {
  const a = { id: -1, title: 'new', color: 'FFFFFF' };
  const b = { ...a, id: 2 };
  expect(labelChoices([a, b], [{ ...a, title: 'old' }, a])).toEqual([
    { label: a, selected: true }, { label: b, selected: false },
  ]);
  expect(labelChoices([a], [b])[0].selected).toBe(false);
});

test('date and time are independent local components, date off clears both', () => {
  const day = new Date(2026, 2, 8, 0, 10);
  const clock = new Date(2025, 1, 3, 18, 30, 20);
  const due = changeDue(null, 'date', day);
  expect(due).toBe('2026-03-08');
  const timed = changeDue(due, 'time', clock);
  expect(timed).toBe(new Date(2026, 2, 8, 18, 30).toISOString());
  expect(changeDue(timed, 'date', new Date(2026, 10, 4))).toBe(new Date(2026, 10, 4, 18, 30).toISOString());
  expect(changeDue(timed, 'time')).toBe(due);
  expect(changeDue(timed, 'date')).toBeNull();
  expect(changeDue(due, 'time', new Date(2026, 1, 1, 23, 59))).toBe(due);
});

test('an unchanged title keeps its surrounding whitespace on blur', () => {
  const controller = { card: () => ({ title: ' old ' }), updateCard: jest.fn(), recoverTitle: jest.fn() };
  const session = titleSession(controller, 1);
  session.finish({ value: ' old ' });
  expect(controller.updateCard).not.toHaveBeenCalled();
  session.finish({ value: ' new ' });
  expect(controller.updateCard).toHaveBeenCalledWith(1, { title: 'new' });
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
