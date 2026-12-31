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
    const s = new ListSession(store, 'L');
    expect(s.dispatch({ type: 'addAtEnd' })).toBe(true);
    const { ui } = s.getSnapshot();
    expect(ui.draftUid).toBeDefined();
    expect(ui.tasks[ui.draftUid!]).toBeDefined();
    expect(Object.keys(stored(store))).toEqual(['a']);
    s.dispatch({ type: 'rename', uid: ui.draftUid!, title: 'New' });
    expect(s.getSnapshot().ui.draftUid).toBeUndefined();
    expect(stored(store)[ui.draftUid!]?.title).toBe('New');
  });

  it('a list deleted elsewhere is gone and takes no edit until it is back', () => {
    const store = makeStore();
    seed(store, [t('a')]);
    const s = new ListSession(store, 'L');
    s.dispatch({ type: 'addAtEnd' });
    expect(s.getSnapshot().gone).toBeUndefined();
    store.transact((tx) => { tx.purge('tasks', 'r0'); tx.purge('lists', 'L'); }, { source: 'sync' });
    expect(s.getSnapshot()).toMatchObject({ gone: true, readOnly: true });
    expect(s.dispatch({ type: 'addAtEnd' })).toBe(false);
    // The screen ends the edit.
    expect(s.dispatch({ type: 'stopEditing' })).toBe(true);
    expect(s.getSnapshot().ui).toMatchObject({ tasks: {}, editingUid: undefined });
    seed(store, [t('a')]);
    expect(s.getSnapshot()).toMatchObject({ readOnly: false });
    expect(s.getSnapshot().gone).toBeUndefined();
    expect(s.dispatch({ type: 'rename', uid: 'a', title: 'A' })).toBe(true);
  });

  it('a list deleted here is not gone, unless it is deleted elsewhere after it came back', () => {
    const store = makeStore();
    seed(store, []);
    const s = new ListSession(store, 'L');
    const purge = () => store.transact((tx) => tx.purge('lists', 'L'));
    s.deleteHere();
    purge();
    expect(s.getSnapshot()).toMatchObject({ readOnly: false });
    expect(s.getSnapshot().gone).toBeUndefined();
    seed(store, []);
    s.getSnapshot();
    purge();
    expect(s.getSnapshot().gone).toBe(true);
  });

  it('setCompleted, indent and flatMove persist through the store', () => {
    const store = makeStore();
    seed(store, [t('a', { sortOrder: 1024 }), t('b', { sortOrder: 2048 }), t('c', { sortOrder: 3072 })]);
    const s = new ListSession(store, 'L');
    s.dispatch({ type: 'setCompleted', uid: 'a', completed: true, nowIso: NOW() });
    s.dispatch({ type: 'indent', uid: 'b' });
    const other = new ListSession(store, 'L');
    expect(other.getSnapshot().ui.tasks.a.completed).toBe(true);
    expect(other.getSnapshot().ui.tasks.b.parentUid).toBe('a');
    s.dispatch({ type: 'setShowCompleted', value: true });
    const before = stored(store).c.sortOrder;
    s.dispatch({ type: 'flatMove', sourceIndex: 2, destination: 0, mode: 'sibling' } as never);
    expect(stored(store).c.sortOrder).not.toBe(before);
    expect(new ListSession(store, 'L').getSnapshot().ui.tasks.c.sortOrder).toBe(stored(store).c.sortOrder);
  });

  it('a read-only list refuses edits with a notice', () => {
    const store = makeStore();
    seed(store, [t('a')], true);
    const s = new ListSession(store, 'L');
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
    const s = new ListSession(store, 'L');
    const first = s.getSnapshot();
    store.transact((tx) => tx.put('tasks', 'x', { id: 'x', listId: 'M', task: t('z') }));
    expect(s.getSnapshot()).toBe(first);
    store.transact((tx) => tx.put('tasks', 'r0', { id: 'r0', listId: 'L', task: t('a', { title: 'A2' }) }));
    expect(s.getSnapshot()).not.toBe(first);
  });

  it('collapse and showCompleted stay per session and never reach the records', () => {
    const store = makeStore();
    seed(store, [t('a')]);
    const s = new ListSession(store, 'L');
    const other = new ListSession(store, 'L');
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
    const s = new ListSession(store, 'L');
    expect(s.dispatch({ type: 'load', tasks: {} })).toBe(false);
    expect(s.deleteTasks(['a'], 'user')).toBe(true);
    expect(Object.keys(stored(store))).toEqual([]);
    store.transact((tx) => tx.remove('lists', 'L'));
    expect(s.dispatch({ type: 'addAtEnd' })).toBe(false);
    expect(s.getSnapshot().notice).toBeUndefined();
  });

  it('discardRefusedEdit drops a refused in-place edit: the row stops editing and shows the stored title', () => {
    const store = makeStore();
    seed(store, [t('a')]);
    const s = new ListSession(store, 'L');
    s.dispatch({ type: 'startEditing', uid: 'a' });
    store.transact((tx) => tx.put('lists', 'L', L('L', true)));
    expect(s.dispatch({ type: 'blurEdit', uid: 'a', title: 'typed' })).toBe(false);
    const refused = s.getSnapshot().refusedEdit!;
    expect(refused).toMatchObject({ uid: 'a', title: 'typed' });
    expect(s.getSnapshot().ui.editingUid).toBe('a');
    const listener = jest.fn();
    s.subscribe(listener);
    // Another edit than the one refused (a stale one) drops nothing.
    s.discardRefusedEdit({ ...refused });
    expect(s.getSnapshot().refusedEdit).toBe(refused);
    expect(listener).not.toHaveBeenCalled();
    const before = store.getState();
    s.discardRefusedEdit(refused);
    const snap = s.getSnapshot();
    expect(snap.refusedEdit).toBeUndefined();
    expect(snap.ui.editingUid).toBeUndefined();
    expect(snap.ui.tasks.a.title).toBe('a');
    expect(store.getState()).toBe(before);
    expect(listener).toHaveBeenCalledTimes(1);
    // The notice stays until it is seen.
    expect(snap.notice).toBe(READ_ONLY_NOTICE);
  });

  it('discardRefusedEdit drops a refused blank draft, which was never stored', () => {
    const store = makeStore();
    seed(store, [t('a')]);
    const s = new ListSession(store, 'L');
    s.dispatch({ type: 'addAtEnd' });
    const draft = s.getSnapshot().ui.draftUid!;
    store.transact((tx) => tx.put('lists', 'L', L('L', true)));
    expect(s.dispatch({ type: 'blurEdit', uid: draft, title: 'typed' })).toBe(false);
    s.discardRefusedEdit(s.getSnapshot().refusedEdit!);
    const { ui } = s.getSnapshot();
    expect(ui.draftUid).toBeUndefined();
    expect(ui.editingUid).toBeUndefined();
    expect(ui.tasks[draft]).toBeUndefined();
    expect(Object.keys(stored(store))).toEqual(['a']);
  });

  it('refuses startEditing on a read-only list with the notice', () => {
    const store = makeStore();
    seed(store, [t('a')], true);
    const s = new ListSession(store, 'L');
    expect(s.dispatch({ type: 'startEditing', uid: 'a' })).toBe(false);
    expect(s.getSnapshot().notice).toBe(READ_ONLY_NOTICE);
    expect(s.getSnapshot().ui.editingUid).toBeUndefined();
  });

  it('keeps a blank draft across another session write; submitEdit chains leave one unstored blank', () => {
    const store = makeStore();
    seed(store, [t('a')]);
    const s = new ListSession(store, 'L');
    const other = new ListSession(store, 'L');
    s.dispatch({ type: 'addAtEnd' });
    const d1 = s.getSnapshot().ui.draftUid!;
    other.dispatch({ type: 'rename', uid: 'a', title: 'A2' });
    expect(s.getSnapshot().ui.draftUid).toBe(d1);
    expect(s.getSnapshot().ui.tasks[d1]).toBeDefined();
    expect(s.getSnapshot().ui.tasks.a.title).toBe('A2');
    s.dispatch({ type: 'submitEdit', uid: d1, title: 'One' });
    const d2 = s.getSnapshot().ui.draftUid!;
    s.dispatch({ type: 'submitEdit', uid: d2, title: 'Two' });
    const { ui } = s.getSnapshot();
    const blanks = Object.values(ui.tasks).filter((x) => x.title.trim() === '');
    expect(blanks).toHaveLength(1);
    expect(blanks[0].uid).toBe(ui.draftUid);
    expect(stored(store)[ui.draftUid!]).toBeUndefined();
    expect(Object.values(stored(store)).map((x) => x.title).sort()).toEqual(['A2', 'One', 'Two']);
  });

  it('setTasks is a user edit: it writes what changed, keeps the blank draft unstored and is refused when read-only', () => {
    const store = makeStore();
    seed(store, [t('a'), t('b', { sortOrder: 2048 }), t('c', { sortOrder: 3072 })]);
    const s = new ListSession(store, 'L');
    s.dispatch({ type: 'addAtEnd' });
    const d = s.getSnapshot().ui.draftUid!;
    const { tasks } = s.getSnapshot().ui;
    const next = { ...tasks, b: { ...tasks.b, parentUid: 'a' } };
    delete (next as Record<string, Task>).c;
    expect(s.dispatch({ type: 'setTasks', tasks: next })).toBe(true);
    expect(stored(store).b.parentUid).toBe('a');
    expect(stored(store).c).toBeUndefined();
    expect(stored(store)[d]).toBeUndefined();
    expect(s.getSnapshot().ui.draftUid).toBe(d);
    // A map without the draft drops it.
    const { [d]: _draft, ...rest } = s.getSnapshot().ui.tasks;
    expect(s.dispatch({ type: 'setTasks', tasks: rest })).toBe(true);
    expect(s.getSnapshot().ui.draftUid).toBeUndefined();
    expect(s.getSnapshot().ui.tasks[d]).toBeUndefined();

    const ro = makeStore();
    seed(ro, [t('a')], true);
    const r = new ListSession(ro, 'L');
    const before = ro.getState();
    expect(r.dispatch({ type: 'setTasks', tasks: {} })).toBe(false);
    expect(r.getSnapshot().notice).toBe(READ_ONLY_NOTICE);
    expect(ro.getState()).toBe(before);
  });

  it('deleteTasks of the draft uid discards the draft; unrelated deletes keep the identity', () => {
    const store = makeStore();
    seed(store, [t('a')]);
    const s = new ListSession(store, 'L');
    s.dispatch({ type: 'addAtEnd' });
    const d = s.getSnapshot().ui.draftUid!;
    expect(s.deleteTasks([d], 'user')).toBe(true);
    const snap = s.getSnapshot();
    expect(snap.ui.draftUid).toBeUndefined();
    expect(snap.ui.editingUid).toBeUndefined();
    expect(snap.ui.tasks[d]).toBeUndefined();
    s.deleteTasks(['nope'], 'user');
    expect(s.getSnapshot()).toBe(snap);
  });

  it('setTasks leaves a task alone that arrived after the screen\'s snapshot', () => {
    const store = makeStore();
    seed(store, [t('a'), t('b')]);
    const s = new ListSession(store, 'L');
    const old = s.getSnapshot().ui.tasks;
    store.transact((tx) => tx.put('tasks', 'rx', { id: 'rx', listId: 'L', task: t('x') }), { source: 'sync' });
    const puts = jest.spyOn(store, 'transact');
    s.dispatch({ type: 'setTasks', tasks: { ...old, a: { ...old.a, title: 'renamed' } } });
    expect(stored(store).x).toBeDefined();
    expect(stored(store).a.title).toBe('renamed');
    expect(stored(store).b).toBeDefined();
    puts.mockRestore();
  });

  it('a blank draft that gains a child is stored', () => {
    const store = makeStore();
    seed(store, [t('a', { sortOrder: 1024 }), t('b', { sortOrder: 2048 })]);
    const s = new ListSession(store, 'L');
    s.dispatch({ type: 'addAtEnd' });
    const draft = s.getSnapshot().ui.draftUid!;
    s.dispatch({ type: 'flatMove', sourceIndex: 2, destination: 1, mode: 'sibling' } as never);
    expect(s.getSnapshot().ui.draftUid).toBe(draft);
    expect(stored(store)[draft]).toBeUndefined();
    s.dispatch({ type: 'indent', uid: 'b' });
    expect(stored(store).b.parentUid).toBe(draft);
    expect(stored(store)[draft]).toBeDefined();
  });
});
