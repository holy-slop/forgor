import type { Card, Task } from '../../../model';
import { MemorySyncStore, type SyncStore } from '../../sync/store';
import { LocalStore } from '../localStore';

function makeStore() {
  let n = 0;
  return new LocalStore(new MemorySyncStore(), { newId: () => `id${++n}` });
}

const list = { id: 'L', name: 'L', color: '#fff', order: 0, readOnly: false };
const task = (uid: string): Task => ({ uid, summary: uid }) as unknown as Task;
const card = (id: string, order: number, over: Partial<Card> = {}): Card => ({
  id, boardId: 'B', columnId: 'C', title: id, description: '', order, due: null, done: null,
  archived: false, labelIds: [], createdAt: '2026-01-01T00:00:00Z', ...over,
});

describe('LocalStore', () => {
  it('transact puts rows and indexes tasks by list and uid', () => {
    const store = makeStore();
    store.transact((tx) => {
      tx.put('lists', 'L', list);
      tx.put('tasks', 'r1', { id: 'r1', listId: 'L', task: task('u1') });
      tx.put('tasks', 'r2', { id: 'r2', listId: 'L', task: task('u2') });
    });
    const { index } = store.getState();
    expect(Object.keys(index.tasksByList.get('L') ?? {})).toEqual(['u1', 'u2']);
    expect(index.taskIdByUid.get('L')?.get('u1')).toBe('r1');
  });

  it('notifies once per changing transaction and not for an empty one', () => {
    const store = makeStore();
    const listener = jest.fn();
    store.subscribe(listener);
    store.transact(() => undefined);
    expect(listener).not.toHaveBeenCalled();
    store.transact((tx) => {
      tx.put('lists', 'L', list);
      tx.put('cards', 'a', card('a', 1));
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps the identity of untouched tables and index entries', () => {
    const store = makeStore();
    store.transact((tx) => {
      tx.put('lists', 'L', list);
      tx.put('tasks', 'r1', { id: 'r1', listId: 'L', task: task('u1') });
      tx.put('cards', 'a', card('a', 1));
    });
    const before = store.getState();
    store.transact((tx) => tx.put('cards', 'b', card('b', 2)));
    const after = store.getState();
    expect(after.tables.lists).toBe(before.tables.lists);
    expect(after.index.tasksByList).toBe(before.index.tasksByList);
    expect(after.tables.cards).not.toBe(before.tables.cards);
  });

  it('rolls back a throwing transaction', () => {
    const store = makeStore();
    const listener = jest.fn();
    store.subscribe(listener);
    const before = store.getState();
    expect(() =>
      store.transact((tx) => {
        tx.put('lists', 'L', list);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(store.getState()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it('remove deletes a local row and tombstones a synced one', () => {
    const store = makeStore();
    store.transact((tx) => {
      tx.put('cards', 'local', card('local', 1));
      tx.put('cards', 'synced', card('synced', 2));
    });
    store.setSync('cards', 'synced', { backend: 'test' });
    store.transact((tx) => {
      tx.remove('cards', 'local');
      tx.remove('cards', 'synced');
    });
    const { tables, index } = store.getState();
    expect(tables.cards.has('local')).toBe(false);
    expect(tables.cards.get('synced')?.sync?.deleted).toEqual({ reason: 'user' });
    expect(store.transact((tx) => tx.get('cards', 'synced'))).toBeUndefined();
    expect(index.cardsByColumn.get('C')).toBeUndefined();
  });

  it('cardsByColumn leaves archived cards out and sorts by order then id', () => {
    const store = makeStore();
    store.transact((tx) => {
      tx.put('cards', 'b', card('b', 1));
      tx.put('cards', 'a', card('a', 1));
      tx.put('cards', 'z', card('z', 0));
      tx.put('cards', 'x', card('x', 0, { archived: true }));
    });
    expect(store.getState().index.cardsByColumn.get('C')?.map((c) => c.id)).toEqual(['z', 'a', 'b']);
    store.transact((tx) => tx.put('cards', 'a', card('a', 1, { archived: true })));
    expect(store.getState().index.cardsByColumn.get('C')?.map((c) => c.id)).toEqual(['z', 'b']);
  });
});

describe('LocalStore sync calls', () => {
  it('raw returns a tombstone that get hides', () => {
    const store = makeStore();
    store.transact((tx) => tx.put('cards', 'a', card('a', 1)));
    store.transact((tx) => tx.setSync('cards', 'a', { backend: 't' }), { source: 'sync' });
    store.transact((tx) => tx.remove('cards', 'a'));
    store.transact((tx) => {
      expect(tx.get('cards', 'a')).toBeUndefined();
      expect(tx.raw('cards', 'a')?.sync?.deleted).toEqual({ reason: 'user' });
    });
  });

  it('putRow writes data, sync and origin as given, and replaces a tombstone', () => {
    const store = makeStore();
    store.transact((tx) => tx.put('cards', 'a', card('a', 1)));
    store.transact((tx) => tx.setSync('cards', 'a', { backend: 't' }), { source: 'sync' });
    store.transact((tx) => tx.remove('cards', 'a'));
    const sync = { backend: 't', seed: { uid: 'u', ics: 'x' }, attempts: 2 };
    store.transact((tx) => tx.putRow('cards', 'a', { data: card('a', 5), sync, origin: { ics: 'o' } }), { source: 'sync' });
    expect(store.getState().tables.cards.get('a')).toEqual({ data: card('a', 5), sync, origin: { ics: 'o' } });
    store.transact((tx) => tx.putRow('cards', 'a', { data: card('a', 6) }));
    expect(store.getState().tables.cards.get('a')).toEqual({ data: card('a', 6) });
  });

  it('purge deletes a tombstone and its record', async () => {
    const records = new MemorySyncStore();
    const store = new LocalStore(records);
    store.transact((tx) => tx.put('cards', 'a', card('a', 1)));
    store.transact((tx) => tx.setSync('cards', 'a', { backend: 't' }), { source: 'sync' });
    store.transact((tx) => tx.remove('cards', 'a'));
    await store.persisted();
    expect(await records.get('cards/a')).toBeDefined();
    store.transact((tx) => tx.purge('cards', 'a'), { source: 'sync' });
    await store.persisted();
    expect(store.getState().tables.cards.has('a')).toBe(false);
    expect(await records.get('cards/a')).toBeUndefined();
  });

  it('a sync-source transaction does not call subscribeEdits listeners; a user one does', () => {
    const store = makeStore();
    const all = jest.fn();
    const edits = jest.fn();
    store.subscribe(all);
    store.subscribeEdits(edits);
    store.transact((tx) => tx.put('lists', 'L', list), { source: 'sync' });
    expect(all).toHaveBeenCalledTimes(1);
    expect(edits).not.toHaveBeenCalled();
    store.transact((tx) => tx.put('lists', 'M', { ...list, id: 'M' }));
    expect(all).toHaveBeenCalledTimes(2);
    expect(edits).toHaveBeenCalledTimes(1);
  });

  it('subscribeEdits listeners get the tables a user commit changed', () => {
    const store = makeStore();
    const edits = jest.fn();
    store.subscribeEdits(edits);
    store.transact((tx) => tx.put('drafts', 'comment:c', { key: 'comment:c', text: 'hi', rev: 1 }));
    expect(edits).toHaveBeenLastCalledWith(new Set(['drafts']));
    store.transact((tx) => {
      tx.put('lists', 'L', list);
      tx.put('drafts', 'comment:c', { key: 'comment:c', text: 'hi!', rev: 2 });
    });
    expect(edits).toHaveBeenLastCalledWith(new Set(['lists', 'drafts']));
  });

  it('stored resolves true after a batch is written, false while the store fails', async () => {
    const inner = new MemorySyncStore();
    let fail = false;
    const records = {
      get: inner.get.bind(inner), scan: inner.scan.bind(inner), clear: inner.clear.bind(inner),
      batch: (puts: { key: string; value: unknown }[], deletes?: string[]) =>
        fail ? Promise.reject(new Error('disk')) : inner.batch(puts, deletes),
    } as SyncStore;
    const store = new LocalStore(records, { timers: { set: () => () => {} } });
    expect(await store.stored()).toBe(true);
    store.transact((tx) => tx.put('lists', 'L', list));
    expect(await store.stored()).toBe(true);
    expect(await inner.get('lists/L')).toBeDefined();
    fail = true;
    store.transact((tx) => tx.put('lists', 'M', { ...list, id: 'M' }));
    expect(await store.stored()).toBe(false);
    expect(await store.stored()).toBe(false);
  });
});
