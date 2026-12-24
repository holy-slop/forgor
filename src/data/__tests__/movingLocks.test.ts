import { setCompleted, type Task, type TaskMap } from '../../model';
import { keepMoving } from '../movingLocks';

const task = (uid: string, extra: Partial<Task> = {}): Task => ({ uid, title: uid, tags: [], completed: false, sortOrder: 1, ...extra });
const map = (...tasks: Task[]): TaskMap => Object.fromEntries(tasks.map((t) => [t.uid, t]));

// trip > hotel (moving to B) > prices; trip > bags; milk
const prev = map(
  task('trip'),
  task('hotel', { parentUid: 'trip' }),
  task('prices', { parentUid: 'hotel' }),
  task('bags', { parentUid: 'trip', sortOrder: 2 }),
  task('milk', { sortOrder: 2 })
);
const locks = { hotel: 'B' };

describe('keepMoving', () => {
  it('a cascade over moving tasks applies to the rest and leaves them as they were', () => {
    const next = setCompleted(prev, 'trip', true, '2026-12-15T12:00:00Z');
    const tasks = keepMoving(prev, next, locks, 'trip')!;
    expect([tasks.trip.completed, tasks.bags.completed]).toEqual([true, true]);
    expect([tasks.hotel, tasks.prices]).toEqual([prev.hotel, prev.prices]);
  });

  it('a deleted parent leaves its moving subtasks in place', () => {
    const { trip: _trip, bags: _bags, hotel: _hotel, prices: _prices, ...next } = prev;
    expect(Object.keys(keepMoving(prev, next, locks, 'trip')!).sort()).toEqual(['hotel', 'milk', 'prices']);
  });

  it('refuses an edit of a moving task, a task put under one, and an edit of nothing else', () => {
    expect(keepMoving(prev, { ...prev, prices: { ...prev.prices, title: 'x' } }, locks, 'prices')).toBeUndefined();
    expect(keepMoving(prev, { ...prev, milk: { ...prev.milk, parentUid: 'prices' } }, locks)).toBeUndefined();
    expect(keepMoving(prev, { ...prev, hotel: { ...prev.hotel, sortOrder: 9 } }, locks)).toBeUndefined();
  });

  it('an edit that touches no moving task is applied as it is', () => {
    const next = { ...prev, milk: { ...prev.milk, title: 'Oat milk' } };
    expect(keepMoving(prev, next, locks, 'milk')).toBe(next);
  });
});
