import { act, createElement, createRef, useEffect } from 'react';
import { createRoot } from 'test-renderer';

import { ReorderableList, type ReorderableListHandle, type ReorderableListProps } from '../index';

// The native views as plain elements that carry the wrapper's props.
const mockScrollToKey = jest.fn(async (_key: string) => {});
jest.mock('expo', () => {
  const React = jest.requireActual('react');
  return {
    requireNativeView: (_module: string, view: string) => {
      function NativeView({ ref, ...props }: { ref?: React.Ref<unknown> }) {
        React.useImperativeHandle(ref, () => ({ scrollToKey: mockScrollToKey }));
        return React.createElement(view, props);
      }
      return NativeView;
    },
  };
});

interface Item { id: string; section?: string; fixed?: boolean }
const items = (count: number): Item[] => Array.from({ length: count }, (_, i) => ({ id: 'row' + i, section: 'all' }));
const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => 'row' + (from + i));

type Root = ReturnType<typeof createRoot>;
const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  mockScrollToKey.mockClear();
});

async function render(initial: Partial<ReorderableListProps<Item>> = {}) {
  const root = createRoot();
  roots.push(root);
  const props: ReorderableListProps<Item> = {
    data: items(500),
    keyExtractor: item => item.id,
    renderItem: item => createElement('Row', { id: item.id }),
    sectionOf: item => item.section,
    estimatedItemSize: 50,
    ...initial,
  };
  const update = (next: Partial<ReorderableListProps<Item>> = {}) =>
    act(async () => root.render(<ReorderableList {...Object.assign(props, next)} />));
  await update();
  const native = () => root.container.queryAll(i => i.type === 'ReorderableListView')[0].props;
  const fire = (event: string, nativeEvent: object) => act(async () => native()[event]({ nativeEvent }));
  return {
    update,
    native,
    show: (first: number, last: number, dragged?: string) => fire('onWindowChange', { first, last, dragged: dragged ?? null }),
    move: (key: string, from: number, to: number) => fire('onMoveRow', { key, from, to }),
    fire,
    mounted: () => root.container.queryAll(i => i.type === 'ReorderableRowView').map(i => i.props.itemKey as string),
    rows: () => root.container.queryAll(i => i.type === 'Row').map(i => i.props.id as string),
  };
}

test('500 rows mount only the visible window, 10 more on each side, and what must stay', async () => {
  const list = await render({ keepMounted: ['row3', 'gone'] });
  expect(list.native().itemKeys).toHaveLength(500);
  await list.show(200, 215);
  expect(list.mounted()).toEqual(['row3', ...ids(190, 225)]);
  expect(list.rows()).toEqual(list.mounted());
  await list.show(490, 499);
  expect(list.mounted()).toEqual(['row3', ...ids(480, 499)]);
});

test('the first screen is mounted before the native view reports anything', async () => {
  const list = await render();
  expect(list.mounted().slice(0, 10)).toEqual(ids(0, 9));
  expect(list.mounted().length).toBeLessThan(100);
});

test('the dragged row stays mounted however far the list scrolls', async () => {
  const list = await render();
  await list.show(0, 15);
  await list.show(300, 315, 'row5');
  expect(list.mounted()).toEqual(['row5', ...ids(290, 325)]);
  await list.show(300, 315);
  expect(list.mounted()).toEqual(ids(290, 325));
});

test('rows added or removed above keep the same rows mounted', async () => {
  const list = await render();
  await list.show(200, 215);
  const more = Array.from({ length: 50 }, (_, i) => ({ id: 'new' + i, section: 'all' }));
  await list.update({ data: [...more, ...items(500)] });
  expect(list.mounted()).toEqual(ids(190, 225));
  // The first visible row itself is gone too: the next one that is left counts.
  await list.update({ data: items(500).slice(201) });
  expect(list.mounted()).toEqual(expect.arrayContaining(ids(201, 215)));
});

