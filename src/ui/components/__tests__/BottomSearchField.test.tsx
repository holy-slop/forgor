import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';

import { BottomSearchField } from '../BottomSearchField';
import { editingActivity } from '../../editingActivity';

jest.mock('@expo/ui/swift-ui', () => new Proxy({ useNativeState: (value: string) => ({ value, set: jest.fn() }) },
  { get: (obj, key: string) => Reflect.get(obj, key) ?? key }));

/** An open search is being typed in: the conflict editor waits until it closes (`editingActivity`). */
test('the search field counts as an editor while it is open', async () => {
  const root = createRoot();
  expect(editingActivity.getSnapshot()).toBe(0);
  await act(async () => root.render(createElement(BottomSearchField, { query: '', onChange: jest.fn(), onCancel: jest.fn() })));
  expect(editingActivity.getSnapshot()).toBe(1);
  await act(async () => root.unmount());
  expect(editingActivity.getSnapshot()).toBe(0);
});
