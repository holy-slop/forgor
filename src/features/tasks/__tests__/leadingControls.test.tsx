import { act } from 'react';
import { createRoot } from 'test-renderer';

import { LeadingControl, LeadingMark } from '../../deck/RowLeading';
import { CompletionCircle, SelectionCircle } from '../TaskRowControls';
import { EMPTY_CIRCLE, leadingOffset } from '../../../ui/leading';

/**
 * Task 17b (owner request, stage 6): the empty completion circle is a darker grey, and every row's
 * leading control is moved down onto the middle of the title's first line, by the same offset.
 */

let mockFontScale = 1;
jest.mock('react-native', () => ({
  useWindowDimensions: () => ({ fontScale: mockFontScale }),
  PlatformColor: (name: string) => 'platform:' + name,
}));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => key === 'Animation' ? { snappy: () => 'snappy' }
    : key === 'animation' ? (curve: unknown, value: unknown) => ({ animation: value })
    : (value: unknown) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => new Proxy({}, { get: (_, key) => key }));

type Root = ReturnType<typeof createRoot>;
let root: Root;
afterEach(async () => {
  await act(async () => root.unmount());
  mockFontScale = 1;
});

async function render(element: React.ReactElement) {
  root = createRoot();
  await act(async () => root.render(element));
  return root.container.queryAll(i => i.type === 'Image').map(i => i.props);
}

const circle = (completed: boolean) =>
  <CompletionCircle uid="a" title="Milk" completed={completed} color="#FF9500" onToggle={() => {}} />;
const columns = [{ id: 'todo', title: 'To do' }, { id: 'done', title: 'Done', isDoneColumn: true }];
const arrow = <LeadingControl id="7" title="Card" leading={{ kind: 'next', action: { kind: 'move', columnId: 'done' } }}
  columns={columns} accent="#0082C9" onPress={() => {}} />;
const cardCircle = <LeadingControl id="7" title="Card"
  leading={{ kind: 'circle', checked: false, action: { kind: 'setDone', done: true } }}
  columns={columns} accent="#0082C9" onPress={() => {}} />;
const draftCircle = (checked: boolean) =>
  <LeadingMark leading={{ kind: 'circle', checked, action: { kind: 'setDone', done: !checked } }} accent="#0082C9" />;
const selection = <SelectionCircle selected={false} color="#FF9500" />;
const draftArrow = <LeadingMark leading={{ kind: 'next', action: { kind: 'move', columnId: 'done' } }} accent="#0082C9" />;

test('the empty circle is systemGray2, a darker grey that adapts to dark mode', async () => {
  expect(EMPTY_CIRCLE).toBe('platform:systemGray2');
  expect(await render(circle(false))).toEqual([expect.objectContaining({ systemName: 'circle', size: 22, color: EMPTY_CIRCLE })]);
});

test('the checked circle keeps the list colour', async () => {
  expect(await render(circle(true))).toEqual([
    expect.objectContaining({ systemName: 'largecircle.fill.circle', size: 22, color: '#FF9500' })]);
});

test('the draft row and the card row use the same grey', async () => {
  expect(await render(draftCircle(false))).toEqual([expect.objectContaining({ systemName: 'circle', color: EMPTY_CIRCLE })]);
  await act(async () => root.unmount());
  expect(await render(cardCircle)).toEqual([expect.objectContaining({ systemName: 'circle', color: EMPTY_CIRCLE })]);
  await act(async () => root.unmount());
  expect(await render(draftCircle(true))).toEqual([expect.objectContaining({ color: '#0082C9' })]);
});

test('the (->) stays in the board colour', async () => {
  expect(await render(arrow)).toEqual([expect.objectContaining({ systemName: 'arrow.right.circle', size: 22, color: '#0082C9' })]);
});

test.each([1, 1.353, 3.571])('every leading control carries the same offset (font scale %s)', async scale => {
  mockFontScale = scale;
  const expected = { offset: { y: leadingOffset(scale) } };
  for (const element of [circle(false), circle(true), selection, arrow, cardCircle, draftCircle(false), draftCircle(true), draftArrow]) {
    const images = await render(element);
    expect(images).toHaveLength(1);
    expect(images[0].modifiers).toContainEqual(expected);
    await act(async () => root.unmount());
  }
  root = createRoot();
});

test('the offset centres a 22 pt symbol on the first line of body text, at every Dynamic Type size', () => {
  // React Native's font scale per content size category, and the body size iOS uses there.
  expect([0.823, 0.882, 0.941, 1, 1.118, 1.235, 1.353].map(leadingOffset)).toEqual([3, 2, 2, 2, 1, 0, 0]);
  expect([1.786, 2.143, 2.643, 3.143, 3.571].map(leadingOffset)).toEqual([-2, -4, -6, -9, -11]);
  // An unlisted scale uses the nearest category.
  expect(leadingOffset(1.05)).toBe(2);
  expect(leadingOffset(5)).toBe(-11);
});
