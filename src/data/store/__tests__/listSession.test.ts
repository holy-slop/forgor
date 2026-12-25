import type { Task } from '../../../model';
import { MemorySyncStore } from '../../sync/store';
import { LocalStore } from '../localStore';
import { ListSession, READ_ONLY_NOTICE } from '../listSession';

function makeStore() {
  let n = 0;
  return new LocalStore(new MemorySyncStore(), { newId: () => `id${++n}` });
}
const t = (uid: string, over: Partial<Task> = {}): Task => ({
  uid, title: uid, completed: false, sortOrder: 1024, tags: [], ...over,
});
const L = (id: string, readOnly = false) => ({ id, name: id, color: '#fff', order: 0, readOnly });
function seed(store: LocalStore, tasks: Task[], readOnly = false) {
  store.transact((tx) => {
    tx.put('lists', 'L', L('L', readOnly));
    tasks.forEach((task, i) => tx.put('tasks', `r${i}`, { id: `r${i}`, listId: 'L', task }));
  });
}
const stored = (store: LocalStore) => store.getState().index.tasksByList.get('L') ?? {};
const NOW = () => '2026-01-01T00:00:00Z';

describe('ListSession', () => {
  it('addAtEnd keeps the blank draft out of the store until it gets a title', () => {
    const store = makeStore();
    seed(store, [t('a')]);
    const s = new ListSession(store, 'L', NOW);
    expect(s.dispatch({ type: 'addAtEnd' })).toBe(true);
    const { ui } = s.getSnapshot();
    expect(ui.draftUid).toBeDefined();
    expect(ui.tasks[ui.draftUid!]).toBeDefined();
    expect(Object.keys(stored(store))).toEqual(['a']);
    s.dispatch({ type: 'rename', uid: ui.draftUid!, title: 'New' });
    expect(s.getSnapshot().ui.draftUid).toBeUndefined();
    expect(stored(store)[ui.draftUid!]?.title).toBe('New');
  });

  it('setCompleted, indent and flatMove persist through the store', () => {
    const store = makeStore();
    seed(store, [t('a', { sortOrder: 1024 }), t('b', { sortOrder: 2048 }), t('c', { sortOrder: 3072 })]);
    const s = new ListSession(store, 'L', NOW);
    s.dispatch({ type: 'setCompleted', uid: 'a', completed: true, nowIso: NOW() });
    s.dispatch({ type: 'indent', uid: 'b' });
    const other = new ListSession(store, 'L', NOW);
    expect(other.getSnapshot().ui.tasks.a.completed).toBe(true);
    expect(other.getSnapshot().ui.tasks.b.parentUid).toBe('a');
    s.dispatch({ type: 'setShowCompleted', value: true });
    const before = stored(store).c.sortOrder;
    s.dispatch({ type: 'flatMove', sourceIndex: 2, destination: 0, mode: 'sibling' } as never);
    expect(stored(store).c.sortOrder).not.toBe(before);
    expect(new ListSession(store, 'L', NOW).getSnapshot().ui.tasks.c.sortOrder).toBe(stored(store).c.sortOrder);
  });

  it('a read-only list refuses edits with a notice', () => {
    const store = makeStore();
    seed(store, [t('a')], true);
    const s = new ListSession(store, 'L', NOW);
    const before = store.getState();
    expect(s.dispatch({ type: 'rename', uid: 'a', title: 'typed' })).toBe(false);
    const snap = s.getSnapshot();
    expect(snap.readOnly).toBe(true);
    expect(snap.notice).toBe(READ_ONLY_NOTICE);
    expect(snap.refusedEdit).toMatchObject({ title: 'typed' });
    expect(store.getState()).toBe(before);
    s.clearNotice(snap.noticeId! + 99);
    expect(s.getSnapshot().notice).toBe(READ_ONLY_NOTICE);
    s.clearNotice(snap.noticeId);
    expect(s.getSnapshot().notice).toBeUndefined();
  });

  it('getSnapshot keeps its identity when another list changes', () => {
    const store = makeStore();
    seed(store, [t('a')]);
    store.transact((tx) => tx.put('lists', 'M', L('M')));
    const s = new ListSession(store, 'L', NOW);
    const first = s.getSnapshot();
    store.transact((tx) => tx.put('tasks', 'x', { id: 'x', listId: 'M', task: t('z') }));
    expect(s.getSnapshot()).toBe(first);
    store.transact((tx) => tx.put('tasks', 'r0', { id: 'r0', listId: 'L', task: t('a', { title: 'A2' }) }));
    expect(s.getSnapshot()).not.toBe(first);
  });

  it('collapse and showCompleted stay per session and never reach the records', () => {
    const store = makeStore();
    seed(store, [t('a')]);
    const s = new ListSession(store, 'L', NOW);
    const other = new ListSession(store, 'L', NOW);
    const before = store.getState();
    s.dispatch({ type: 'toggleCollapsed', uid: 'a' });
    s.dispatch({ type: 'setShowCompleted', value: true });
    expect(s.getSnapshot().ui.collapsed.has('a')).toBe(true);
    expect(s.getSnapshot().ui.showCompleted).toBe(true);
    expect(other.getSnapshot().ui.collapsed.has('a')).toBe(false);
    expect(store.getState()).toBe(before);
  });

  it('refuses a deleted list without a notice, ignores load, deletes subtrees', () => {
    const store = makeStore();
    seed(store, [t('a'), t('b', { parentUid: 'a' })]);
    const s = new ListSession(store, 'L', NOW);
    expect(s.dispatch({ type: 'load', tasks: {} })).toBe(false);
    expect(s.deleteTasks(['a'], 'user')).toBe(true);
    expect(Object.keys(stored(store))).toEqual([]);
    store.transact((tx) => tx.remove('lists', 'L'));
    expect(s.dispatch({ type: 'addAtEnd' })).toBe(false);
    expect(s.getSnapshot().notice).toBeUndefined();
  });
});
