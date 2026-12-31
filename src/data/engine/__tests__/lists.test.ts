import type { TaskList } from '../../../model';
import { createDemoAdapter } from '../../backends/demo';
import { slugOf, type TaskListInfo } from '../../caldav/collections';
import { HttpError } from '../../errors';
import { addComment, createBoard, createCard, createColumn } from '../../store/boards';
import { createList, deleteList, deleteTasks, moveTasks, updateList, updateTask } from '../../store/lists';
import type { Row, Tx } from '../../store/types';
import { conflictId, ownerKey, type Conflict } from '../../sync/conflicts';
import { todoIcs } from '../../__tests__/helpers/caldav';
import { listDirty, taskDirty, type ListSync, type TaskSync } from '../types';
import { BACKEND, boardsOnlyAdapter, engineFor, harness, PERSONAL, pullTasks, WORK, type Harness } from './harness';

const COLLECTIONS = { kind: 'collections' } as const;
const DEVICE = { id: 'device', label: 'Keep on This iPhone' };
const RECREATE = { id: 'recreate', label: 'Recreate List' };
const DISCARD = { id: 'discard', label: 'Discard' };
const DISCARD_MINE = { id: 'discard', label: 'Discard My Change' };
const RETRY = { id: 'retry', label: 'Try Again' };
const KEEP = { id: 'keep', label: 'Keep List' };
const DELETE = { id: 'delete', label: 'Delete Anyway' };

const row = (h: Harness, id: string): Row<TaskList> | undefined => h.store.getState().tables.lists.get(id);
const listSync = (h: Harness, id: string) => row(h, id)?.sync as ListSync | undefined;
const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const conflictOf = (h: Harness, id: string, kind: Conflict['kind']) => conflicts(h).find((c) => c.id === conflictId(COLLECTIONS, id, kind));
const tasksOf = (h: Harness, listId: string) => [...h.store.getState().tables.tasks.values()].filter((r) => r.data.listId === listId);
const option = (option: string) => ({ kind: 'option' as const, option });

/** The calls a pass sent, and what it reported. */
async function passCalls(h: Harness, options?: { full?: boolean }): Promise<{ calls: string[]; failures: string[] }> {
  const from = h.todos.calls.length;
  const failures = await h.pass(options);
  return { calls: h.todos.calls.slice(from), failures };
}

/** The server's listing as `change` gives it (e.g. a list another client made read-only). */
function tweakListing(h: Harness, change: (info: TaskListInfo) => TaskListInfo): () => void {
  const original = h.lists.listTaskLists.bind(h.lists);
  h.lists.listTaskLists = async () => (await original()).map(change);
  return () => {
    h.lists.listTaskLists = original;
  };
}

/** A list made here while the backend is connected (Task 8's workspace sets `sync.backend`). */
function newList(h: Harness, name: string, extra: { color?: string; icon?: string } = {}): string {
  let id = '';
  h.edit((tx) => {
    id = createList(tx, { name, color: extra.color ?? '#FF9500', ...(extra.icon ? { icon: extra.icon } : {}) });
    tx.setSync('lists', id, { backend: BACKEND });
  });
  return id;
}

/** A new task here (no sync yet: a create). */
function newTask(h: Harness, listId: string, uid: string, title: string): string {
  let id = '';
  h.edit((tx: Tx) => {
    id = tx.newId();
    tx.put('tasks', id, { id, listId, task: { uid, title, tags: [], completed: false, sortOrder: 99 } });
  });
  return id;
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 0));
  if (!condition()) throw new Error('Timed out');
}

/** Synced Work with its server tasks as rows. */
async function pulled(tasks: string[] = ['Report', 'Slides']) {
  const h = await harness({ tasks: { Work: tasks } });
  expect(await h.pass()).toEqual([]);
  pullTasks(h, 'Work');
  return { h, id: h.listId('Work') };
}

describe('listing', () => {
  it('pulls new lists as rows with sync, base and token; a second pass with unchanged tokens reads nothing', async () => {
    const h = await harness({ tasks: { Work: ['Report'] } });
    expect(await h.pass()).toEqual([]);
    const id = h.listId('Work');
    expect(row(h, id)).toEqual({
      data: { id, name: 'Work', color: '#007AFF', order: 1, readOnly: false },
      sync: {
        backend: BACKEND,
        remote: { href: WORK.url, token: h.todos.ctag(WORK.url), contentToken: h.todos.ctag(WORK.url) },
        base: { name: 'Work', color: '#007AFF', order: 1, readOnly: false },
      },
    });
    expect(row(h, h.listId('Personal'))?.data).toEqual(expect.objectContaining({ name: 'Personal', order: 2 }));

    const batch = jest.spyOn(h.records, 'batch');
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND'], failures: [] });
    expect(batch).not.toHaveBeenCalled();
  });

  it('a server list without an order gets the next local order as base too, so nothing is written', async () => {
    const h = await harness();
    h.edit((tx) => void createList(tx, { name: 'On the device', color: '' }));
    tweakListing(h, (info) => (info.url === WORK.url ? { ...info, order: undefined } : info));
    expect(await h.pass()).toEqual([]);
    const work = row(h, h.listId('Work'))!;
    const orders = [...h.store.getState().tables.lists.values()].filter((r) => r !== work).map((r) => r.data.order);
    expect(work.data.order).toBe(Math.max(...orders) + 1);
    expect((work.sync as ListSync).base?.order).toBe(work.data.order);
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);
  });

  it('listing changes on a clean list are taken (name, colour, icon, read-only)', async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    await h.lists.updateList(WORK.url, { displayName: 'Office', color: '#FF2D55', icon: 'star' });
    tweakListing(h, (info) => (info.url === WORK.url ? { ...info, readOnly: true } : info));
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND'], failures: [] });
    const fields = { name: 'Office', color: '#FF2D55', icon: 'star', order: 1, readOnly: true };
    expect(row(h, id)?.data).toEqual({ id, ...fields });
    expect(listSync(h, id)?.base).toEqual(fields);
    expect(conflicts(h)).toEqual([]);
  });

  it('offline: the pass reports offline and changes nothing', async () => {
    const h = await harness();
    h.goOffline();
    expect(await h.pass()).toEqual(['offline']);
    expect(h.store.getState().tables.lists.size).toBe(0);
    h.goOnline();
    expect(await h.pass()).toEqual([]);
    expect(h.store.getState().tables.lists.size).toBe(2);
  });
});