test('a row keeps its state while rows come and go around it', async () => {
  const log: string[] = [];
  function Row({ id }: { id: string }) {
    useEffect(() => {
      log.push('mount ' + id);
      return () => { log.push('unmount ' + id); };
    }, [id]);
    return null;
  }
  const data = items(20);
  const list = await render({ data, renderItem: item => <Row id={item.id} /> });
  await list.update({ data: [{ id: 'new', section: 'all' }, ...data.slice(3), data[1]] });
  expect(log.filter(entry => entry.endsWith(' row10'))).toEqual(['mount row10']);
  expect(log.filter(entry => entry.endsWith(' row1'))).toEqual(['mount row1']);
});

test('a drop calls onMove once and then raises the revision', async () => {
  const onMove = jest.fn();
  const data = items(20);
  const list = await render({ data, onMove });
  const before = list.native().revision;
  onMove.mockImplementation(() => expect(list.native().revision).toBe(before));
  await list.move('row2', 2, 5);
  expect(onMove.mock.calls).toEqual([[2, 5]]);
  expect(list.native().revision).toBe(before + 1);
});

test('a refused move raises the revision too, so the row snaps back', async () => {
  const data = items(20);
  const list = await render({ data, onMove: () => {} });
  const { revision, itemKeys } = list.native();
  await list.move('row2', 2, 5);
  expect(list.native().itemKeys).toBe(itemKeys);
  expect(list.native().revision).toBe(revision + 1);
});

test('the revision is raised even if onMove throws', async () => {
  const list = await render({ data: items(20), onMove: () => { throw new Error('no'); } });
  const { revision } = list.native();
  await expect(list.move('row2', 2, 5)).rejects.toThrow('no');
  await list.update();
  expect(list.native().revision).toBe(revision + 1);
});

test('a drop of a row that is no longer there does not move another one', async () => {
  const onMove = jest.fn();
  const list = await render({ data: items(20), onMove });
  const { revision } = list.native();
  await list.move('row3', 2, 5);
  expect(onMove).not.toHaveBeenCalled();
  expect(list.native().revision).toBe(revision + 1);
});

test('a drop outside the section, as the data stands now, is refused', async () => {
  const onMove = jest.fn();
  const data: Item[] = [
    { id: 'title' }, { id: 'a', section: 's' }, { id: 'b', section: 's' }, { id: 'c', section: 't' },
  ];
  const list = await render({ data, onMove });
  await list.move('a', 1, 4);
  await list.move('b', 2, 0);
  await list.move('b', 2, 9);
  await list.move('title', 0, 2);
  expect(onMove).not.toHaveBeenCalled();
  await list.move('a', 1, 3);
  await list.move('b', 2, 1);
  expect(onMove.mock.calls).toEqual([[1, 3], [2, 1]]);
});

test('sections and draggable rows reach the native view', async () => {
  const data: Item[] = [{ id: 'title' }, { id: 'a', section: 's' }, { id: 'b', section: 's', fixed: true }];
  const list = await render({ data, onMove: jest.fn(), isDraggable: item => !item.fixed });
  expect(list.native().sections).toEqual([null, 's', 's']);
  expect(list.native().draggable).toEqual([false, true, false]);
  await list.update({ onMove: undefined });
  expect(list.native().draggable).toEqual([false, false, false]);
});

test('without sectionOf all rows are one section', async () => {
  const list = await render({ data: items(3), sectionOf: undefined, onMove: jest.fn() });
  expect(new Set(list.native().sections).size).toBe(1);
  expect(list.native().draggable).toEqual([true, true, true]);
});

test('two rows with one key are an error', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  await expect(render({ data: [{ id: 'a' }, { id: 'a' }] })).rejects.toThrow('unique');
  error.mockRestore();
});

test('the handle scrolls to a key, and the first row reports its visibility', async () => {
  const ref = createRef<ReorderableListHandle>();
  const onFirstRowVisibleChange = jest.fn();
  const list = await render({ ref, onFirstRowVisibleChange });
  await act(async () => ref.current!.scrollToKey('row400'));
  expect(mockScrollToKey.mock.calls).toEqual([['row400']]);
  await list.fire('onFirstRowVisibleChange', { visible: false });
  expect(onFirstRowVisibleChange.mock.calls).toEqual([[false]]);
});
