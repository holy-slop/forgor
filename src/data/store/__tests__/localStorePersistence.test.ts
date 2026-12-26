import type { Card, Task } from '../../../model';
import { MemorySyncStore, type ScanOptions, type SyncStore } from '../../sync/store';
import type { Timers } from '../../sync/writeBehind';
import { LocalStore } from '../localStore';

const list = { id: 'L', name: 'L', color: '#fff', order: 0, readOnly: false };
const board = { id: 'B', title: 'B', color: '#fff', archived: false, canManage: true, canEdit: true };
const task = (uid: string): Task => ({ uid, summary: uid }) as unknown as Task;
const card = (id: string, order = 1): Card => ({
  id, boardId: 'B', columnId: 'C', title: id, description: '', order, due: null, done: null,
  archived: false, labelIds: [], createdAt: '2026-01-01T00:00:00Z',
});
const make = (records: SyncStore, extra = {}) => {
  let n = 0;
  return new LocalStore(records, { newId: () => `id${++n}`, ...extra });
};
const CORRUPT = "Some saved items couldn't be read.";

describe('LocalStore persistence', () => {
  it('restores every change once persisted() resolves', async () => {
    const records = new MemorySyncStore();
    const a = make(records);
    a.transact((tx) => {
      tx.put('lists', 'L', list);
      tx.put('tasks', 'r1', { id: 'r1', listId: 'L', task: task('u1') });
      tx.put('boards', 'B', board);
      tx.put('cards', 'a', card('a'));
      tx.put('drafts', 'd', { key: 'comment:a', text: 'hi', rev: 1 });
    });
    await a.persisted();
    const b = make(records);
    await b.hydrate();
    expect(b.getState().tables).toEqual(a.getState().tables);
    expect(b.getState().index).toEqual(a.getState().index);
  });

  it('keeps a row\'s formerRemote through edits and sync changes, and stores it', async () => {
    const records = new MemorySyncStore();
    const a = make(records);
    const formerRemote = { backend: 'nextcloud', account: 'https://cloud.example|alice', remote: { href: '/l/' }, base: { name: 'L' } };
    a.transact((tx) => {
      tx.putRow('lists', 'L', { data: list, formerRemote });
      tx.putRow('tasks', 'r1', { data: { id: 'r1', listId: 'L', task: task('u1') }, origin: { ics: 'x' }, formerRemote });
    });
    a.transact((tx) => {
      tx.put('lists', 'L', { ...list, name: 'Renamed' });
      tx.setSync('tasks', 'r1', undefined);
    });
    expect(a.getState().tables.lists.get('L')).toEqual({ data: { ...list, name: 'Renamed' }, formerRemote });
    expect(a.getState().tables.tasks.get('r1')).toEqual({ data: { id: 'r1', listId: 'L', task: task('u1') }, origin: { ics: 'x' }, formerRemote });
    await a.persisted();
    const b = make(records);
    await b.hydrate();
    expect(b.getState().tables.lists.get('L')!.formerRemote).toEqual(formerRemote);
    expect(b.getState().tables.tasks.get('r1')!.formerRemote).toEqual(formerRemote);
    // putRow writes exactly what it is given: without it, it goes.
    a.transact((tx) => tx.putRow('lists', 'L', { data: list }));
    expect(a.getState().tables.lists.get('L')!.formerRemote).toBeUndefined();
  });

  it('writes one batch per transaction burst', async () => {
    const records = new MemorySyncStore();
    const spy = jest.spyOn(records, 'batch');
    const store = make(records);
    store.transact((tx) => tx.put('lists', 'L', list));
    store.transact((tx) => tx.put('cards', 'a', card('a')));
    store.transact((tx) => tx.put('cards', 'b', card('b', 2)));
    await store.persisted();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('deletes the record of a removed local row', async () => {
    const records = new MemorySyncStore();
    const store = make(records);
    store.transact((tx) => tx.put('cards', 'a', card('a')));
    await store.persisted();
    store.transact((tx) => tx.remove('cards', 'a'));
    await store.persisted();
    expect(await records.get('cards/a')).toBeUndefined();
  });

  it('keeps the record of a tombstoned synced row with sync.deleted', async () => {
    const records = new MemorySyncStore();
    const store = make(records);
    store.transact((tx) => { tx.put('boards', 'B', board); tx.put('cards', 'a', card('a')); });
    store.setSync('cards', 'a', { backend: 'deck' });
    store.transact((tx) => tx.remove('cards', 'a'));
    await store.persisted();
    expect(await records.get('cards/a')).toMatchObject({ sync: { backend: 'deck', deleted: { reason: 'user' } } });
    const b = make(records);
    await b.hydrate();
    expect(b.transact((tx) => tx.get('cards', 'a'))).toBeUndefined();
    expect(b.getState().tables.cards.has('a')).toBe(true);
  });

  it('skips and keeps a corrupt record', async () => {
    const inner = new MemorySyncStore();
    await inner.batch([{ key: 'boards/B', value: { data: board } }, { key: 'cards/ok', value: { data: card('ok') } }]);
    const batch = jest.fn((puts: { key: string; value: unknown }[], deletes?: string[]) => inner.batch(puts, deletes));
    const records: SyncStore = {
      get: (k) => inner.get(k),
      scan: <T,>(prefix: string, options?: ScanOptions) => {
        if (prefix === 'cards/') options?.onCorrupt?.('cards/x');
        return inner.scan<T>(prefix, options);
      },
      batch,
      clear: () => inner.clear(),
    };
    const store = make(records);
    await store.hydrate();
    expect(store.getState().storage).toBe(CORRUPT);
    expect(store.getState().tables.cards.has('x')).toBe(false);
    expect(store.getState().tables.cards.has('ok')).toBe(true);
    store.transact((tx) => {
      tx.remove('cards', 'x');
      tx.put('cards', 'x', card('x'));
      tx.remove('cards', 'x');
      tx.put('cards', 'y', card('y'));
    });
    await store.persisted();
    const all = batch.mock.calls.flatMap(([puts, deletes]) => [...puts.map((p) => p.key), ...(deletes ?? [])]);
    expect(all).toEqual(['cards/y']);
  });

  it('hydrates with one notification', async () => {
    const records = new MemorySyncStore();
    const a = make(records);
    a.transact((tx) => { tx.put('cards', 'a', card('a')); tx.put('cards', 'b', card('b', 2)); });
    await a.persisted();
    const b = make(records);
    const listener = jest.fn();
    b.subscribe(listener);
    await b.hydrate();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('reports a failed save and clears it after a retry succeeds', async () => {
    const inner = new MemorySyncStore();
    let fail = true;
    const records: SyncStore = {
      get: (k) => inner.get(k),
      scan: (p, o) => inner.scan(p, o),
      batch: (puts, deletes) => (fail ? ((fail = false), Promise.reject(new Error('disk'))) : inner.batch(puts, deletes)),
      clear: () => inner.clear(),
    };
    const queue: (() => void)[] = [];
    const timers: Timers = { set: (fn) => (queue.push(fn), () => undefined) };
    const store = make(records, { timers });
    store.transact((tx) => tx.put('cards', 'a', card('a')));
    await new Promise((r) => setTimeout(r, 0));
    expect(store.getState().storage).toBe("Couldn't save changes on this iPhone. Retrying…");
    queue.shift()!();
    await store.persisted();
    expect(store.getState().storage).toBeUndefined();
    expect(await inner.get('cards/a')).toBeDefined();
  });
});

describe('LocalStore hardening', () => {
  it('treats a record without a data object as corrupt', async () => {
    const inner = new MemorySyncStore();
    await inner.batch([
      { key: 'cards/z', value: null },
      { key: 'cards/n', value: 42 },
      { key: 'cards/e', value: {} },
      { key: 'cards/ok', value: { data: card('ok') } },
      { key: 'boards/B', value: { data: board } },
    ]);
    const batch = jest.spyOn(inner, 'batch');
    const store = make(inner);
    await store.hydrate();
    const cards = store.getState().tables.cards;
    expect([...cards.keys()]).toEqual(['ok']);
    expect(store.getState().storage).toBe(CORRUPT);
    batch.mockClear();
    store.transact((tx) => tx.put('cards', 'z', card('z')));
    store.transact((tx) => tx.remove('cards', 'z'));
    await store.persisted();
    const all = batch.mock.calls.flatMap(([puts, deletes]) => [...puts.map((p) => p.key), ...(deletes ?? [])]);
    expect(all).not.toContain('cards/z');
    expect(await inner.get('cards/z')).toBeNull();
  });

  it('skips, reports and keeps a record of another version', async () => {
    const inner = new MemorySyncStore();
    const text = JSON.stringify({ v: 2, value: { data: card('v') } });
    const rows = (inner as unknown as { rows: Map<string, string> }).rows;
    rows.set('cards/v', text);
    const store = make(inner);
    await store.hydrate();
    expect(store.getState().tables.cards.size).toBe(0);
    expect(store.getState().storage).toBe(CORRUPT);
    store.transact((tx) => tx.put('cards', 'v', card('v', 3)));
    store.transact((tx) => tx.remove('cards', 'v'));
    await store.persisted();
    expect(rows.get('cards/v')).toBe(text);
  });

  it('launches past a task record of the wrong shape, reports it and never overwrites it', async () => {
    const inner = new MemorySyncStore();
    await inner.batch([
      { key: 'lists/L', value: { data: list } },
      { key: 'tasks/bad', value: { data: { id: 'bad', listId: 'L' } } },
      { key: 'tasks/ok', value: { data: { id: 'ok', listId: 'L', task: task('u1') } } },
    ]);
    const before = await inner.get('tasks/bad');
    const store = make(inner);
    await expect(store.hydrate()).resolves.toBeUndefined();
    expect(store.getState().storage).toBe(CORRUPT);
    expect(store.getState().tables.tasks.has('bad')).toBe(false);
    expect(Object.keys(store.getState().index.tasksByList.get('L')!)).toEqual(['u1']);
    store.transact((tx) => tx.put('tasks', 'bad', { id: 'bad', listId: 'L', task: task('u2') }));
    store.transact((tx) => tx.remove('tasks', 'bad'));
    store.transact((tx) => tx.put('tasks', 'new', { id: 'new', listId: 'L', task: task('u3') }));
    await store.persisted();
    expect(await inner.get('tasks/bad')).toEqual(before);
    expect(await inner.get('tasks/new')).toBeDefined();
  });

  it('treats a record of the wrong shape for its table as corrupt, table by table', async () => {
    const inner = new MemorySyncStore();
    const good = [
      { key: 'lists/L', value: { data: list } },
      { key: 'tasks/t', value: { data: { id: 't', listId: 'L', task: task('u') } } },
      { key: 'boards/B', value: { data: board } },
      { key: 'columns/C', value: { data: { id: 'C', boardId: 'B', title: 'C', order: 0 } } },
      { key: 'cards/k', value: { data: card('k') } },
      { key: 'labels/l', value: { data: { id: 'l', boardId: 'B', title: 'l', color: '#fff' } } },
      { key: 'comments/m', value: { data: { id: 'm', cardId: 'k', message: 'hi', author: 'You', createdAt: '2026', mine: true } } },
      { key: 'drafts/d', value: { data: { key: 'comment:k', text: 'x', rev: 1 } } },
    ];
    const bad = [
      { key: 'lists/x', value: { data: { name: 'no id' } } },
      { key: 'tasks/x1', value: { data: { id: 'x1', task: task('v') } } },
      { key: 'tasks/x2', value: { data: { id: 'x2', listId: 'L', task: { summary: 'no uid' } } } },
      { key: 'boards/x', value: { data: { id: 'x' } } },
      { key: 'columns/x', value: { data: { id: 'x', title: 'no board' } } },
      { key: 'cards/x1', value: { data: { ...card('x1'), labelIds: undefined } } },
      { key: 'cards/x2', value: { data: { ...card('x2'), columnId: 3 } } },
      { key: 'labels/x', value: { data: { id: 'x', title: 'no board', color: '#fff' } } },
      { key: 'comments/x', value: { data: { id: 'x', message: 'no card' } } },
      { key: 'drafts/x', value: { data: { text: 'no key' } } },
    ];
    await inner.batch([...good, ...bad]);
    const store = make(inner);
    await store.hydrate();
    const { tables, storage } = store.getState();
    expect(storage).toBe(CORRUPT);
    const loaded = Object.entries(tables).flatMap(([table, rows]) => [...rows.keys()].map((id) => `${table}/${id}`));
    expect(loaded.sort()).toEqual(good.map((r) => r.key).sort());
  });

  it('leaves out tasks whose list is missing and columns, cards and labels whose board is missing', async () => {
    const inner = new MemorySyncStore();
    await inner.batch([
      { key: 'tasks/t', value: { data: { id: 't', listId: 'gone', task: task('u') } } },
      { key: 'columns/C', value: { data: { id: 'C', boardId: 'B', title: 'C', order: 0 } } },
      { key: 'cards/k', value: { data: { ...card('k'), due: '2026-01-01' } } },
      { key: 'labels/l', value: { data: { id: 'l', boardId: 'B', title: 'l', color: '#fff' } } },
    ]);
    const store = make(inner);
    await store.hydrate();
    const { tables, index, storage } = store.getState();
    expect(storage).toBe(CORRUPT);
    expect(index.tasksByList.size).toBe(0);
    expect(index.columnsByBoard.size).toBe(0);
    expect(index.cardsByColumn.size).toBe(0);
    expect(index.labelsByBoard.size).toBe(0);
    expect([tables.tasks.size, tables.columns.size, tables.cards.size, tables.labels.size]).toEqual([0, 0, 0, 0]);
    expect(await inner.get('tasks/t')).toBeDefined();
  });

  it('leaves out comments whose card is missing, unless they wait on their board for #50', async () => {
    const inner = new MemorySyncStore();
    const comment = (id: string, cardId: string) => ({ id, cardId, message: id, author: '', createdAt: '2026-01-01T00:00:00Z', mine: true });
    await inner.batch([
      { key: 'boards/B', value: { data: board } },
      { key: 'columns/C', value: { data: { id: 'C', boardId: 'B', title: 'C', order: 0 } } },
      { key: 'cards/k', value: { data: card('k') } },
      { key: 'comments/kept', value: { data: comment('kept', 'k') } },
      { key: 'comments/orphan', value: { data: comment('orphan', 'gone') } },
      // Its card left before it was created: it waits on the board (#50).
      { key: 'comments/waiting', value: { data: comment('waiting', 'gone'), sync: { backend: 'demo', board: 'B' } } },
      { key: 'comments/lost', value: { data: comment('lost', 'gone'), sync: { backend: 'demo', board: 'other' } } },
    ]);
    const store = make(inner);
    await store.hydrate();
    const { tables, storage } = store.getState();
    expect(storage).toBe(CORRUPT);
    expect([...tables.comments.keys()].sort()).toEqual(['kept', 'waiting']);
    expect(await inner.get('comments/orphan')).toBeDefined();
  });

  it('a throwing subscriber does not break the write retry', async () => {
    const inner = new MemorySyncStore();
    let fail = true;
    const records: SyncStore = {
      get: (k) => inner.get(k),
      scan: (p, o) => inner.scan(p, o),
      batch: (puts, deletes) => (fail ? ((fail = false), Promise.reject(new Error('disk'))) : inner.batch(puts, deletes)),
      clear: () => inner.clear(),
    };
    const queue: (() => void)[] = [];
    const timers: Timers = { set: (fn) => (queue.push(fn), () => undefined) };
    const store = make(records, { timers });
    store.transact((tx) => tx.put('cards', 'a', card('a')));
    store.subscribe(() => { throw new Error('boom'); });
    const second = jest.fn();
    store.subscribe(second);
    await new Promise((r) => setTimeout(r, 0));
    expect(store.getState().storage).toBe("Couldn't save changes on this iPhone. Retrying…");
    expect(second).toHaveBeenCalled();
    queue.shift()!();
    await store.persisted();
    expect(await inner.get('cards/a')).toBeDefined();
    expect(store.getState().storage).toBeUndefined();
  });
});

describe('LocalStore review follow-ups', () => {
  it('put on a tombstoned row restores it keeping sync and origin', () => {
    const store = make(new MemorySyncStore());
    store.transact((tx) => tx.put('cards', 'a', card('a')));
    store.setSync('cards', 'a', { backend: 'deck', remote: 1 });
    store.transact((tx) => tx.remove('cards', 'a'));
    expect(store.getState().index.cardsByColumn.get('C')).toBeUndefined();
    store.transact((tx) => tx.put('cards', 'a', card('a', 5)));
    const row = store.getState().tables.cards.get('a')!;
    expect(row.sync).toEqual({ backend: 'deck', remote: 1 });
    expect(store.transact((tx) => tx.get('cards', 'a'))).toBeDefined();
    expect(store.getState().index.cardsByColumn.get('C')).toHaveLength(1);
  });

  it('a Tx is unusable after the transaction ends', () => {
    const store = make(new MemorySyncStore());
    let saved!: Parameters<Parameters<typeof store.transact>[0]>[0];
    store.transact((tx) => { saved = tx; tx.put('cards', 'a', card('a')); });
    expect(() => saved.get('cards', 'a')).toThrow('Transaction is closed');
    expect(() => saved.put('cards', 'b', card('b'))).toThrow('Transaction is closed');
    expect(() => saved.state()).toThrow('Transaction is closed');
    let thrown!: typeof saved;
    expect(() => store.transact((tx) => { thrown = tx; throw new Error('x'); })).toThrow('x');
    expect(() => thrown.newId()).toThrow('Transaction is closed');
  });

  it('rejects an async callback and leaves the state unchanged', () => {
    const store = make(new MemorySyncStore());
    const before = store.getState();
    expect(() => store.transact(async (tx) => tx.put('cards', 'a', card('a')))).toThrow(
      new TypeError('transact callback must be synchronous'),
    );
    expect(store.getState()).toBe(before);
  });

  it('a throwing subscriber does not stop the others', () => {
    const store = make(new MemorySyncStore());
    const second = jest.fn();
    store.subscribe(() => { throw new Error('boom'); });
    store.subscribe(second);
    expect(() => store.transact((tx) => tx.put('cards', 'a', card('a')))).toThrow('boom');
    expect(second).toHaveBeenCalledTimes(1);
    expect(store.getState().tables.cards.has('a')).toBe(true);
  });
});
