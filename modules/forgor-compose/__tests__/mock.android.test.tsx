import { act, createElement, createRef, useEffect } from 'react';
import { createRoot } from 'test-renderer';

import { ReorderableList, Sheet, SwipeRow, type ReorderableListHandle } from '../index';

jest.mock('../index');

test('the mock shows every row and its actions, and hands out the list props', async () => {
  const onDelete = jest.fn();
  const onMove = jest.fn();
  const ref = createRef<ReorderableListHandle>();
  const data = Array.from({ length: 200 }, (_, i) => ({ id: 'row' + i }));
  const root = createRoot();
  await act(async () => root.render(
    <ReorderableList ref={ref} data={data} keyExtractor={item => item.id} estimatedItemSize={50} onMove={onMove}
      renderItem={item => (
        <SwipeRow enabled={item.id !== 'row1'}
          end={[{ id: 'delete', label: 'Delete', icon: 1, color: 'red', testID: 'delete-' + item.id, onPress: onDelete }]}>
          {createElement('Row', { testID: item.id })}
        </SwipeRow>
      )} />,
  ));
  const find = (id: string) => root.container.queryAll(i => i.props.testID === id)[0]?.props;
  expect(find('row199')).toBeDefined();
  find('delete-row0').onPress();
  expect(onDelete).toHaveBeenCalledTimes(1);
  expect(find('delete-row1')).toBeUndefined();

  const list = root.container.queryAll(i => i.type === 'ReorderableList')[0].props;
  list.onMove(0, 2);
  expect(onMove).toHaveBeenCalledWith(0, 2);
  await ref.current!.scrollToKey('row150');
  expect(list.scrollToKey).toHaveBeenCalledWith('row150');
  await act(async () => root.unmount());
});

test('a sheet that is left tells onClose and onDismiss in one go, and comes back when it stays presented', async () => {
  const told: string[] = [];
  let mounts = 0;
  const Content = () => { useEffect(() => { mounts++; }, []); return null; };
  const root = createRoot();
  const render = (isPresented: boolean) => act(async () => root.render(
    <Sheet isPresented={isPresented} onClose={() => told.push('close')} onDismiss={() => told.push('dismiss')}><Content /></Sheet>));
  const sheet = () => root.container.queryAll(i => i.type === 'Sheet')[0]?.props;
  await render(true);
  await act(async () => { sheet().leave('swipe'); expect(told).toEqual(['close', 'dismiss']); });
  expect(sheet()).toBeDefined();
  expect(mounts).toBe(2);
  await render(false);
  expect(sheet()).toBeUndefined();
  expect(told).toEqual(['close', 'dismiss', 'dismiss']);
  await act(async () => root.unmount());
});
