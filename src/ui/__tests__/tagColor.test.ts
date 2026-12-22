import { TAG_PALETTE, tagColor } from '../tagColor';

const labels = [
  { title: 'home', color: '00FF00' },
  { title: 'Home', color: '#112233' },
  { title: 'Work', color: 'FF0000' },
];

test('tagColor returns the first board label colour', () => {
  expect(tagColor('home', labels)).toBe('#00FF00');
  expect(tagColor('Work', [{ title: 'Work', color: '#abcdef' }])).toBe('#abcdef');
});
test('tagColor matches case and surrounding spaces', () => {
  expect(tagColor('  Home ', labels)).toBe('#00FF00');
  expect(tagColor('work', [{ title: ' WORK ', color: 'FF0000' }])).toBe('#FF0000');
});
test('tagColor is stable and in the palette', () => {
  const a = tagColor('errands', []);
  expect(tagColor('errands', [])).toBe(a);
  expect(tagColor('  Errands ', [])).toBe(a);
  expect(TAG_PALETTE).toContain(a);
  expect(TAG_PALETTE.length).toBeGreaterThanOrEqual(10);
  const seen = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(t => tagColor(t, [])));
  expect(seen.size).toBeGreaterThan(1);
});
