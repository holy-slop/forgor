import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';

import { SwipeRow, systemBarsPadding, type SwipeAction, type SwipeRowProps } from '../index';

jest.mock('expo', () => ({ ...jest.requireActual('expo'), requireNativeView: (_module: string, view: string) => view }));

const action = (id: string, extra: Partial<SwipeAction> = {}): SwipeAction => ({
  id, label: id, icon: { uri: id + '.xml' }, color: '#FF3B30', onPress: jest.fn(), ...extra,
});

async function render(props: Omit<SwipeRowProps, 'children'>) {
  const root = createRoot();
  await act(async () => root.render(<SwipeRow {...props}>{createElement('Row')}</SwipeRow>));
  const native = root.container.queryAll(i => i.type === 'SwipeRowView')[0].props;
  return {
    native,
    fire: (side: string, id: string) => act(async () => native.onAction({ nativeEvent: { side, id } })),
    rows: root.container.queryAll(i => i.type === 'Row').length,
  };
}

test('actions reach the native view without their callbacks, outermost first', async () => {
  const { native, rows } = await render({
    start: [action('done')],
    end: [action('delete', { testID: 'delete-1', accessibilityLabel: 'Delete Milk' }), action('archive')],
    endFullSwipe: true,
  });
  expect(native.start.map((a: SwipeAction) => a.id)).toEqual(['done']);
  expect(native.end.map((a: SwipeAction) => a.id)).toEqual(['delete', 'archive']);
  expect(native.end[0]).toEqual({
    id: 'delete', label: 'delete', color: '#FF3B30', testID: 'delete-1', accessibilityLabel: 'Delete Milk',
    icon: expect.objectContaining({ uri: 'delete.xml' }),
  });
  expect(native).toMatchObject({ startFullSwipe: false, endFullSwipe: true, enabled: true });
  expect(rows).toBe(1);
});

test('a native action runs the callback of that side', async () => {
  const start = [action('move')];
  const end = [action('delete'), action('move')];
  const { fire } = await render({ start, end });
  await fire('end', 'move');
  await fire('end', 'gone');
  expect(end[1].onPress).toHaveBeenCalledTimes(1);
  expect(start[0].onPress).not.toHaveBeenCalled();
  expect(end[0].onPress).not.toHaveBeenCalled();
});

test('a row without actions still shows its content', async () => {
  const { native, rows } = await render({ enabled: false });
  expect(native).toMatchObject({ start: [], end: [], enabled: false });
  expect(rows).toBe(1);
});

test('systemBarsPadding names its sides', () => {
  expect(systemBarsPadding({ top: true })).toEqual({ $type: 'systemBarsPadding', top: true, bottom: false });
});