describe('fields', () => {
  it("#26: renamed on both sides records a fields conflict owned by 'collections', and the name is not sent until resolved", async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    h.edit((tx) => updateList(tx, id, { name: 'Office' }));
    await h.lists.updateList(WORK.url, { displayName: 'Job' });

    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND'], failures: [] });
    const cid = conflictId(COLLECTIONS, id, 'fields');
    expect(conflicts(h)).toEqual([expect.objectContaining({
      id: cid,
      owner: COLLECTIONS,
      kind: 'fields',
      object: { type: 'list', key: id, title: 'Office', where: 'Lists' },
      fields: [{ field: 'name', label: 'Name', type: 'scalar', base: 'Work', mine: 'Office', cloud: 'Job' }],
    })]);
    expect(row(h, id)?.data.name).toBe('Office');
    expect(listSync(h, id)?.held).toBe(cid);
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);

    // Cloud: the local name goes.
    await h.center.resolve(cid, { kind: 'fields', choices: { name: 'cloud' } });
    expect(row(h, id)?.data.name).toBe('Job');
    expect(listSync(h, id)?.held).toBeUndefined();
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);

    // Mine: it is sent.
    h.edit((tx) => updateList(tx, id, { name: 'Office' }));
    await h.lists.updateList(WORK.url, { displayName: 'Job 2' });
    await h.pass();
    await h.center.resolve(cid, { kind: 'fields', choices: { name: 'mine' } });
    expect((await passCalls(h)).calls).toEqual(['PROPFIND', 'PROPPATCH work displayName']);
    expect((await h.lists.listTaskLists()).find((l) => l.url === WORK.url)?.displayName).toBe('Office');
    expect(row(h, id)?.data.name).toBe('Office');
    expect(listSync(h, id)?.base?.name).toBe('Office');
    expect(conflicts(h)).toEqual([]);
  });

  it('#26: recoloured in the cloud, renamed here: merged, one PROPPATCH with the name only', async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    h.edit((tx) => updateList(tx, id, { name: 'Office' }));
    await h.lists.updateList(WORK.url, { color: '#FF2D55' });
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'PROPPATCH work displayName'], failures: [] });
    expect(row(h, id)?.data).toEqual(expect.objectContaining({ name: 'Office', color: '#FF2D55' }));
    expect(listSync(h, id)?.base).toEqual(expect.objectContaining({ name: 'Office', color: '#FF2D55' }));
    expect((await h.lists.listTaskLists()).find((l) => l.url === WORK.url)).toEqual(expect.objectContaining({ displayName: 'Office', color: '#FF2D55' }));
    expect(conflicts(h)).toEqual([]);
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);
  });

  it('#27: order changed on both sides: local wins, no conflict', async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    h.edit((tx) => updateList(tx, id, { order: 7 }));
    await h.lists.updateList(WORK.url, { order: 9 });
    expect((await passCalls(h)).calls).toEqual(['PROPFIND', 'PROPPATCH work order']);
    expect((await h.lists.listTaskLists()).find((l) => l.url === WORK.url)?.order).toBe(7);
    expect(row(h, id)?.data.order).toBe(7);
    expect(conflicts(h)).toEqual([]);
  });

  it('a refused edit keeps the typed value; Try Again sends it', async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    h.edit((tx) => updateList(tx, id, { name: 'Office' }));
    h.todos.failNext = (call) => (call.startsWith('PROPPATCH') ? new HttpError('Forbidden', 403) : false);
    expect(await h.pass()).toEqual([]);
    expect(row(h, id)?.data.name).toBe('Office');
    expect(listSync(h, id)?.base?.name).toBe('Work');
    expect(listSync(h, id)?.refused).toEqual({ message: 'The server refused the request (HTTP 403).', attempts: 1 });
    expect(conflictOf(h, id, 'readOnly')).toEqual(expect.objectContaining({
      owner: COLLECTIONS,
      object: { type: 'list', key: id, title: 'Office', where: 'Lists' },
      options: [DEVICE, RETRY, DISCARD_MINE],
      detail: expect.objectContaining({ reason: 'refused', texts: ['Office'] }),
    }));
    expect(h.engine.stalled()).toBe(false);
    // Refused: never sent again on its own.
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);
    expect(row(h, id)?.data.name).toBe('Office');

    await h.center.resolve(conflictId(COLLECTIONS, id, 'readOnly'), option('retry'));
    expect(listSync(h, id)?.refused).toBeUndefined();
    expect(listSync(h, id)?.attempts).toBeUndefined();
    expect((await passCalls(h)).calls).toEqual(['PROPFIND', 'PROPPATCH work displayName']);
    expect((await h.lists.listTaskLists()).find((l) => l.url === WORK.url)?.displayName).toBe('Office');
    expect(listDirty(row(h, id)!)).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('Discard My Change rolls a refused edit back', async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    h.edit((tx) => updateList(tx, id, { name: 'Office' }));
    h.todos.failNext = (call) => (call.startsWith('PROPPATCH') ? new HttpError('Forbidden', 403) : false);
    expect(await h.pass()).toEqual([]);
    expect(row(h, id)?.data.name).toBe('Office');

    await h.center.resolve(conflictId(COLLECTIONS, id, 'readOnly'), option('discard'));
    expect(row(h, id)?.data.name).toBe('Work');
    expect(listSync(h, id)?.refused).toBeUndefined();
    expect(listDirty(row(h, id)!)).toBe(false);
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);
    expect((await h.lists.listTaskLists()).find((l) => l.url === WORK.url)?.displayName).toBe('Work');
    expect(conflicts(h)).toEqual([]);
  });

  it('507 on PROPPATCH is transient', async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    h.edit((tx) => updateList(tx, id, { name: 'Office' }));
    h.todos.failNext = (call) => (call.startsWith('PROPPATCH') ? new HttpError('Insufficient Storage', 507) : false);
    expect(await h.pass()).toEqual([]);
    expect(row(h, id)?.data.name).toBe('Office');
    expect(listSync(h, id)?.attempts).toBe(1);
    expect(listSync(h, id)?.refused).toBeUndefined();
    expect(h.engine.stalled()).toBe(true);
    expect(conflicts(h)).toEqual([]);

    expect((await passCalls(h)).calls).toEqual(['PROPFIND', 'PROPPATCH work displayName']);
    expect(listSync(h, id)?.attempts).toBeUndefined();
    expect(h.engine.stalled()).toBe(false);
  });

  it('an icon the server refuses stays on the device and is not sent again', async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    h.edit((tx) => updateList(tx, id, { icon: 'star' }));
    h.todos.failNext = (call) => (call === 'PROPPATCH work icon' ? new HttpError('Forbidden', 403) : false);
    // The listing, the icon's PROPPATCH, and the adapter's read-back (nothing else was saved).
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'PROPPATCH work icon', 'PROPFIND'], failures: [] });
    expect(row(h, id)?.data.icon).toBe('star');
    expect(listSync(h, id)?.base?.icon).toBe('star');
    expect(listSync(h, id)?.refused).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);
  });

  it('a cleared colour the server keeps is taken as both base and local', async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    h.edit((tx) => updateList(tx, id, { color: '' }));
    await h.pass();
    expect(row(h, id)?.data.color).toBe('#007AFF');
    expect(listSync(h, id)?.base?.color).toBe('#007AFF');
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);
  });
});

