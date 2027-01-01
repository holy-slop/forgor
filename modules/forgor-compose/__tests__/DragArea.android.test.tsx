import { act, type ComponentProps } from 'react';
import { createRoot } from 'test-renderer';

import { DragArea } from '../index';

jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  requireNativeView: (_module: string, view: string) => view,
}));

async function render(props: Partial<ComponentProps<typeof DragArea>> = {}) {
  const root = createRoot();
  await act(async () => root.render(<DragArea onMove={() => {}} {...props}>{null}</DragArea>));
  const native = () => root.container.queryAll(i => i.type === 'DragAreaView')[0].props;
  return { native, fire: (event: string, nativeEvent: object) => act(async () => native()[event]({ nativeEvent })) };
}

test('a drop arrives as ids, without what is missing, and is answered once it is applied', async () => {
  const onMove = jest.fn();
  const area = await render({ onMove });
  onMove.mockImplementationOnce(() => expect(area.native().handled).toBe(0));
  await area.fire('onDropRow', { number: 1, id: 'a', collection: 'list', before: null, parent: null });
  await area.fire('onDropRow', { number: 2, id: 'a', collection: 'list', before: 'b', parent: 'c' });
  expect(onMove.mock.calls).toEqual([[{ id: 'a', collection: 'list' }], [{ id: 'a', collection: 'list', before: 'b', parent: 'c' }]]);
  expect(area.native().handled).toBe(2);
});

test('a drop that fails is answered as well, so the row does not stay in the air', async () => {
  const area = await render({ onMove: () => { throw new Error('no'); } });
  await expect(area.fire('onDropRow', { number: 3, id: 'a', collection: 'list', before: null, parent: null })).rejects.toThrow('no');
  await act(async () => {});
  expect(area.native().handled).toBe(3);
});

test('pages turn only for a screen that turns them', async () => {
  expect((await render()).native()).toMatchObject({ enabled: true, turnsPages: false, indent: 0, inset: 0 });
  const onTurn = jest.fn();
  const onCancel = jest.fn();
  const area = await render({ onTurn, onCancel, enabled: false, indent: 30, inset: 16 });
  expect(area.native()).toMatchObject({ enabled: false, turnsPages: true, indent: 30, inset: 16 });
  await area.fire('onTurnPage', { by: -1 });
  await area.fire('onCancelDrag', {});
  expect(onTurn.mock.calls).toEqual([[-1]]);
  expect(onCancel).toHaveBeenCalledTimes(1);
});
