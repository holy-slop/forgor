import { labelColor } from '../shownColor';

/** iOS. Android: `oddColors.android.test.tsx`. */

test('a label with a colour is shown in it', () => {
  expect(['FF0000', '#abcdef', 'f00', '0082c980'].map(labelColor)).toEqual(['#FF0000', '#abcdef', '#f00', '#0082c980']);
});

test.each(['', null, undefined, 'xyz', '#', '12345', 'red'])('a label with the colour %j is grey', color => {
  expect(labelColor(color)).toBe('#8E8E93');
});
