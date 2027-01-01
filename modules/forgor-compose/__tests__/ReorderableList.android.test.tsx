import { act, createElement, createRef, useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'test-renderer';

import { ReorderableList, type ReorderableListHandle, type ReorderableListProps } from '../index';

// The native views as plain elements that carry the wrapper's props.
const mockScrollToKey = jest.fn(async (_key: string) => {});
/** Every change that reached the native list, as `keys @ revision`. */
const mockCommits: string[] = [];
jest.mock('expo', () => {
  const React = jest.requireActual('react');
  return {
    ...jest.requireActual('expo'),
    requireNativeView: (_module: string, view: string) => {
      function NativeView({ ref, ...props }: { ref?: React.Ref<unknown> }) {
        React.useImperativeHandle(ref, () => ({ scrollToKey: mockScrollToKey }));
        const { itemKeys, revision } = props as { itemKeys?: string[]; revision?: number };
        React.useLayoutEffect(() => {
          if (itemKeys) mockCommits.push(`${itemKeys.join('')} @ ${revision}`);
        }, [itemKeys, revision]);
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
  let id = 0;
  /** What the native view sends for a drop among `keys`, the rows it shows. */
  const drop = (key: string, from: number, to: number, keys: string[] = native().itemKeys) =>
    fire('onMoveRow', { id: ++id, key, from, to, before: keys[to - 1] ?? null, after: keys[to] ?? null });
  return {
    update,
    native,
    show: (first: number, last: number, dragged?: string) => fire('onWindowChange', { first, last, dragged: dragged ?? null }),
    move: drop,
    fire,
    mounted: () => root.container.queryAll(i => i.type === 'ReorderableRowView').map(i => i.props.itemKey as string),
    elements: (type: string) => root.container.queryAll(i => i.type === type).map(i => i.props),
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

test('the edited row keeps its views when editing moves to another row', async () => {
  const log: string[] = [];
  function Row({ id }: { id: string }) {
    const [born] = useState(id);
    useEffect(() => {
      log.push('mount ' + born);
      return () => { log.push('unmount ' + born); };
    }, [born]);
    return createElement('Row', { id, born });
  }
  const data = items(20);
  const list = await render({ data, editing: 'row3', renderItem: item => <Row id={item.id} /> });
  expect(list.native().editing).toBe('row3');
  const born = (id: string) => list.elements('Row').find(props => props.id === id)?.born;
  log.length = 0;

  // Return: a new row below. Its views are the ones that were row3's, and row3 gets others.
  await list.update({ data: [...data.slice(0, 4), { id: 'new', section: 'all' }, ...data.slice(4)], editing: 'new' });
  expect(list.mounted().slice(2, 6)).toEqual(['row2', 'row3', 'new', 'row4']);
  expect([born('new'), born('row3')]).toEqual(['row3', 'row3']);
  expect(log).toEqual(['mount row3']);

  // Backspace: the new row goes, the one above is edited.
  await list.update({ data, editing: 'row3' });
  expect(log).toEqual(['mount row3', 'unmount row3']);
  await list.update({ editing: undefined });
  expect(list.mounted()).toEqual(ids(0, 19));
});

test('the edited row is mounted wherever it is', async () => {
  const list = await render({ editing: 'row450' });
  await list.show(0, 15);
  expect(list.mounted()).toEqual([...ids(0, 25), 'row450']);
});

test('a drop calls onMove once and then raises the revision to the id of that drop', async () => {
  const onMove = jest.fn();
  const data = items(20);
  const list = await render({ data, onMove });
  const before = list.native().revision;
  onMove.mockImplementationOnce(() => expect(list.native().revision).toBe(before));
  await list.move('row2', 2, 5);
  expect(onMove.mock.calls).toEqual([[2, 5]]);
  expect(list.native().revision).toBe(1);
  await list.fire('onMoveRow', { id: 7, key: 'row3', from: 3, to: 5, before: 'row4', after: 'row5' });
  expect(list.native().revision).toBe(7);
});

test('the new order and the answer to the drop reach the native view together', async () => {
  // Apart, the native view would take the new order for somebody else's change.
  let data = items(4).map(({ id }) => ({ id: id.at(-1)! }));
  const listeners = new Set<() => void>();
  const store = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    get: () => data,
  };
  function Screen() {
    return (
      <ReorderableList data={useSyncExternalStore(store.subscribe, store.get)} keyExtractor={item => item.id}
        renderItem={() => createElement('Row')} estimatedItemSize={50}
        onMove={() => {
          data = [data[1], data[2], data[0], data[3]];
          listeners.forEach(listener => listener());
        }} />
    );
  }
  const root = createRoot();
  roots.push(root);
  await act(async () => root.render(<Screen />));
  mockCommits.length = 0;
  const native = root.container.queryAll(i => i.type === 'ReorderableListView')[0].props;
  await act(async () => native.onMoveRow({ nativeEvent: { id: 1, key: '0', from: 0, to: 3, before: '2', after: '3' } }));
  expect(mockCommits).toEqual(['1203 @ 1']);
});

test('a refused move raises the revision too, so the row snaps back', async () => {
  const data = items(20);
  const list = await render({ data, onMove: () => {} });
  const { itemKeys } = list.native();
  await list.move('row2', 2, 5);
  expect(list.native().itemKeys).toBe(itemKeys);
  expect(list.native().revision).toBe(1);
});

test('the revision is raised even if onMove throws', async () => {
  const list = await render({ data: items(20), onMove: () => { throw new Error('no'); } });
  await expect(list.move('row2', 2, 5)).rejects.toThrow('no');
  await list.update();
  expect(list.native().revision).toBe(1);
});

test('a drop of a row that is no longer there does not move another one', async () => {
  const onMove = jest.fn();
  const list = await render({ data: items(20), onMove });
  await list.move('row3', 2, 5);
  expect(onMove).not.toHaveBeenCalled();
  expect(list.native().revision).toBe(1);
});

test('a drop into a gap that has moved meanwhile is refused', async () => {
  const [a, b, c, x] = ['a', 'b', 'c', 'x'].map(id => ({ id }));
  const onMove = jest.fn();
  const list = await render({ data: [a, b, c], sectionOf: undefined, onMove });
  // `a` is dropped after `b`, but before that arrives a sync adds `x`: gap 2 is now before `b`.
  await list.update({ data: [a, x, b, c] });
  await list.move('a', 0, 2, ['a', 'b', 'c']);
  expect(onMove).not.toHaveBeenCalled();
  expect(list.native().revision).toBe(1);

  // At either end of the list the gap has only one neighbour.
  await list.move('a', 0, 3, ['a', 'b', 'c']);
  await list.update({ data: [x, a, b, c] });
  await list.move('b', 2, 0, ['a', 'c', 'b']);
  expect(onMove).not.toHaveBeenCalled();

  // A change elsewhere doesn't matter.
  await list.update({ data: [a, b, c, x] });
  await list.move('a', 0, 2, ['a', 'b', 'c']);
  expect(onMove.mock.calls).toEqual([[0, 2]]);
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

test('in a drag area the native view learns where each row is', async () => {
  const places = [{ collection: 'a', zone: 'title' }, { collection: 'a', depth: 2 }, { collection: 'a' }, undefined, { collection: 'b', zone: 'placeholder' }] as const;
  const data = items(5);
  const list = await render({ data, sectionOf: undefined, dropPlaceOf: item => places[data.indexOf(item)] });
  expect(list.native()).toMatchObject({
    collections: ['a', 'a', 'a', null, 'b'], depths: [0, 2, 0, 0, 0], zones: ['title', null, null, null, 'placeholder'],
    draggable: [false, false, false, false, false],
  });
  await list.update({ dropPlaceOf: undefined });
  expect(list.native()).toMatchObject({ collections: [], depths: [], zones: [] });
});