describe('creates', () => {
  it("a list created here goes out once: claimList, attempted stored before MKCALENDAR, confirmed with the server's token", async () => {
    const h = await harness();
    await h.pass();
    const id = newList(h, 'Errands');
    // A slow device store: the MKCALENDAR may only start once the claim is on it.
    const batch = h.records.batch.bind(h.records);
    h.records.batch = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return batch(...args);
    };
    h.todos.gate.hold((call) => call.startsWith('MKCALENDAR'));
    const running = h.pass();
    await waitFor(() => h.todos.calls.some((c) => c.startsWith('MKCALENDAR')));
    const stored = await h.records.get<Row<TaskList>>(`lists/${id}`);
    const href = (stored?.sync as ListSync).remote?.href;
    expect(href).toMatch(/^memory:\/\/demo\/errands-[a-z0-9]+\/$/);
    expect((stored?.sync as ListSync).remote).toEqual({ href, attempted: true });
    h.todos.gate.release();
    expect(await running).toEqual([]);

    expect(h.todos.calls.filter((c) => c.startsWith('MKCALENDAR'))).toEqual([`MKCALENDAR ${slugOf(href!)}`]);
    expect(row(h, id)?.sync).toEqual({
      backend: BACKEND,
      remote: { href, token: h.todos.ctag(href!), contentToken: h.todos.ctag(href!) },
      base: { name: 'Errands', color: '#FF9500', order: 3, readOnly: false },
    });
    expect((await h.lists.listTaskLists()).filter((l) => l.displayName === 'Errands')).toHaveLength(1);
    const next = await passCalls(h);
    expect(next.calls.filter((c) => /^(MKCALENDAR|PROPPATCH)/.test(c))).toEqual([]);
  });

  it.each([false, true])('adopts a lost MKCALENDAR by its claimed address (restart: %s)', async (restart) => {
    const h = await harness();
    await h.pass();
    const id = newList(h, 'Errands');
    h.todos.failAfter = (call) => call.startsWith('MKCALENDAR');
    expect(await h.pass()).toEqual(['offline']);
    const href = listSync(h, id)?.remote?.href;
    expect(listSync(h, id)?.remote).toEqual({ href, attempted: true });
    if (restart) await h.restart();

    expect(await h.pass()).toEqual([]);
    expect(h.todos.calls.filter((c) => c.startsWith('MKCALENDAR'))).toHaveLength(1);
    expect(listSync(h, id)).toEqual({
      backend: BACKEND,
      remote: { href, token: h.todos.ctag(href!), contentToken: h.todos.ctag(href!) },
      base: { name: 'Errands', color: '#FF9500', order: 3, readOnly: false },
    });
    expect([...h.store.getState().tables.lists.values()].filter((r) => r.data.name === 'Errands')).toHaveLength(1);
    expect((await h.lists.listTaskLists()).filter((l) => l.displayName === 'Errands')).toHaveLength(1);
    expect(conflicts(h)).toEqual([]);
  });

  it('a taken address moves the list to the new address the adapter claimed; its tasks go there', async () => {
    const h = await harness();
    await h.pass();
    const id = newList(h, 'Errands');
    const taskId = newTask(h, id, 'errand-1', 'Post office');
    h.todos.gate.hold((call) => call.startsWith('MKCALENDAR'));
    const running = h.pass();
    await waitFor(() => h.todos.calls.some((c) => c.startsWith('MKCALENDAR')));
    const claimed = listSync(h, id)!.remote!.href;
    await h.lists.createList({ displayName: 'Someone else', color: '#FF0000' }, slugOf(claimed));
    h.todos.gate.release();
    expect(await running).toEqual([]);

    const href = listSync(h, id)?.remote?.href;
    expect(href).not.toBe(claimed);
    expect(listSync(h, id)?.remote?.token).toBeDefined();
    const server = await h.lists.listTaskLists();
    expect(server.find((l) => l.url === href)?.displayName).toBe('Errands');
    expect(server.find((l) => l.url === claimed)?.displayName).toBe('Someone else');
    const task = h.store.getState().tables.tasks.get(taskId);
    expect(task?.data).toEqual(expect.objectContaining({ listId: id, task: expect.objectContaining({ uid: 'errand-1', title: 'Post office' }) }));
    expect((task?.sync as TaskSync).remote).toEqual(expect.objectContaining({ list: href, etag: expect.any(String) }));

    await h.pass();
    const other = row(h, h.listId('Someone else'));
    expect((other?.sync as ListSync).remote?.href).toBe(claimed);
    expect(h.listId('Errands')).toBe(id);
  });

  it('403 on create records readOnly (reason createRefused) with Keep on This iPhone, Try Again, Discard; nothing is resent until Try Again', async () => {
    const h = await harness();
    await h.pass();
    const id = newList(h, 'Errands');
    h.todos.failNext = (call) => (call.startsWith('MKCALENDAR') ? new HttpError('Forbidden', 403) : false);
    expect(await h.pass()).toEqual([]);
    expect(listSync(h, id)?.refused).toEqual({ message: 'The server refused the request (HTTP 403).', attempts: 1 });
    const cid = conflictId(COLLECTIONS, id, 'readOnly');
    expect(conflictOf(h, id, 'readOnly')).toEqual(expect.objectContaining({
      id: cid,
      owner: COLLECTIONS,
      kind: 'readOnly',
      object: { type: 'list', key: id, title: 'Errands', where: 'Lists' },
      options: [DEVICE, RETRY, DISCARD],
      detail: expect.objectContaining({ reason: 'createRefused', texts: ['Errands'] }),
    }));
    expect(h.engine.stalled()).toBe(false);
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);

    await h.center.resolve(cid, option('retry'));
    expect(listSync(h, id)?.refused).toBeUndefined();
    const { calls } = await passCalls(h);
    expect(calls.filter((c) => c.startsWith('MKCALENDAR'))).toHaveLength(1);
    expect(listSync(h, id)?.base?.name).toBe('Errands');
    expect(conflicts(h)).toEqual([]);
  });

  it('a refused create: Discard removes the list and its tasks; Keep on This iPhone makes them device rows', async () => {
    const h = await harness();
    await h.pass();
    const dropped = newList(h, 'Errands');
    newTask(h, dropped, 'errand-1', 'Post office');
    const kept = newList(h, 'Chores');
    const keptTask = newTask(h, kept, 'chore-1', 'Dishes');
    h.todos.failWhen = (call) => (call.startsWith('MKCALENDAR') ? new HttpError('Forbidden', 403) : false);
    await h.pass();
    h.todos.failWhen = undefined;

    await h.center.resolve(conflictId(COLLECTIONS, dropped, 'readOnly'), option('discard'));
    expect(row(h, dropped)).toBeUndefined();
    expect(tasksOf(h, dropped)).toEqual([]);
    expect(h.removed).toEqual([dropped]);

    await h.center.resolve(conflictId(COLLECTIONS, kept, 'readOnly'), option('device'));
    expect(row(h, kept)?.sync).toBeUndefined();
    expect(row(h, kept)?.data.name).toBe('Chores');
    expect(h.store.getState().tables.tasks.get(keptTask)?.data.task.title).toBe('Dishes');
    expect(conflicts(h)).toEqual([]);
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);
  });

  it('a 503 create is retried by the next pass and counts an attempt; the fifth attempt refuses it', async () => {
    const h = await harness();
    await h.pass();
    const id = newList(h, 'Errands');
    h.todos.failWhen = (call) => (call.startsWith('MKCALENDAR') ? new HttpError('Unavailable', 503) : false);
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await h.pass()).toEqual([]);
      expect(listSync(h, id)?.attempts).toBe(attempt);
      expect(listSync(h, id)?.refused).toBeUndefined();
      expect(h.engine.stalled()).toBe(true);
    }
    expect(conflicts(h)).toEqual([]);
    await h.pass();
    expect(listSync(h, id)?.refused).toEqual({ message: 'The server refused the request (HTTP 503).', attempts: 5 });
    expect(conflictOf(h, id, 'readOnly')?.detail?.reason).toBe('createRefused');
    expect(h.engine.stalled()).toBe(false);
    expect(h.todos.calls.filter((c) => c.startsWith('MKCALENDAR'))).toHaveLength(5);
    await h.pass();
    expect(h.todos.calls.filter((c) => c.startsWith('MKCALENDAR'))).toHaveLength(5);
  });

  it('a create answered 404 counts an attempt each pass; the fifth refuses it (no endless retries)', async () => {
    const h = await harness();
    await h.pass();
    const id = newList(h, 'Errands');
    h.todos.failWhen = (call) => (call.startsWith('MKCALENDAR') ? new HttpError('Not Found', 404) : false);
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await h.pass()).toEqual([]);
      expect(listSync(h, id)?.attempts).toBe(attempt);
      expect(listSync(h, id)?.refused).toBeUndefined();
    }
    await h.pass();
    expect(listSync(h, id)?.refused?.attempts).toBe(5);
    expect(conflictOf(h, id, 'readOnly')?.detail?.reason).toBe('createRefused');
    await h.pass();
    expect(h.todos.calls.filter((c) => c.startsWith('MKCALENDAR'))).toHaveLength(5);
  });
});

