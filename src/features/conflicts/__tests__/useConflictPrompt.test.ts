import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';

import { ConflictCenter, type Conflict } from '../../../data/sync/conflicts';
import { MemorySyncStore } from '../../../data/sync/store';
import { createEditingActivity } from '../../../ui/editingActivity';
import { useConflictPrompt } from '../useConflictPrompt';

/** Spec "Conflict editor", auto-open: the count grew and nothing is being edited. */

function fakeCenter() {
  const listeners = new Set<() => void>();
  let snapshot: { conflicts: readonly Conflict[]; loaded: boolean } = { conflicts: [], loaded: true };
  const set = (n: number) => {
    snapshot = {
      loaded: true,
      conflicts: Array.from({ length: n }, (_, i) => ({
        id: 'c' + i, owner: { kind: 'collections' }, kind: 'containerGone',
        object: { type: 'list', key: 'l' + i, title: 'L' + i, where: 'Lists' }, detectedAt: String(i),
      }) as Conflict),
    };
    for (const l of [...listeners]) l();
  };
  return {
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    getSnapshot: () => snapshot,
    set,
  };
}

let prompt: ReturnType<typeof useConflictPrompt>;
let view: ReturnType<typeof createRoot>;

async function setup() {
  const center = fakeCenter();
  const activity = createEditingActivity();
  function Probe() {
    prompt = useConflictPrompt(center, activity);
    return null;
  }
  view = createRoot();
  await act(async () => view.render(createElement(Probe)));
  return { center, activity };
}

afterEach(async () => {
  await act(async () => view.unmount());
});

test('a new conflict while something is being edited waits; it shows once the editing ends', async () => {
  const { center, activity } = await setup();
  let leave!: () => void;
  act(() => { leave = activity.enter(); });
  act(() => center.set(1));
  expect(prompt.count).toBe(1);
  expect(prompt.shown).toBe(false);
  act(() => leave());
  expect(prompt.shown).toBe(true);
});

test('with nothing edited a new conflict shows at once', async () => {
  const { center } = await setup();
  act(() => center.set(1));
  expect(prompt.shown).toBe(true);
});

test('after Later a count that did not grow does not reopen it; a new conflict does', async () => {
  const { center, activity } = await setup();
  act(() => center.set(2));
  expect(prompt.shown).toBe(true);
  act(() => prompt.close());
  expect(prompt.shown).toBe(false);
  // Same count again (a conflict replaced), and editing coming and going: still closed.
  act(() => center.set(2));
  act(() => activity.enter()());
  expect(prompt.shown).toBe(false);
  // One resolved elsewhere: still closed.
  act(() => center.set(1));
  expect(prompt.shown).toBe(false);
  // A new one: it opens again.
  act(() => center.set(2));
  expect(prompt.shown).toBe(true);
});

test('Home’s menu opens it whatever the count did', async () => {
  const { center } = await setup();
  act(() => center.set(1));
  act(() => prompt.close());
  act(() => prompt.open());
  expect(prompt.shown).toBe(true);
});

test('conflicts there when it mounted do not open it by themselves', async () => {
  const center = fakeCenter();
  center.set(3);
  function Probe() {
    prompt = useConflictPrompt(center, createEditingActivity());
    return null;
  }
  view = createRoot();
  await act(async () => view.render(createElement(Probe)));
  expect(prompt.count).toBe(3);
  expect(prompt.shown).toBe(false);
});

test('shown, it stays shown when the count grows during editing; the new count is the one seen', async () => {
  const { center, activity } = await setup();
  act(() => center.set(1));
  expect(prompt.shown).toBe(true);
  let leave!: () => void;
  act(() => { leave = activity.enter(); });
  act(() => center.set(2));
  expect(prompt.shown).toBe(true);
  act(() => prompt.close());
  act(() => leave());
  // Already seen at 2: closing doesn't bring it back.
  expect(prompt.shown).toBe(false);
});

test('after Later, a count that grows during editing shows once editing ends', async () => {
  const { center, activity } = await setup();
  act(() => center.set(1));
  act(() => prompt.close());
  let leave!: () => void;
  act(() => { leave = activity.enter(); });
  act(() => center.set(2));
  expect(prompt.shown).toBe(false);
  act(() => center.set(3));
  expect(prompt.shown).toBe(false);
  act(() => leave());
  expect(prompt.shown).toBe(true);
  expect(prompt.count).toBe(3);
});

test('conflicts restored by the cold start after it mounted do not open it; one recorded later does', async () => {
  // Session 1 left a conflict unresolved (and the user chose Later).
  const store = new MemorySyncStore();
  const owner = { kind: 'collections' } as const;
  const conflict = (key: string) => ({
    id: 'collections|' + key + '|containerGone', owner, kind: 'containerGone' as const,
    object: { type: 'list' as const, key, title: key, where: 'Lists' },
  });
  await new ConflictCenter(store).record(conflict('l1'));
  // Session 2: the editor mounts before the center has read its records.
  const center = new ConflictCenter(store);
  function Probe() {
    prompt = useConflictPrompt(center, createEditingActivity());
    return null;
  }
  view = createRoot();
  await act(async () => view.render(createElement(Probe)));
  await act(async () => center.hydrate());
  expect(prompt.count).toBe(1);
  expect(prompt.shown).toBe(false);
  await act(async () => center.record(conflict('l2')));
  expect(prompt.shown).toBe(true);
});
