import { isFiniteNumber, isObject, isPlainObject, isString } from '../guards';

test('shape guards for stored records', () => {
  expect([{}, [], { a: 1 }].map(isObject)).toEqual([true, true, true]);
  expect([null, undefined, 1, 'x'].map(isObject)).toEqual([false, false, false, false]);
  expect(isPlainObject({})).toBe(true);
  expect(isPlainObject([])).toBe(false);
  expect(isPlainObject(null)).toBe(false);
  expect([1, -2.5, 0].map(isFiniteNumber)).toEqual([true, true, true]);
  expect([NaN, Infinity, '1', null].map(isFiniteNumber)).toEqual([false, false, false, false]);
  expect(['', 'a'].map(isString)).toEqual([true, true]);
  expect([1, null].map(isString)).toEqual([false, false]);
});
