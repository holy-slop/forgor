import type { Card, Task } from '../../../model';
import { MemorySyncStore, type ScanOptions, type SyncStore } from '../../sync/store';
import { LocalStore } from '../localStore';
import { flakyStore } from './fixtures';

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
    const sync = { backend: 't', acceptedParent: 'u', attempts: 2 };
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

  it('hold defers the screens\' listeners until the last release, which tells them once; edit listeners still run', () => {
    const store = makeStore();
    const all = jest.fn();
    const edits = jest.fn();
    store.subscribe(all);
    store.subscribeEdits(edits);
    const release = store.hold();
    const inner = store.hold();
    store.transact((tx) => tx.put('lists', 'L', list));
    store.transact((tx) => tx.put('lists', 'M', { ...list, id: 'M' }), { source: 'sync' });
    // The state moves on (the engine reads it); only the telling waits.
    expect(store.getState().tables.lists.size).toBe(2);
    expect(all).not.toHaveBeenCalled();
    expect(edits).toHaveBeenCalledTimes(1);
    inner();
    expect(all).not.toHaveBeenCalled();
    release();
    expect(all).toHaveBeenCalledTimes(1);
    release(); // a second call of the same release changes nothing
    store.transact((tx) => tx.put('lists', 'N', { ...list, id: 'N' }));
    expect(all).toHaveBeenCalledTimes(2);
    // A hold with nothing changed tells no one.
    store.hold()();
    expect(all).toHaveBeenCalledTimes(2);
  });

  it('touch tells the screens\' listeners as a commit would: now, or once the hold ends', () => {
    const store = makeStore();
    const all = jest.fn();
    const edits = jest.fn();
    store.subscribe(all);
    store.subscribeEdits(edits);
    store.touch();
    expect(all).toHaveBeenCalledTimes(1);
    const release = store.hold();
    store.touch();
    expect(all).toHaveBeenCalledTimes(1);
    release();
    expect(all).toHaveBeenCalledTimes(2);
    expect(edits).not.toHaveBeenCalled();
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

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('LocalStore storage issues', () => {
  it('has none while everything reads and saves', async () => {
    const store = makeStore();
    await store.hydrate();
    store.transact((tx) => tx.put('lists', 'L', list));
    await store.persisted();
    expect(store.storageIssues()).toEqual([]);
  });

  it('counts the corrupt, other-version and orphaned records kept at launch as unreadable, in plain words', async () => {
    const inner = new MemorySyncStore();
    await inner.batch([
      { key: 'lists/L', value: { data: list } },
      { key: 'tasks/ok', value: { data: { id: 'ok', listId: 'L', task: task('u1') } } },
      // Orphaned: its list is gone.
      { key: 'tasks/orphan', value: { data: { id: 'orphan', listId: 'gone', task: task('Secret title') } } },
      // The wrong shape.
      { key: 'cards/bad', value: { data: { id: 'bad' } } },
    ]);
    // Another version.
    (inner as unknown as { rows: Map<string, string> }).rows.set('cards/v', JSON.stringify({ v: 2, value: { data: card('v', 1) } }));
    // Unreadable bytes.
    const records: SyncStore = {
      get: (k) => inner.get(k),
      scan: <T,>(prefix: string, options?: ScanOptions) => {
        if (prefix === 'cards/') options?.onCorrupt?.('cards/x');
        return inner.scan<T>(prefix, options);
      },
      batch: (puts, deletes) => inner.batch(puts, deletes),
      clear: () => inner.clear(),
    };
    const store = new LocalStore(records);
    await store.hydrate();
    expect(store.storageIssues()).toEqual([
      { kind: 'unreadable', count: 4, message: "4 saved items couldn't be read on this iPhone." },
    ]);
    expect(JSON.stringify(store.storageIssues())).not.toContain('Secret');
  });

  it('discardUnreadable deletes the kept records, clears the issue and tells its subscribers', async () => {
    const inner = new MemorySyncStore();
    await inner.batch([
      { key: 'lists/L', value: { data: list } },
      { key: 'tasks/orphan', value: { data: { id: 'orphan', listId: 'gone', task: task('u') } } },
      { key: 'cards/bad', value: { data: { id: 'bad' } } },
    ]);
    (inner as unknown as { rows: Map<string, string> }).rows.set('cards/v', JSON.stringify({ v: 2, value: { data: card('v', 1) } }));
    const store = new LocalStore(inner);
    await store.hydrate();
    expect(store.storageIssues()).toEqual([expect.objectContaining({ kind: 'unreadable', count: 3 })]);
    const told = jest.fn();
    store.subscribeStorage(told);
    await store.discardUnreadable();
    expect(store.storageIssues()).toEqual([]);
    expect(told).toHaveBeenCalled();
    const rows = (inner as unknown as { rows: Map<string, string> }).rows;
    for (const key of ['tasks/orphan', 'cards/bad', 'cards/v']) expect(rows.has(key)).toBe(false);
    expect(await inner.get('lists/L')).toBeDefined();
    // A relaunch finds nothing unreadable.
    const again = new LocalStore(inner);
    await again.hydrate();
    expect(again.storageIssues()).toEqual([]);
  });

  it('after discarding, a row made here under a discarded key is saved', async () => {
    const inner = new MemorySyncStore();
    await inner.batch([{ key: 'lists/L', value: { data: list } }, { key: 'tasks/t', value: { data: { id: 't', listId: 'gone', task: task('u') } } }]);
    const store = new LocalStore(inner);
    await store.hydrate();
    store.transact((tx) => tx.put('tasks', 't', { id: 't', listId: 'L', task: task('mine') }));
    await store.persisted();
    // Never overwritten while it was unreadable.
    expect(await inner.get('tasks/t')).toMatchObject({ data: { listId: 'gone' } });
    await store.discardUnreadable();
    await store.persisted();
    expect(await inner.get('tasks/t')).toMatchObject({ data: { listId: 'L' } });
  });

  it('the snapshot is the same array until the issues change', async () => {
    const { store, queue } = flakyStore(new MemorySyncStore(), () => false);
    const first = store.storageIssues();
    store.transact((tx) => tx.put('lists', 'L', list));
    await store.persisted();
    expect(store.storageIssues()).toBe(first);
    expect(queue).toEqual([]);
  });

  it('a save failure shows as saving, with how many records wait, until a retry saves them', async () => {
    let failing = true;
    const inner = new MemorySyncStore();
    const { store, queue } = flakyStore(inner, () => failing);
    const told = jest.fn();
    store.subscribeStorage(told);
    store.transact((tx) => { tx.put('lists', 'L', list); tx.put('lists', 'M', { ...list, id: 'M' }); });
    await tick();
    expect(store.storageIssues()).toEqual([
      { kind: 'saving', count: 2, message: "Couldn't save 2 changes on this iPhone. Retrying…" },
    ]);
    expect(told).toHaveBeenCalledTimes(1);
    // Still failing: the retry keeps the issue.
    queue.shift()!();
    await tick();
    expect(store.storageIssues()).toEqual([expect.objectContaining({ kind: 'saving', count: 2 })]);
    failing = false;
    queue.shift()!();
    await store.persisted();
    expect(store.storageIssues()).toEqual([]);
    expect(told).toHaveBeenCalledTimes(2);
    expect(await inner.get('lists/M')).toBeDefined();
  });

  it('the saving count leaves out unreadable records marked again', async () => {
    const inner = new MemorySyncStore();
    await inner.batch([{ key: 'lists/L', value: { data: list } }, { key: 'tasks/t', value: { data: { id: 't', listId: 'gone', task: task('u') } } }]);
    let failing = false;
    const { store } = flakyStore(inner, () => failing);
    await store.hydrate();
    failing = true;
    // A row made here under the unreadable key is never written while it is kept; only the list's change waits.
    store.transact((tx) => {
      tx.put('tasks', 't', { id: 't', listId: 'L', task: task('mine') });
      tx.put('lists', 'L', { ...list, name: 'Renamed' });
    });
    await tick();
    expect(store.storageIssues()).toEqual([
      expect.objectContaining({ kind: 'saving', count: 1 }),
      expect.objectContaining({ kind: 'unreadable', count: 1 }),
    ]);
  });

  it('a failing discard keeps the unreadable issue and rejects', async () => {
    const inner = new MemorySyncStore();
    await inner.batch([{ key: 'cards/bad', value: { data: { id: 'bad' } } }]);
    let failing = false;
    const { store } = flakyStore(inner, () => failing);
    await store.hydrate();
    failing = true;
    await expect(store.discardUnreadable()).rejects.toThrow('disk');
    expect(store.storageIssues()).toEqual([expect.objectContaining({ kind: 'unreadable', count: 1 })]);
  });
});
