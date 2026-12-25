import type { Task } from '../../../model';
import { MemorySyncStore } from '../../sync/store';
import { __regroupScans, emptyIndexes, updateIndexes } from '../indexes';
import { LocalStore } from '../localStore';

const t = (uid: string): Task => ({ uid, title: uid, completed: false, sortOrder: 1, tags: [] }) as Task;
const L = (id: string) => ({ id, name: id, color: '#fff', order: 0, readOnly: false });

function fullRebuild(store: LocalStore) {
  const { tables } = store.getState();
  const changed = new Map([['tasks' as const, new Set(tables.tasks.keys())]]);
  return updateIndexes(emptyIndexes(), tables, changed, { ...tables, tasks: new Map() });
}

describe('task index rebuild', () => {
  it('touches only changed rows', () => {
    const store = new LocalStore(new MemorySyncStore());
    store.transact((tx) => {
      tx.put('lists', 'L', L('L'));
      for (let i = 0; i < 1000; i++) tx.put('tasks', `r${i}`, { id: `r${i}`, listId: 'L', task: t(`u${i}`) });
    });
    __regroupScans.count = 0;
    store.transact((tx) => tx.put('tasks', 'r5', { id: 'r5', listId: 'L', task: { ...t('u5'), title: 'x' } }));
    expect(__regroupScans.count).toBe(1);
    expect(store.getState().index.tasksByList.get('L')!.u5.title).toBe('x');
  });

  it('equals a full rebuild after puts, moves, uid changes and removes', () => {
    const store = new LocalStore(new MemorySyncStore());
    const check = () => {
      const full = fullRebuild(store);
      expect(store.getState().index.tasksByList).toEqual(full.tasksByList);
      expect(store.getState().index.taskIdByUid).toEqual(full.taskIdByUid);
    };
    store.transact((tx) => {
      tx.put('lists', 'L', L('L'));
      tx.put('lists', 'M', L('M'));
      for (const i of [1, 2, 3]) tx.put('tasks', `r${i}`, { id: `r${i}`, listId: 'L', task: t(`u${i}`) });
    });
    check();
    store.transact((tx) => tx.put('tasks', 'r1', { id: 'r1', listId: 'M', task: t('u1') }));
    check();
    store.transact((tx) => tx.put('tasks', 'r2', { id: 'r2', listId: 'L', task: t('u9') }));
    check();
    store.transact((tx) => {
      tx.put('tasks', 'r2', { id: 'r2', listId: 'L', task: t('u3') });
      tx.put('tasks', 'r3', { id: 'r3', listId: 'L', task: t('u2') });
    });
    check();
    store.transact((tx) => tx.remove('tasks', 'r1'));
    store.transact((tx) => tx.remove('tasks', 'r2'));
    store.transact((tx) => tx.remove('tasks', 'r3'));
    check();
    expect(store.getState().index.tasksByList.size).toBe(0);
  });
});
