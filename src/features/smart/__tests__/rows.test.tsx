import { AppState } from 'react-native';
import { act, useSyncExternalStore } from 'react';
import { createRoot } from 'test-renderer';
import { demoWorkspace } from '../../__tests__/helpers/workspaceSource';
import { sectionsFor } from '../sections';
import { useSmartRows } from '../useSmartRows';

jest.mock('../../../ui/theme', () => ({ DEFAULT_LIST_COLOR: '#007AFF' }));

async function setup() {
  const now = new Date(2026, 11, 16, 12);
  const { account, ids } = await demoWorkspace(now);
  const root = createRoot();
  let rows!: ReturnType<typeof useSmartRows>;
  function Screen() {
    const tasks = useSyncExternalStore(account.subscribe, account.tasks);
    rows = useSmartRows(account, sectionsFor('smart:Scheduled', { tasks, dueItems: [] }, now, false));
    return <>{rows.bindings}</>;
  }
  await act(async () => root.render(<Screen />));
  const listId = ids.Groceries;
  // A stored reminder, or the blank draft (kept in the list's own state until it has a title).
  const task = (uid: string) => account.listSource(listId).getSnapshot().ui.tasks[uid];
  const day = '2026-12-19';
  await act(async () => rows.add(listId, { id: day, day, items: [] }));
  function editor() {
    const group = rows.groups.find((g) => g.id === day)!;
    const item = group.items.find(
      (i) => i.kind === 'task' && i.listId === listId && rows.props(i, group)?.isEditing && i.task.title === '',
    );
    if (item?.kind !== 'task') throw Error('Missing active editor');
    return { uid: item.task.uid, actions: rows.props(item, group)!.actions };
  }
  return { editor, root, account, task, listId, day, add: (target = day) => rows.add(listId, { id: target, day: target, items: [] }) };
}

test('Scheduled commits to the target calendar on Return and when leaving, retaining the chosen date', async () => {
  const { editor, root, account, listId, day } = await setup();
  const first = editor();
  await act(async () => first.actions.submitTitle(first.uid, 'first'));
  const second = editor();
  await act(async () => second.actions.focusTitle(second.uid));
  second.actions.drafts.set(second.uid, 'second');
  await act(async () => root.unmount());
  expect(account.task(listId, first.uid)).toMatchObject({ title: 'first', due: day });
  expect(account.task(listId, second.uid)).toMatchObject({ title: 'second', due: day });
});

test.each(['timeout', 'unmount'])('Scheduled drops an unfocused draft on %s', async reason => {
  jest.useFakeTimers();
  try {
    const { editor, root, account, task, listId, add } = await setup();
    const { uid } = editor();
    await act(async () => add());
    expect(account.listSource(listId).getSnapshot().ui.editingUid).toBe(uid);
    if (reason === 'timeout') {
      // FX6 I2: kept while its row hasn't mounted (an off-screen section)...
      await act(async () => { jest.advanceTimersByTime(801); });
      expect(task(uid)).toBeDefined();
      // ...dropped once a mounted field never takes focus: blurred first, gone after the same time again.
      const { actions } = editor();
      await act(async () => actions.registerField(uid, { blur: async () => {}, current: () => '' }));
      await act(async () => { jest.advanceTimersByTime(801); });
      await act(async () => { jest.advanceTimersByTime(801); });
      expect(task(uid)).toBeUndefined();
    }
    await act(async () => root.unmount());
    expect(task(uid)).toBeUndefined();
  } finally {
    jest.useRealTimers();
  }
});

test('focus protects the draft until background, and + keeps a typed predecessor', async () => {
  jest.useFakeTimers();
  const listener = jest.spyOn(AppState, 'addEventListener');
  try {
    const { editor, root, task, add } = await setup();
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
    expect(task(first.uid)?.title).toBe('Keep me');
    expect(task(second.uid)).toBeUndefined();
    await act(async () => root.unmount());
  } finally {
    listener.mockClear();
    jest.useRealTimers();
  }
});

test('Scheduled gives a reused draft a fresh deadline in another date section', async () => {
  jest.useFakeTimers();
  try {
    const { editor, root, task, add } = await setup();
    const { uid, actions } = editor();
    const old = { blur: async () => {} };
    await act(async () => {
      actions.registerField(uid, old);
      actions.focusTitle(uid);
    });
    await act(async () => { jest.advanceTimersByTime(801); });
    await act(async () => add('2026-12-20'));
    expect(task(uid)?.due).toBe('2026-12-20');
    await act(async () => {
      actions.registerField(uid, null);
      actions.registerField(uid, { blur: async () => {}, current: () => '' });
      actions.focusTitle(uid, old);
      actions.blurTitle(uid, '', old);
    });
    await act(async () => { jest.advanceTimersByTime(799); });
    expect(task(uid)).toBeDefined();
    await act(async () => { jest.advanceTimersByTime(2); });
    // Blurred now, and gone after the same time again.
    expect(task(uid)).toBeDefined();
    await act(async () => { jest.advanceTimersByTime(801); });
    expect(task(uid)).toBeUndefined();
    await act(async () => root.unmount());
  } finally {
    jest.useRealTimers();
  }
});

test('Backspace in an emptied reminder of a smart list deletes it', async () => {
  const { editor, root, task } = await setup();
  const first = editor();
  await act(async () => first.actions.focusTitle(first.uid));
  await act(async () => first.actions.submitTitle(first.uid, 'First'));
  const second = editor();
  await act(async () => second.actions.focusTitle(second.uid));
  await act(async () => second.actions.submitTitle(second.uid, 'Second'));
  const blank = editor();
  await act(async () => blank.actions.focusTitle(blank.uid));
  await act(async () => blank.actions.backspaceEmpty(blank.uid));
  await act(async () => blank.actions.focusTitle(second.uid));
  expect(task(second.uid)?.title).toBe('Second');
  await act(async () => {
    second.actions.drafts.set(second.uid, '');
    second.actions.backspaceEmpty(second.uid);
  });
  await act(async () => second.actions.focusTitle(first.uid));
  expect(task(second.uid)).toBeUndefined();
  expect(task(first.uid)?.title).toBe('First');
  await act(async () => root.unmount());
});

test('Scheduled retains the Backspaced editor through + until the handoff expires', async () => {
  jest.useFakeTimers();
  try {
    const { editor, root, account, task, listId, add } = await setup();
    const first = editor();
    await act(async () => first.actions.submitTitle(first.uid, 'First'));
    const outgoing = editor();
    await act(async () => outgoing.actions.focusTitle(outgoing.uid));
    await act(async () => outgoing.actions.backspaceEmpty(outgoing.uid));
    await act(async () => add('2026-12-20'));
    const next = account.listSource(listId).getSnapshot().ui.draftUid!;
    expect(next).toBeDefined();
    expect(next).not.toBe(outgoing.uid);
    expect(task(outgoing.uid)).toBeUndefined();
    await act(async () => { jest.advanceTimersByTime(799); });
    expect(editor().uid).toBe(outgoing.uid);
    await act(async () => { jest.advanceTimersByTime(2); });
    expect(() => editor()).toThrow('Missing active editor');
    await act(async () => root.unmount());
  } finally {
    jest.useRealTimers();
  }
});
