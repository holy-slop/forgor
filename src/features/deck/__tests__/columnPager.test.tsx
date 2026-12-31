import { act, useLayoutEffect } from 'react';
import { createRoot } from 'test-renderer';

import type { ColumnView } from '../../../data/store/boardSession';
import { ColumnPager } from '../ColumnPager';

/** The position state and what the pager wrote to it. */
const mockPosition: { value?: string | null; writes: (string | null)[] } = { writes: [] };
jest.mock('react-native', () => ({ useWindowDimensions: () => ({ width: 402, fontScale: 1 }) }));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => key === 'scrollPosition'
    ? (state: object, options: object) => ({ scrollPosition: { state, ...options } })
    : (value: unknown) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => new Proxy({
  useNativeState: (initial: string) => jest.requireActual('react').useState(() => {
    mockPosition.value = initial;
    return {
      get value() { return mockPosition.value; },
      set(id: string) {
        mockPosition.value = id;
        mockPosition.writes.push(id);
      },
    };
  })[0],
}, { get: (obj, key) => Reflect.get(obj, key) ?? key }));

type Root = ReturnType<typeof createRoot>;
const mounted = new Set<Root>();
afterEach(async () => {
  for (const root of mounted) await act(async () => root.unmount());
  mounted.clear();
  mockPosition.writes = [];
});

const columnsOf = (...ids: string[]) => ids.map(id => ({ id, title: id, cards: [] }) as unknown as ColumnView);
const THREE = columnsOf('a', 'b', 'c');

async function renderPager(current: string, extra: Partial<Parameters<typeof ColumnPager>[0]> = {}) {
  const onSelect = jest.fn();
  const root = createRoot();
  mounted.add(root);
  const show = (id: string, columns = THREE) => act(async () => root.render(
    <ColumnPager columns={columns} current={id} onSelect={onSelect} onSwipeStart={jest.fn()} onRest={jest.fn()}
      page={column => 'Page ' + column.id} {...extra} />));
  await show(current);
  const scroll = () => root.container.queryAll(i => i.type === 'ScrollView')[0];
  const modifier = (name: string) => scroll().props.modifiers.find((m: object) => name in m)?.[name];
  /** SwiftUI reports the leading page (after a swipe, or a write of ours). */
  const report = (id: string | null) => act(async () => modifier('scrollPosition').onChange(id));
  const pages = () => {
    const stack = scroll().children[0];
    if (typeof stack === 'string') throw new Error('no page stack');
    return { stack, pages: stack.children.filter(c => typeof c !== 'string') };
  };
  return { onSelect, show, scroll, modifier, report, pages };
}

test('each column is a page as wide as the screen, side by side without gaps', async () => {
  const { scroll, pages: read } = await renderPager('a');
  expect(scroll().props).toMatchObject({ axes: 'horizontal', showsIndicators: false });
  const { stack, pages } = read();
  expect(stack.type).toBe('HStack');
  expect(stack.props.spacing).toBe(0);
  expect(stack.props.modifiers).toContainEqual({ scrollTargetLayout: undefined });
  expect(pages.map(p => p.children)).toEqual([['Page a'], ['Page b'], ['Page c']]);
  pages.forEach((page, i) => {
    expect(page.props.modifiers).toContainEqual({ id: THREE[i].id });
    expect(page.props.modifiers).toContainEqual({ frame: { width: 402 } });
  });
});

test('the scroll view stops at whole pages, starts at the current column and takes more modifiers', async () => {
  const { modifier, scroll } = await renderPager('b', { modifiers: [{ $type: 'extra' }] });
  expect(modifier('scrollTargetBehavior')).toBe('paging');
  expect(modifier('scrollPosition').state.value).toBe('b');
  expect(mockPosition.writes).toEqual([]);
  expect(scroll().props.modifiers).toContainEqual({ $type: 'extra' });
});

test('a swipe selects the column it ends on, once', async () => {
  const { onSelect, report } = await renderPager('a');
  await report(null);
  await report('a');
  expect(onSelect).not.toHaveBeenCalled();
  await report('b');
  expect(onSelect.mock.calls).toEqual([['b']]);
});

test('a swipe taken back before the board rendered selects the first column again', async () => {
  const { onSelect, report } = await renderPager('a');
  await report('b');
  await report('a');
  expect(onSelect.mock.calls).toEqual([['b'], ['a']]);
});

test('a new current column is scrolled to; one that came from a swipe is already shown', async () => {
  const { onSelect, show, report } = await renderPager('a');
  // Jump, then the report of that write.
  await show('c');
  expect(mockPosition.writes).toEqual(['c']);
  await report('c');
  expect(onSelect).not.toHaveBeenCalled();
  // A swipe.
  await report('b');
  await show('b');
  expect(mockPosition.writes).toEqual(['c']);
  // Jump back to a column that was shown before.
  await show('c');
  expect(mockPosition.writes).toEqual(['c', 'c']);
  // The shown column was deleted: the board falls back to its first.
  await show('a', columnsOf('a', 'b'));
  expect(mockPosition.writes).toEqual(['c', 'c', 'a']);
});

test('a new current column is written before a quick swipe can report, or it would turn the page back', async () => {
  const written: (string | null)[] = [];
  /** Its layout effect runs once the commit's own are done, before anything else can happen. */
  function Board({ current }: { current: string }) {
    useLayoutEffect(() => { written.push(mockPosition.writes.at(-1) ?? null); });
    return <ColumnPager columns={THREE} current={current} onSelect={jest.fn()} onSwipeStart={jest.fn()} onRest={jest.fn()}
      page={column => 'Page ' + column.id} />;
  }
  const root = createRoot();
  mounted.add(root);
  await act(async () => root.render(<Board current="a" />));
  await act(async () => root.render(<Board current="c" />));
  expect(written).toEqual([null, 'c']);
});

test('after a page turn that was never reported, selecting the shown column lets Jump go back', async () => {
  const { show } = await renderPager('a');
  // The drag add-on turned to b by itself: the position still says a.
  await show('b');
  expect(mockPosition.value).toBe('b');
  await show('a');
  expect(mockPosition.writes).toEqual(['b', 'a']);
});

test('a swipe is told when it begins and with the column it rests on, also when the position stays the same', async () => {
  const onSwipeStart = jest.fn();
  const onRest = jest.fn();
  const { modifier } = await renderPager('a', { onSwipeStart, onRest });
  const phase = (name: string, x: number) =>
    act(async () => modifier('onScrollPhaseChange')(name, { contentOffsetX: x, containerWidth: 402 }));
  await phase('tracking', 0);
  expect(onSwipeStart).not.toHaveBeenCalled();
  await phase('interacting', 3);
  expect(onSwipeStart).toHaveBeenCalledTimes(1);
  await phase('decelerating', 300);
  expect(onRest).not.toHaveBeenCalled();
  await phase('idle', 401.7);
  expect(onRest.mock.calls).toEqual([['b']]);
});
