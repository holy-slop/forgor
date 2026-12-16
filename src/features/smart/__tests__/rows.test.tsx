import { AppState } from 'react-native';
import { act, useSyncExternalStore } from 'react';
import { createRoot } from 'test-renderer';
import { AccountStore } from '../../../data/accountStore';
import { createDemoStore, DEMO_LISTS, MemoryListCollections } from '../../../data/demo';
import { MemoryKeyValueStore } from '../../../data/local';
import { sectionsFor } from '../sections';
import { useSmartRows } from '../useSmartRows';

jest.mock('../../../ui/theme', () => ({ DEFAULT_LIST_COLOR: '#007AFF' }));

async function setup() {
  const now = new Date(2026, 11, 16, 12);
  const store = new AccountStore({
    local: new MemoryKeyValueStore(),
    lists: new MemoryListCollections(DEMO_LISTS),
    todos: createDemoStore(now),
    now: () => now,
  });
  await store.refresh();
  const root = createRoot();
  let rows!: ReturnType<typeof useSmartRows>;
  function Screen() {
    const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
    rows = useSmartRows(store, sectionsFor('smart:Scheduled', snap, now, false));
    return <>{rows.bindings}</>;
  }
  await act(async () => root.render(<Screen />));
  const url = DEMO_LISTS[1].url;
  const day = '2026-12-19';
  await act(async () => rows.add(url, { id: day, day, items: [] }));
  function editor() {
    const group = rows.groups.find((g) => g.id === day)!;
    const item = group.items.find(
      (i) => i.kind === 'task' && i.listUrl === url && rows.props(i, group)?.isEditing && i.task.title === '',
    );
    if (item?.kind !== 'task') throw Error('Missing active editor');
    return { uid: item.task.uid, actions: rows.props(item, group)!.actions };
  }
  return { editor, root, store, url, day, add: (target = day) => rows.add(url, { id: target, day: target, items: [] }) };
}

test('Scheduled commits to the target calendar on Return and when leaving, retaining the chosen date', async () => {
  const { editor, root, store, url, day } = await setup();
  const first = editor();
  await act(async () => first.actions.submitTitle(first.uid, 'first'));
  const second = editor();
  await act(async () => second.actions.focusTitle(second.uid));
  second.actions.drafts.set(second.uid, 'second');
  await act(async () => root.unmount());
  await store.flush();
  await store.refresh({ full: true });
  expect(store.task(url, first.uid)).toMatchObject({ title: 'first', due: day });
  expect(store.task(url, second.uid)).toMatchObject({ title: 'second', due: day });
  store.dispose();
});

test.each(['timeout', 'unmount'])('Scheduled drops an unfocused draft on %s', async reason => {
  jest.useFakeTimers();
  try {
    const { editor, root, store, url, add } = await setup();
    const { uid } = editor();
    await act(async () => add());
    expect(store.controllerFor(url).getSnapshot().ui.editingUid).toBe(uid);
    if (reason === 'timeout') {
      // FX6 I2: kept while its row hasn't mounted (an off-screen section)...
      await act(async () => { jest.advanceTimersByTime(801); });
      expect(store.task(url, uid)).toBeDefined();
      // ...dropped once a mounted field never takes focus.
      const { actions } = editor();
      await act(async () => actions.registerField(uid, { blur: async () => {}, current: () => '' }));
      await act(async () => { jest.advanceTimersByTime(801); });
      expect(store.task(url, uid)).toBeUndefined();
    }
    await act(async () => root.unmount());
    expect(store.task(url, uid)).toBeUndefined();
    store.dispose();
  } finally {
    jest.useRealTimers();
  }
});

test('focus protects the draft until background, and + keeps a typed predecessor', async () => {
  jest.useFakeTimers();
  const listener = jest.spyOn(AppState, 'addEventListener');
  try {
    const { editor, root, store, url, add } = await setup();
    const first = editor();
    await act(async () => first.actions.focusTitle(first.uid));
    await act(async () => { jest.advanceTimersByTime(801); });
    expect(editor().uid).toBe(first.uid);
    first.actions.drafts.set(first.uid, 'Keep me');
    await act(async () => add());
    const second = editor();
    expect(second.uid).not.toBe(first.uid);
    await act(async () => second.actions.focusTitle(second.uid));
    second.actions.drafts.set(second.uid, '   ');
    await act(async () => {
      for (const [event, handler] of listener.mock.calls) {
        if (event === 'change') handler('background');
      }
    });
    expect(store.task(url, first.uid)?.title).toBe('Keep me');
    expect(store.task(url, second.uid)).toBeUndefined();
    await act(async () => root.unmount());
    store.dispose();
  } finally {
    listener.mockClear();
    jest.useRealTimers();
  }
});

test('Scheduled gives a reused draft a fresh deadline in another date section', async () => {
  jest.useFakeTimers();
  try {
    const { editor, root, store, url, add } = await setup();
    const { uid, actions } = editor();
    const old = { blur: async () => {} };
    await act(async () => {
      actions.registerField(uid, old);
      actions.focusTitle(uid);
    });
    await act(async () => { jest.advanceTimersByTime(801); });
    await act(async () => add('2026-12-20'));
    expect(store.task(url, uid)?.due).toBe('2026-12-20');
    await act(async () => {
      actions.registerField(uid, null);
      actions.registerField(uid, { blur: async () => {}, current: () => '' });
      actions.focusTitle(uid, old);
      actions.blurTitle(uid, '', old);
    });
    await act(async () => { jest.advanceTimersByTime(799); });
    expect(store.task(url, uid)).toBeDefined();
    await act(async () => { jest.advanceTimersByTime(2); });
    expect(store.task(url, uid)).toBeUndefined();
    await act(async () => root.unmount());
    store.dispose();
  } finally {
    jest.useRealTimers();
  }
});

test('Scheduled retains the Backspaced editor through + until the handoff expires', async () => {
  jest.useFakeTimers();
  try {
    const { editor, root, store, url, add } = await setup();
    const first = editor();
    await act(async () => first.actions.submitTitle(first.uid, 'First'));
    const outgoing = editor();
    await act(async () => outgoing.actions.focusTitle(outgoing.uid));
    await act(async () => outgoing.actions.backspaceEmpty(outgoing.uid));
    await act(async () => add('2026-12-20'));
    const next = store.controllerFor(url).getSnapshot().ui.draftUid!;
    expect(next).toBeDefined();
    expect(next).not.toBe(outgoing.uid);
    expect(store.task(url, outgoing.uid)).toBeUndefined();
    await act(async () => { jest.advanceTimersByTime(799); });
    expect(editor().uid).toBe(outgoing.uid);
    await act(async () => { jest.advanceTimersByTime(2); });
    expect(() => editor()).toThrow('Missing active editor');
    await act(async () => root.unmount());
    store.dispose();
  } finally {
    jest.useRealTimers();
  }
});
