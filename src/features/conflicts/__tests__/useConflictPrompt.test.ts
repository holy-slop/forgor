import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';

import { ConflictCenter, type Conflict } from '../../../data/sync/conflicts';
import type { StorageIssue } from '../../../data/store/localStore';
import { MemorySyncStore } from '../../../data/sync/store';
import { createEditingActivity } from '../../../ui/editingActivity';
import { useConflictPrompt } from '../useConflictPrompt';

/** Spec "Conflict editor" / Sync Issues, auto-open: an issue not seen before, and nothing is being edited. */

function fakeCenter() {
  const listeners = new Set<() => void>();
  let snapshot: { conflicts: readonly Conflict[]; loaded: boolean } = { conflicts: [], loaded: true };
  const conflict = (id: string) => ({
    id, owner: { kind: 'collections' }, kind: 'containerGone',
    object: { type: 'list', key: id, title: id, where: 'Lists' }, detectedAt: id,
  }) as Conflict;
  /** `n` conflicts c0…c(n-1), or the conflicts with these ids. */
  const set = (n: number | string[]) => {
    const ids = typeof n === 'number' ? Array.from({ length: n }, (_, i) => 'c' + i) : n;
    snapshot = { loaded: true, conflicts: ids.map(conflict) };
    for (const l of [...listeners]) l();
  };
  return {
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    getSnapshot: () => snapshot,
    set,
  };
}

/** The device store's storage issues, as the workspace routes them. */
function fakeStorage() {
  const listeners = new Set<() => void>();
  let issues: readonly StorageIssue[] = [];
  return {
    subscribeStorage: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    storageIssues: () => issues,
    set(kinds: StorageIssue['kind'][]) {
      issues = kinds.map((kind) => ({ kind, count: 1, message: kind }));
      for (const l of [...listeners]) l();
    },
  };
}

let prompt: ReturnType<typeof useConflictPrompt>;
let view: ReturnType<typeof createRoot>;

async function setup() {
  const center = fakeCenter();
  const storage = fakeStorage();
  const activity = createEditingActivity();
  function Probe() {
    prompt = useConflictPrompt(center, activity, storage);
    return null;
  }
  view = createRoot();
  await act(async () => view.render(createElement(Probe)));
  return { center, activity, storage };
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

test('a conflict replaced by another at the same count is new: it opens again after Later', async () => {
  const { center } = await setup();
  act(() => center.set(['a', 'b']));
  act(() => prompt.close());
  act(() => center.set(['a', 'c']));
  expect(prompt.count).toBe(2);
  expect(prompt.shown).toBe(true);
});

test('a conflict that went and came back is new again', async () => {
  const { center } = await setup();
  act(() => center.set(['a']));
  act(() => prompt.close());
  act(() => center.set([]));
  act(() => center.set(['a']));
  expect(prompt.shown).toBe(true);
});

test('storage issues count beside the conflicts, and a new one opens it like a new conflict', async () => {
  const { center, storage, activity } = await setup();
  act(() => center.set(1));
  act(() => prompt.close());
  let leave!: () => void;
  act(() => { leave = activity.enter(); });
  act(() => storage.set(['unreadable']));
  expect(prompt.count).toBe(2);
  expect(prompt.shown).toBe(false);
  act(() => leave());
  expect(prompt.shown).toBe(true);
  act(() => prompt.close());
  // The same issues again: closed; a new conflict: open.
  act(() => storage.set(['unreadable']));
  expect(prompt.shown).toBe(false);
  act(() => center.set(2));
  expect(prompt.count).toBe(3);
  expect(prompt.shown).toBe(true);
});

test('storage issues there when it mounted do not open it by themselves', async () => {
  const center = fakeCenter();
  const storage = fakeStorage();
  storage.set(['unreadable']);
  function Probe() {
    prompt = useConflictPrompt(center, createEditingActivity(), storage);
    return null;
  }
  view = createRoot();
  await act(async () => view.render(createElement(Probe)));
  expect(prompt.count).toBe(1);
  expect(prompt.shown).toBe(false);
});

test('a save failure counts but does not open the sheet', async () => {
  const { center, storage } = await setup();
  act(() => storage.set(['saving']));
  expect(prompt.count).toBe(1);
  expect(prompt.shown).toBe(false);
  // A new issue of another kind opens it by itself, and so does a new conflict.
  act(() => storage.set(['saving', 'unreadable']));
  expect(prompt.shown).toBe(true);
  act(() => prompt.close());
  act(() => center.set(1));
  expect(prompt.count).toBe(3);
  expect(prompt.shown).toBe(true);
  act(() => prompt.close());
  // A save failure that went and came back stays quiet; Home's menu still opens it.
  act(() => storage.set(['unreadable']));
  act(() => storage.set(['saving', 'unreadable']));
  expect(prompt.shown).toBe(false);
  act(() => prompt.open());
  expect(prompt.shown).toBe(true);
});