describe('deletes', () => {
  it('deleting a synced list tombstones it; the pass DELETEs it and purges the list and its task rows; no task DELETEs are sent', async () => {
    const { h, id } = await pulled();
    expect(tasksOf(h, id)).toHaveLength(2);
    h.edit((tx) => deleteList(tx, id));
    expect(listSync(h, id)?.deleted).toEqual({ reason: 'user' });
    expect(tasksOf(h, id).every((r) => r.sync?.deleted)).toBe(true);

    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT-other work/', 'DELETE work/'], failures: [] });
    expect(row(h, id)).toBeUndefined();
    expect(tasksOf(h, id)).toEqual([]);
    expect(h.removed).toEqual([id]);
    expect((await h.lists.listTaskLists()).map((l) => l.url)).not.toContain(WORK.url);
  });

  it('#29: deleted here while the cloud changed its tasks (token differs and contents differ) records containerDeleteChanged (Delete Anyway, Keep List)', async () => {
    const { h, id } = await pulled();
    h.todos.seed('added-1', todoIcs({ UID: 'added-1', SUMMARY: 'Added elsewhere' }), WORK.url);
    h.edit((tx) => deleteList(tx, id));
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
    const cid = conflictId(COLLECTIONS, id, 'containerDeleteChanged');
    expect(conflicts(h)).toEqual([expect.objectContaining({
      id: cid,
      owner: COLLECTIONS,
      kind: 'containerDeleteChanged',
      object: { type: 'list', key: id, title: 'Work', where: 'Lists' },
      options: [DELETE, KEEP],
    })]);
    expect(listSync(h, id)?.held).toBe(cid);
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);

    // Delete Anyway: no check, even after another cloud change.
    await h.center.resolve(cid, option('delete'));
    h.todos.seed('added-2', todoIcs({ UID: 'added-2', SUMMARY: 'Added again' }), WORK.url);
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT-other work/', 'DELETE work/'], failures: [] });
    expect(row(h, id)).toBeUndefined();
    expect(tasksOf(h, id)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('#29: Keep List restores the list and its tasks', async () => {
    const { h, id } = await pulled();
    h.todos.seed('added-1', todoIcs({ UID: 'added-1', SUMMARY: 'Added elsewhere' }), WORK.url);
    h.edit((tx) => deleteList(tx, id));
    await h.pass();
    await h.center.resolve(conflictId(COLLECTIONS, id, 'containerDeleteChanged'), option('keep'));
    expect(listSync(h, id)?.deleted).toBeUndefined();
    expect(listSync(h, id)?.held).toBeUndefined();
    expect(h.store.getState().tables.lists.get(id)?.data.name).toBe('Work');
    expect(tasksOf(h, id).map((r) => [r.data.task.title, r.sync?.deleted])).toEqual([['Report', undefined], ['Slides', undefined]]);
    expect(h.store.getState().index.tasksByList.get(id)).toBeDefined();
    expect((await passCalls(h)).calls.filter((c) => c.startsWith('DELETE'))).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a delete whose token is unchanged goes out without reading the tasks', async () => {
    const { h, id } = await pulled();
    h.edit((tx) => deleteList(tx, id));
    expect((await passCalls(h)).calls).toEqual(['PROPFIND', 'REPORT-other work/', 'DELETE work/']);

    // A changed token whose contents turn out the same: read, then deleted without asking.
    const second = await pulled([]);
    second.h.todos.seed('brief', todoIcs({ UID: 'brief', SUMMARY: 'Brief' }), WORK.url);
    second.h.todos.tamperDelete(`${WORK.url}brief.ics`);
    second.h.edit((tx) => deleteList(tx, second.id));
    expect((await passCalls(second.h)).calls).toEqual(['PROPFIND', 'REPORT', 'REPORT-other work/', 'DELETE work/']);
    expect(conflicts(second.h)).toEqual([]);
  });

  it('#29: a list whose tasks were never read is checked before its delete, even with an unchanged token', async () => {
    const h = await harness({ tasks: { Work: ['Report'] } });
    h.todos.failNext = (call) => call === 'REPORT';
    await h.pass();
    h.todos.failNext = undefined;
    const id = h.listId('Work');
    expect(tasksOf(h, id)).toEqual([]);
    expect(listSync(h, id)?.remote?.token).toBe(h.todos.ctag(WORK.url));
    h.edit((tx) => deleteList(tx, id));
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
    expect(conflictOf(h, id, 'containerDeleteChanged')).toBeDefined();
    expect((await h.lists.listTaskLists()).map((l) => l.url)).toContain(WORK.url);
  });

  it('a failing content check before a list delete refuses after five attempts', async () => {
    const h = await harness({ tasks: { Work: ['Report'] } });
    h.todos.failNext = (call) => call === 'REPORT';
    await h.pass();
    h.todos.failNext = undefined;
    const id = h.listId('Work');
    h.edit((tx) => deleteList(tx, id));
    // The check before the DELETE (its tasks were never read) fails with server trouble every time.
    h.todos.failWhen = (call) => (call === 'REPORT' ? new HttpError('Service Unavailable', 503) : false);
    for (let attempt = 1; attempt < 5; attempt++) {
      expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
      expect(listSync(h, id)?.attempts).toBe(attempt);
      expect(listSync(h, id)?.refused).toBeUndefined();
      expect(listSync(h, id)?.deleted).toBeDefined();
      expect(h.engine.stalled()).toBe(true);
    }
    // The fifth refuses: the delete stays, and waits on its readOnly conflict.
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
    expect(listSync(h, id)?.refused).toEqual({ message: expect.any(String), attempts: 5, unchecked: true });
    expect(listSync(h, id)?.deleted).toBeDefined();
    expect(conflictOf(h, id, 'readOnly')).toEqual(expect.objectContaining({ detail: expect.objectContaining({ reason: 'refused' }) }));
    expect((await h.lists.listTaskLists()).map((l) => l.url)).toContain(WORK.url);
    h.todos.failWhen = undefined;
    expect((await passCalls(h)).calls.filter((call) => call.startsWith('DELETE'))).toEqual([]);
  });

  it('a refused delete after Delete Anyway keeps the delete, without force or hold, on its conflict', async () => {
    const { h, id } = await pulled();
    h.todos.seed('added-1', todoIcs({ UID: 'added-1', SUMMARY: 'Added elsewhere' }), WORK.url);
    h.edit((tx) => deleteList(tx, id));
    await h.pass();
    await h.center.resolve(conflictId(COLLECTIONS, id, 'containerDeleteChanged'), option('delete'));
    expect(listSync(h, id)?.force).toBe(true);
    h.todos.failNext = (call) => (call === 'DELETE work/' ? new HttpError('Forbidden', 403) : false);
    expect(await h.pass()).toEqual([]);
    expect(listSync(h, id)?.deleted).toBeDefined();
    expect(listSync(h, id)?.refused).toEqual({ message: 'The server refused the request (HTTP 403).', attempts: 1 });
    expect(listSync(h, id)?.force).toBeUndefined();
    expect(listSync(h, id)?.held).toBeUndefined();
    expect(conflictOf(h, id, 'readOnly')).toEqual(expect.objectContaining({ options: [RETRY, DISCARD_MINE], detail: expect.objectContaining({ reason: 'refused' }) }));
    // Not sent again on its own.
    expect((await passCalls(h)).calls.filter((call) => call.startsWith('DELETE'))).toEqual([]);
    expect(listSync(h, id)?.deleted).toBeDefined();
  });

  it('a refused list delete: Try Again deletes it; Discard keeps it', async () => {
    for (const choice of ['retry', 'discard'] as const) {
      const { h, id } = await pulled();
      h.edit((tx) => deleteList(tx, id));
      h.todos.failNext = (call) => (call === 'DELETE work/' ? new HttpError('Forbidden', 403) : false);
      expect(await h.pass()).toEqual([]);
      const conflict = conflictOf(h, id, 'readOnly');
      expect(conflict?.options).toEqual([RETRY, DISCARD_MINE]);

      await h.center.resolve(conflict!.id, option(choice));
      const deletes = (await passCalls(h)).calls.filter((call) => call.startsWith('DELETE'));
      const listed = (await h.lists.listTaskLists()).map((l) => l.url);
      if (choice === 'retry') {
        expect(deletes).toEqual(['DELETE work/']);
        expect(listed).not.toContain(WORK.url);
        expect(row(h, id)).toBeUndefined();
        expect(tasksOf(h, id)).toEqual([]);
      } else {
        expect(deletes).toEqual([]);
        expect(listed).toContain(WORK.url);
        expect(listSync(h, id)?.deleted).toBeUndefined();
        expect(listSync(h, id)?.refused).toBeUndefined();
        expect(tasksOf(h, id).filter((t) => !t.sync?.deleted).map((t) => t.data.task.title).sort()).toEqual(['Report', 'Slides']);
      }
      expect(conflicts(h)).toEqual([]);
    }
  });

  it('#29: a delete conflict goes, with its hold and force, once the list is no longer deleted', async () => {
    const { h, id } = await pulled();
    h.todos.seed('added-1', todoIcs({ UID: 'added-1', SUMMARY: 'Added elsewhere' }), WORK.url);
    h.edit((tx) => deleteList(tx, id));
    await h.pass();
    const cid = conflictId(COLLECTIONS, id, 'containerDeleteChanged');
    expect(listSync(h, id)?.held).toBe(cid);
    // Undone here (a user transaction keeps the rest of the sync metadata).
    const undo = () => h.edit((tx) => {
      tx.put('lists', id, row(h, id)!.data);
      for (const task of tasksOf(h, id)) tx.put('tasks', task.data.id, task.data);
    });
    undo();
    expect(listSync(h, id)?.deleted).toBeUndefined();
    expect(await h.pass()).toEqual([]);
    expect(conflictOf(h, id, 'containerDeleteChanged')).toBeUndefined();
    expect(listSync(h, id)?.held).toBeUndefined();

    // Delete Anyway, then undone before the next pass: the force goes too.
    h.todos.seed('added-2', todoIcs({ UID: 'added-2', SUMMARY: 'Added again' }), WORK.url);
    h.edit((tx) => deleteList(tx, id));
    await h.pass();
    await h.center.resolve(cid, option('delete'));
    undo();
    expect(listSync(h, id)?.force).toBe(true);
    await h.pass();
    expect(listSync(h, id)?.force).toBeUndefined();
    expect(row(h, id)?.data.name).toBe('Work');
    expect(h.todos.calls.filter((c) => c.startsWith('DELETE'))).toEqual([]);
  });

  it('a list deleted on both sides is purged without asking', async () => {
    const { h, id } = await pulled();
    h.edit((tx) => deleteList(tx, id));
    await h.lists.deleteList(WORK.url);
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND'], failures: [] });
    expect(row(h, id)).toBeUndefined();
    expect(tasksOf(h, id)).toEqual([]);
    expect(h.removed).toEqual([id]);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('gone and read-only lists', () => {
  it('#28: gone in the cloud without pending work: the list and its tasks are removed and onListRemoved is called', async () => {
    const { h, id } = await pulled();
    await h.lists.deleteList(WORK.url);
    expect(await h.pass()).toEqual([]);
    expect(row(h, id)).toBeUndefined();
    expect(tasksOf(h, id)).toEqual([]);
    expect(h.removed).toEqual([id]);
    expect(conflicts(h)).toEqual([]);
  });

  /** Work with every kind of pending work, then deleted in the cloud. */
  async function goneWithWork() {
    const { h, id } = await pulled(['Report', 'Slides', 'Old']);
    const report = h.task(id, 'Report');
    const slides = h.task(id, 'Slides');
    const old = h.task(id, 'Old');
    h.edit((tx) => {
      updateList(tx, id, { name: 'Office' });
      updateTask(tx, id, report.data.task.uid, { title: 'Report v2' });
      deleteTasks(tx, id, [old.data.task.uid], 'user');
    });
    const fresh = newTask(h, id, 'fresh-1', 'Fresh');
    await h.lists.deleteList(WORK.url);
    expect(await h.pass()).toEqual([]);
    return { h, id, report: report.data.id, slides: slides.data.id, old: old.data.id, fresh };
  }

  it('a list gone in the cloud with pending work is kept on the device', async () => {
    const { h, id, report, slides, old, fresh } = await goneWithWork();
    const cid = conflictId(COLLECTIONS, id, 'containerGone');
    expect(conflicts(h)).toEqual([expect.objectContaining({
      id: cid,
      owner: COLLECTIONS,
      kind: 'containerGone',
      object: { type: 'list', key: id, title: 'Office', where: 'Lists' },
      options: [DEVICE, RECREATE, DISCARD],
    })]);
    expect(row(h, id)?.data.name).toBe('Office');
    expect(tasksOf(h, id)).toHaveLength(4);
    expect(h.removed).toEqual([]);

    await h.center.resolve(cid, option('device'));
    const tasks = h.store.getState().tables.tasks;
    expect(row(h, id)).toEqual({ data: expect.objectContaining({ id, name: 'Office', readOnly: false }) });
    expect(tasks.get(report)).toEqual({ data: expect.objectContaining({ task: expect.objectContaining({ title: 'Report v2' }) }), origin: { ics: expect.stringContaining('SUMMARY:Report') } });
    expect(tasks.get(slides)?.sync).toBeUndefined();
    expect(tasks.get(slides)?.origin).toEqual({ ics: expect.stringContaining('SUMMARY:Slides') });
    expect(tasks.get(old)).toBeUndefined();
    expect(tasks.get(fresh)?.data.task.title).toBe('Fresh');
    expect(conflicts(h)).toEqual([]);
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND'], failures: [] });
    expect(row(h, id)?.data.name).toBe('Office');
    expect(h.removed).toEqual([]);
  });

  it('containerGone: Recreate List creates the list again at a new address and its tasks as creates', async () => {
    const { h, id, report, old, fresh } = await goneWithWork();
    await h.center.resolve(conflictId(COLLECTIONS, id, 'containerGone'), option('recreate'));
    expect(listSync(h, id)).toEqual({ backend: BACKEND });
    const tasks = h.store.getState().tables.tasks;
    expect(tasks.get(report)?.sync).toEqual({ backend: BACKEND });
    expect(tasks.get(report)?.origin).toEqual({ ics: expect.stringContaining('SUMMARY:Report') });
    expect(tasks.get(old)).toBeUndefined();
    expect(tasks.get(fresh)).toBeDefined();
    expect(conflicts(h)).toEqual([]);

    const { calls } = await passCalls(h);
    const made = calls.filter((c) => c.startsWith('MKCALENDAR'));
    expect(made).toHaveLength(1);
    expect(made[0]).toMatch(/^MKCALENDAR office-[a-z0-9]+$/);
    expect(listSync(h, id)?.remote?.href).not.toBe(WORK.url);
    expect(listSync(h, id)?.base?.name).toBe('Office');
  });

  it('containerGone: Discard removes the list and its tasks', async () => {
    const { h, id } = await goneWithWork();
    await h.center.resolve(conflictId(COLLECTIONS, id, 'containerGone'), option('discard'));
    expect(row(h, id)).toBeUndefined();
    expect(tasksOf(h, id)).toEqual([]);
    expect(h.removed).toEqual([id]);
    expect(conflicts(h)).toEqual([]);
  });

  it('#30: a list turned read-only with pending work records readOnly (becameReadOnly: Keep on This iPhone, Discard)', async () => {
    const { h, id } = await pulled(['Report', 'Old']);
    const report = h.task(id, 'Report');
    const old = h.task(id, 'Old');
    h.edit((tx) => {
      updateTask(tx, id, report.data.task.uid, { title: 'Report v2' });
      deleteTasks(tx, id, [old.data.task.uid], 'user');
    });
    const fresh = newTask(h, id, 'fresh-1', 'Fresh');
    const writable = tweakListing(h, (info) => (info.url === WORK.url ? { ...info, readOnly: true } : info));
    expect(await h.pass()).toEqual([]);
    const cid = conflictId(COLLECTIONS, id, 'readOnly');
    expect(conflicts(h)).toEqual([expect.objectContaining({
      id: cid,
      kind: 'readOnly',
      object: { type: 'list', key: id, title: 'Work', where: 'Lists' },
      options: [DEVICE, DISCARD],
      detail: expect.objectContaining({ reason: 'becameReadOnly' }),
    })]);
    expect(row(h, id)?.data.readOnly).toBe(true);

    await h.center.resolve(cid, option('discard'));
    const tasks = h.store.getState().tables.tasks;
    expect(tasks.get(report.data.id)?.data.task.title).toBe('Report');
    expect(tasks.get(old.data.id)?.sync?.deleted).toBeUndefined();
    expect(tasks.get(old.data.id)?.data.task.title).toBe('Old');
    expect(tasks.get(fresh)).toBeUndefined();
    expect(conflicts(h)).toEqual([]);

    // Pending work again, then writable again: the conflict goes.
    h.edit((tx) => updateTask(tx, id, report.data.task.uid, { title: 'Report v3' }));
    await h.pass();
    expect(conflictOf(h, id, 'readOnly')).toBeDefined();
    writable();
    await h.pass();
    expect(conflicts(h)).toEqual([]);
    expect(row(h, id)?.data.readOnly).toBe(false);
  });
});

describe('engine', () => {
  it('a resolver restored after restart still resolves a list conflict', async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    h.edit((tx) => updateList(tx, id, { name: 'Office' }));
    await h.lists.updateList(WORK.url, { displayName: 'Job' });
    await h.pass();
    await h.restart();
    const cid = conflictId(COLLECTIONS, id, 'fields');
    expect(h.center.has(cid)).toBe(true);
    await h.center.resolve(cid, { kind: 'fields', choices: { name: 'cloud' } });
    expect(row(h, id)?.data.name).toBe('Job');
    expect(listSync(h, id)?.held).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('a hold whose conflict is missing is released at pass start', async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    h.edit((tx) => updateList(tx, id, { name: 'Office' }));
    h.store.transact((tx) => tx.setSync('lists', id, { ...tx.raw('lists', id)!.sync!, held: conflictId(COLLECTIONS, id, 'fields') }), { source: 'sync' });
    expect((await passCalls(h)).calls).toEqual(['PROPFIND', 'PROPPATCH work displayName']);
    expect(listSync(h, id)?.held).toBeUndefined();
  });

  it('registers the collections resolver and one per list of its backend', async () => {
    const h = await harness();
    await h.pass();
    const id = h.listId('Work');
    const owner = { kind: 'list', id } as const;
    const record = () => h.center.record({ id: conflictId(owner, 'x', 'fields'), owner, object: { type: 'task', key: 'x', title: 'X', where: 'Work' }, kind: 'fields', fields: [] });
    await record();
    // The list's resolver is there: a task no longer in the list leaves nothing to decide.
    await h.center.resolve(conflictId(owner, 'x', 'fields'), { kind: 'fields', choices: {} });
    expect(h.center.has(conflictId(owner, 'x', 'fields'))).toBe(false);
    expect(ownerKey(owner)).toBe(`list:${id}`);
    await record();
    h.engine.dispose();
    await expect(h.center.resolve(conflictId(owner, 'x', 'fields'), { kind: 'fields', choices: {} })).rejects.toThrow('No resolver registered');
  });

  it('a boards-only adapter is skipped by the lists step; a lists-only one never touches boards', async () => {
    const h = await harness();
    const reported: string[] = [];
    const boardsOnly = engineFor(h, boardsOnlyAdapter());
    await boardsOnly.run({ full: true, edit: false }, (step) => void reported.push(step));
    expect(reported).toEqual([]);
    expect(h.todos.calls).toEqual([]);
    expect(h.store.getState().tables.lists.size).toBe(0);
    expect(boardsOnly.stalled()).toBe(false);

    let boardId = '';
    h.edit((tx) => void (boardId = createBoard(tx, { title: 'Plans', color: '#0082c9' })));
    const board = h.store.getState().tables.boards.get(boardId);
    expect(await h.pass({ full: true })).toEqual([]);
    expect(h.store.getState().tables.lists.size).toBe(2);
    expect(h.store.getState().tables.boards.get(boardId)).toBe(board);
    expect(h.store.getState().tables.boards.size).toBe(1);
  });

  it('a lists-only adapter with the same id leaves board rows alone at launch', async () => {
    const h = await harness();
    h.engine.dispose();
    // Board rows a boards-capable run of the same backend left: a comment stamped before its POST, and a card held on a conflict not recorded.
    h.store.transact((tx) => {
      const board = createBoard(tx, { title: 'Plans', color: '#0082c9' }, BACKEND);
      const column = createColumn(tx, board, 'To do');
      const card = createCard(tx, column, 'Draft', {}, '2026-12-25T10:00:00.000Z');
      tx.setSync('cards', card, { backend: BACKEND, held: 'board:x|card|fields' });
      const comment = addComment(tx, card, 'Hi', '2026-12-25T10:00:00.000Z');
      tx.setSync('comments', comment, { backend: BACKEND, sent: { at: '2026-12-25T10:00:00.000Z', known: [] } });
    }, { source: 'sync' });
    const boardTables = () => {
      const { boards, columns, cards, labels, comments } = h.store.getState().tables;
      return JSON.stringify([boards, columns, cards, labels, comments].map((table) => [...table]));
    };
    const before = boardTables();
    const listsOnly = engineFor(h, createDemoAdapter({ lists: h.lists, todos: h.todos }));
    await listsOnly.run({ full: true, edit: false }, () => undefined);
    expect(boardTables()).toBe(before);
  });
});

describe('dirty', () => {
  it('a task is dirty without an etag, as a tombstone, with changed fields (stamps aside) or in another list', async () => {
    const task = { uid: 'a', title: 'A', tags: [], completed: false, sortOrder: 1, modifiedAt: '20261201T090000Z' };
    const sync: TaskSync = { backend: BACKEND, remote: { list: WORK.url, href: `${WORK.url}a.ics`, etag: '"1"' }, base: task };
    const data = { id: 't', listId: 'l', task };
    expect(taskDirty({ data, sync }, WORK.url)).toBe(false);
    expect(taskDirty({ data: { ...data, task: { ...task, modifiedAt: '20261225T090000Z', createdAt: 'x' } }, sync }, WORK.url)).toBe(false);
    expect(taskDirty({ data: { ...data, task: { ...task, title: 'B' } }, sync }, WORK.url)).toBe(true);
    expect(taskDirty({ data, sync: { ...sync, remote: { list: WORK.url, href: `${WORK.url}a.ics` } } }, WORK.url)).toBe(true);
    expect(taskDirty({ data, sync: { ...sync, deleted: { reason: 'user' } } }, WORK.url)).toBe(true);
    expect(taskDirty({ data, sync }, 'memory://demo/other/')).toBe(true);
    expect(taskDirty({ data }, WORK.url)).toBe(true);

    const list = { id: 'l', name: 'Work', color: '#007AFF', order: 1, readOnly: false };
    const base = { name: 'Work', color: '#007aff', order: 1, readOnly: false };
    expect(listDirty({ data: list, sync: { backend: BACKEND, remote: { href: WORK.url, token: 't' }, base } as ListSync })).toBe(false);
    expect(listDirty({ data: { ...list, icon: 'star' }, sync: { backend: BACKEND, remote: { href: WORK.url }, base } as ListSync })).toBe(true);
    expect(listDirty({ data: list, sync: { backend: BACKEND, remote: { href: WORK.url, attempted: true } } as ListSync })).toBe(true);
  });
});

describe('part 6 residuals', () => {
  const writes = (calls: string[]) => calls.filter((c) => /^(PUT|DELETE|MOVE|MKCALENDAR|PROPPATCH)/.test(c));

  it('Keep List and Keep Board reset attempts', async () => {
    const { h, id } = await pulled();
    h.todos.seed('added-1', todoIcs({ UID: 'added-1', SUMMARY: 'Added elsewhere' }), WORK.url);
    h.edit((tx) => deleteList(tx, id));
    // The check before the delete fails once with server trouble: an attempt counts.
    h.todos.failNext = (call) => (call === 'REPORT' ? new HttpError('Service Unavailable', 503) : false);
    await h.pass();
    expect(listSync(h, id)?.attempts).toBe(1);
    // The next check finds the task the cloud added: #29 asks; Keep List starts the list over.
    await h.pass();
    expect(listSync(h, id)?.held).toBe(conflictId(COLLECTIONS, id, 'containerDeleteChanged'));
    await h.center.resolve(conflictId(COLLECTIONS, id, 'containerDeleteChanged'), option('keep'));
    expect(listSync(h, id)?.deleted).toBeUndefined();
    expect(listSync(h, id)?.attempts).toBeUndefined();
  });

  it('deleting a list whose rename was refused sends the delete', async () => {
    const { h, id } = await pulled();
    h.edit((tx) => updateList(tx, id, { name: 'Office' }));
    h.todos.failNext = (call) => (call.startsWith('PROPPATCH') ? new HttpError('Forbidden', 403) : false);
    await h.pass();
    expect(listSync(h, id)?.refused).toBeDefined();

    h.edit((tx) => deleteList(tx, id));
    expect(listSync(h, id)?.refused).toBeUndefined();
    const { calls } = await passCalls(h);
    expect(calls.filter((call) => call.startsWith('DELETE'))).toEqual(['DELETE work/']);
    expect((await h.lists.listTaskLists()).map((l) => l.url)).not.toContain(WORK.url);
    expect(row(h, id)).toBeUndefined();
    expect(conflicts(h)).toEqual([]);

    // A delete the server refuses gets its own refusal.
    const second = await pulled();
    second.h.edit((tx) => updateList(tx, second.id, { name: 'Office' }));
    second.h.todos.failNext = (call) => (call.startsWith('PROPPATCH') ? new HttpError('Forbidden', 403) : false);
    await second.h.pass();
    second.h.edit((tx) => deleteList(tx, second.id));
    second.h.todos.failNext = (call) => (call === 'DELETE work/' ? new HttpError('Forbidden', 403) : false);
    await second.h.pass();
    expect(listSync(second.h, second.id)?.refused).toEqual({ message: 'The server refused the request (HTTP 403).', attempts: 1 });
    expect(conflictOf(second.h, second.id, 'readOnly')?.options).toEqual([RETRY, DISCARD_MINE]);
  });

  it('Discard on a becameReadOnly task whose home list is gone purges it in one tap', async () => {
    const h = await harness({ lists: [WORK, PERSONAL], tasks: { Work: ['Milk'] } });
    expect(await h.pass()).toEqual([]);
    pullTasks(h, 'Work');
    const work = h.listId('Work');
    const personal = h.listId('Personal');
    const milk = h.task(work, 'Milk').data.task.uid;
    // Moved to Personal, which turns read-only before the move goes out; then Work is deleted here.
    h.edit((tx) => void moveTasks(tx, work, milk, personal));
    h.lists.setReadOnly(PERSONAL.url, true);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    const cid = conflictId(COLLECTIONS, personal, 'readOnly');
    expect(conflictOf(h, personal, 'readOnly')?.detail?.reason).toBe('becameReadOnly');
    h.edit((tx) => deleteList(tx, work));
    expect(writes((await passCalls(h)).calls)).toEqual([]); // the delete waits for the move out

    await h.center.resolve(cid, option('discard'));
    expect(tasksOf(h, personal)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE work/']);
    expect((await h.lists.listTaskLists()).map((l) => l.url)).toEqual([PERSONAL.url]);
    expect(tasksOf(h, personal)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });
});
