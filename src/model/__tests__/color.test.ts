import { sameColor } from '../color';

// Pure, so logic modules (Home operations) can compare colours without importing UI code.
test('sameColor ignores letter case, a leading # and an opaque alpha', () => {
  expect(sameColor('#ff3b30', 'FF3B30')).toBe(true);
  expect(sameColor('ff3b30ff', '#FF3B30')).toBe(true);
  expect(sameColor(undefined, '')).toBe(true);
  // A tag stored from a server that gave none.
  expect(sameColor(null, '')).toBe(true);
  expect(sameColor('#ff3b30', '#ff3b31')).toBe(false);
  expect(sameColor('ff3b3080', 'ff3b30')).toBe(false);
  expect(sameColor(undefined, '#000000')).toBe(false);
});
