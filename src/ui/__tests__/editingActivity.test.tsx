import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';

import { createEditingActivity, editingActivity, useEditingActivity } from '../editingActivity';

test('enter counts one editor until its release, which counts once', () => {
  const activity = createEditingActivity();
  const seen: number[] = [];
  activity.subscribe(() => seen.push(activity.getSnapshot()));
  const a = activity.enter();
  const b = activity.enter();
  a();
  a();
  b();
  expect(seen).toEqual([1, 2, 1, 0]);
});

test('useEditingActivity counts while active and mounted', async () => {
  function Editor({ active }: { active: boolean }) {
    useEditingActivity(active);
    return null;
  }
  const root = createRoot();
  await act(async () => root.render(createElement(Editor, { active: false })));
  expect(editingActivity.getSnapshot()).toBe(0);
  await act(async () => root.render(createElement(Editor, { active: true })));
  expect(editingActivity.getSnapshot()).toBe(1);
  await act(async () => root.render(createElement(Editor, { active: false })));
  expect(editingActivity.getSnapshot()).toBe(0);
  await act(async () => root.render(createElement(Editor, { active: true })));
  await act(async () => root.unmount());
  expect(editingActivity.getSnapshot()).toBe(0);
});
