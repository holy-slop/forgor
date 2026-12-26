import type { Task } from '../../../model';
import { MemorySyncStore } from '../../sync/store';
import { LocalStore } from '../localStore';
import { __regroupScans } from '../indexes';
import { updateTask as modelUpdateTask } from '../../../model/tree';
import {
  applyTaskDiff, applyTaskMap, createList, deleteList, deleteTasks, moveTasks, reorderLists, retagAllTasks, updateList, updateTask,
} from '../lists';

function makeStore() {
  let n = 0;
  return new LocalStore(new MemorySyncStore(), { newId: () => `id${++n}` });
}
const t = (uid: string, over: Partial<Task> = {}): Task => ({
  uid, title: uid, completed: false, sortOrder: 1024, tags: [], ...over,
});
const row = (id: string, listId: string, task: Task) => ({ id, listId, task });
const L = (id: string, order = 0) => ({ id, name: id, color: '#fff', order, readOnly: false });

describe('list and task mutations', () => {
  it('createList appends after the largest order; update and reorder work', () => {
    const store = makeStore();
    let id = '';
    store.transact((tx) => {
      tx.put('lists', 'A', L('A', 4));
      id = createList(tx, { name: 'N', color: '#000' });
      updateList(tx, 'A', { name: 'A2' });
    });
    const s = store.getState().tables.lists;
    expect(s.get(id)?.data).toMatchObject({ name: 'N', order: 5, readOnly: false });
    expect(s.get('A')?.data.name).toBe('A2');
    store.transact((tx) => reorderLists(tx, [id, 'A']));
    expect(store.getState().tables.lists.get(id)?.data.order).toBe(0);
    expect(store.getState().tables.lists.get('A')?.data.order).toBe(1);
  });

  it('applyTaskMap writes only changed tasks and skips the draft', () => {
    const store = makeStore();
    store.transact((tx) => {
      tx.put('lists', 'L', L('L'));
      tx.put('tasks', 'r1', row('r1', 'L', t('a')));
      tx.put('tasks', 'r2', row('r2', 'L', t('b')));
      tx.put('tasks', 'r3', row('r3', 'L', t('c')));
    });
    const prev = store.getState().index.tasksByList.get('L')!;
    store.transact((tx) => {
      applyTaskMap(tx, 'L', { a: { ...prev.a, title: 'A!' }, b: prev.b, n: t('n'), d: t('d') }, 'd');
    });
    const tasks = store.getState().tables.tasks;
    expect(tasks.get('r1')?.data.task.title).toBe('A!');
    expect(tasks.has('r3')).toBe(false);
    expect(tasks.get('r2')?.data.task).toBe(prev.b);
    expect([...tasks.values()].map((r) => r.data.task.uid).sort()).toEqual(['a', 'b', 'n']);
  });

  it('updateTask patches or reports missing', () => {
    const store = makeStore();
    store.transact((tx) => tx.put('tasks', 'r1', row('r1', 'L', t('a'))));
    let ok: boolean[] = [];
    store.transact((tx) => {
      ok = [updateTask(tx, 'L', 'a', { title: 'x' }), updateTask(tx, 'L', 'zz', { title: 'x' })];
    });
    expect(ok).toEqual([true, false]);
    expect(store.getState().tables.tasks.get('r1')?.data.task.title).toBe('x');
  });

  it('updateTask ignores uid, parentUid and sortOrder in the patch', () => {
    const store = makeStore();
    store.transact((tx) => tx.put('tasks', 'r1', row('r1', 'L', t('a', { parentUid: 'p' }))));
    store.transact((tx) => {
      updateTask(tx, 'L', 'a', { uid: 'z', parentUid: 'q', sortOrder: 5, title: 'x' });
    });
    const task = store.getState().tables.tasks.get('r1')!.data.task;
    expect([task.uid, task.parentUid, task.sortOrder, task.title]).toEqual(['a', 'p', 1024, 'x']);
    expect(store.getState().index.taskIdByUid.get('L')?.get('a')).toBe('r1');
    expect(store.getState().index.taskIdByUid.get('L')?.has('z')).toBe(false);
  });

  it('updateTask completes a recurring task like the model helper', () => {
    const now = '2026-03-01T10:00:00.000Z';
    const rec = t('a', { due: '2026-03-01T09:00:00.000Z', rrule: 'FREQ=DAILY' } as Partial<Task>);
    const expected = modelUpdateTask({ a: rec }, 'a', { completed: true }, now).a;
    const store = makeStore();
    store.transact((tx) => tx.put('tasks', 'r1', row('r1', 'L', rec)));
    store.transact((tx) => {
      updateTask(tx, 'L', 'a', { completed: true }, now);
    });
    expect(store.getState().tables.tasks.get('r1')?.data.task).toEqual(expected);
  });

  it('deleteTasks removes descendants', () => {
    const store = makeStore();
    store.transact((tx) => {
      tx.put('tasks', 'r1', row('r1', 'L', t('p')));
      tx.put('tasks', 'r2', row('r2', 'L', t('c', { parentUid: 'p' })));
      tx.put('tasks', 'r3', row('r3', 'L', t('o')));
    });
    let removed: string[] = [];
    store.transact((tx) => { removed = deleteTasks(tx, 'L', ['p'], 'user'); });
    expect([...removed].sort()).toEqual(['c', 'p']);
    expect([...store.getState().tables.tasks.keys()]).toEqual(['r3']);
  });

  it('deleteList cascades, and nothing deleted comes back after a relaunch', async () => {
    const store = makeStore();
    store.transact((tx) => {
      tx.put('lists', 'L', L('L'));
      tx.put('tasks', 'r1', row('r1', 'L', t('a')));
      tx.put('tasks', 'r2', row('r2', 'L', t('b')));
      tx.put('lists', 'K', L('K', 1));
      tx.put('tasks', 'r3', row('r3', 'K', t('c')));
    });
    await store.persisted();
    store.transact((tx) => deleteList(tx, 'L'));
    const s = store.getState();
    expect([...s.tables.lists.keys()]).toEqual(['K']);
    expect([...s.tables.tasks.keys()]).toEqual(['r3']);
    expect(s.index.tasksByList.has('L')).toBe(false);
    await store.persisted();
    const relaunched = new LocalStore(store.records);
    await relaunched.hydrate();
    const r = relaunched.getState();
    expect(relaunched.storageIssues()).toEqual([]);
    expect(r.tables).toEqual(s.tables);
    expect([...r.index.tasksByList.keys()]).toEqual(['K']);
  });

  it('remints colliding uids when moving a subtree', () => {
    const store = makeStore();
    store.transact((tx) => {
      tx.put('tasks', 's1', row('s1', 'S', t('a', { parentUid: 'x', sortOrder: 5 })));
      tx.put('tasks', 's2', row('s2', 'S', t('b', { parentUid: 'a' })));
      tx.put('tasks', 't1', row('t1', 'T', t('a', { title: 'orig', sortOrder: 3000 })));
      tx.put('tasks', 't2', row('t2', 'T', t('z', { sortOrder: 2000 })));
    });
    let res = { uid: '' };
    store.transact((tx) => { res = moveTasks(tx, 'S', 'a', 'T'); });
    expect(res.uid).not.toBe('a');
    const tasks = store.getState().tables.tasks;
    expect(tasks.get('s1')?.data.listId).toBe('T');
    const root = tasks.get('s1')!.data.task;
    expect(root.uid).toBe(res.uid);
    expect(root.parentUid).toBeUndefined();
    expect(root.sortOrder).toBe(3000 + 1024);
    expect(tasks.get('s2')?.data.task.parentUid).toBe(res.uid);
    expect(tasks.get('t1')?.data.task.title).toBe('orig');
    expect(tasks.get('t1')?.data.task.uid).toBe('a');
  });

  it('retagAllTasks merges by tagKey', () => {
    const store = makeStore();
    store.transact((tx) => {
      tx.put('tasks', 'r1', row('r1', 'L', t('a', { tags: ['Work', 'work'] })));
      tx.put('tasks', 'r2', row('r2', 'L', t('b', { tags: ['Home'] })));
    });
    let n = 0;
    store.transact((tx) => { n = retagAllTasks(tx, 'work', 'Home'); });
    expect(n).toBe(1);
    const tasks = store.getState().tables.tasks;
    expect(tasks.get('r1')?.data.task.tags).toEqual(['Home']);
    expect(tasks.get('r2')?.data.task.tags).toEqual(['Home']);
  });

  it('retagAllTasks leaves read-only lists alone', () => {
    const store = makeStore();
    store.transact((tx) => {
      tx.put('lists', 'L', L('L'));
      tx.put('lists', 'R', { ...L('R'), readOnly: true });
      tx.put('tasks', 'r1', row('r1', 'L', t('a', { tags: ['work'] })));
      tx.put('tasks', 'r2', row('r2', 'R', t('b', { tags: ['work'] })));
    });
    let n = 0;
    store.transact((tx) => { n = retagAllTasks(tx, 'work', null); });
    expect(n).toBe(1);
    const tasks = store.getState().tables.tasks;
    expect(tasks.get('r1')?.data.task.tags).toEqual([]);
    expect(tasks.get('r2')?.data.task.tags).toEqual(['work']);
  });
});

describe('applyTaskDiff', () => {
  it('rebuilds the index once per row for a bulk change, not once per write', () => {
    const store = makeStore();
    const N = 300;
    const from: Record<string, Task> = {};
    store.transact((tx) => {
      tx.put('lists', 'L', L('L'));
      for (let i = 0; i < N; i++) {
        from[`u${i}`] = t(`u${i}`);
        tx.put('tasks', `r${i}`, row(`r${i}`, 'L', from[`u${i}`]));
      }
    });
    const next = Object.fromEntries(Object.entries(from).map(([k, v]) => [k, { ...v, title: 'x' }]));
    __regroupScans.count = 0;
    store.transact((tx) => applyTaskDiff(tx, 'L', from, next));
    expect(__regroupScans.count).toBeLessThanOrEqual(N);
  });
});
