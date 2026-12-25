import { parseTodo, type Task, type TaskRecord } from '../../../model';
import type { TaskListInfo } from '../../caldav/collections';
import { HttpError } from '../../errors';
import { deleteTasks, moveTasks, updateTask } from '../../store/lists';
import type { Row } from '../../store/types';
import { conflictId, ResolutionRefused, type Conflict, type Resolution } from '../../sync/conflicts';
import { todoIcs } from '../../__tests__/helpers/caldav';
import { taskDirty, type EngineContext, type TaskSync } from '../types';
import { harness, PERSONAL, WORK, type Harness } from './harness';

/**
 * Task 6: reminder conflicts in the engine (docs/conflicts.md #3, #14–#20, #24, #30; decision 12).
 * A conflict is recorded before its hold; a held row stays editable and is never sent; a
 * resolution is applied to the rows and sent by a later pass.
 */

type Fields = Record<string, string>;

const t = (uid: string, title: string, extra: Fields = {}): Fields => ({ UID: uid, SUMMARY: title, ...extra });
const url = (uid: string) => `${WORK.url}${uid}.ics`;
const owner = (listId: string) => ({ kind: 'list', id: listId }) as const;
const COLLECTIONS = { kind: 'collections' } as const;
const DONE = { STATUS: 'COMPLETED', COMPLETED: '20261214T100000Z' };
const PARENT = 'RELATED-TO;RELTYPE=PARENT';

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const conflictOf = (h: Harness, listId: string, uid: string, kind: Conflict['kind']) =>
  conflicts(h).find((c) => c.id === conflictId(owner(listId), uid, kind));
const writes = (calls: string[]) => calls.filter((c) => /^(PUT|DELETE|MOVE)/.test(c));
const object = (h: Harness, uid: string) => h.todos.objects.get(url(uid));
const serverTask = (h: Harness, uid: string) => parseTodo(object(h, uid)!.ics)!.task;

/** The row of a uid in the list, tombstones included. */
function rowOf(h: Harness, listId: string, uid: string): Row<TaskRecord> | undefined {
  return [...h.store.getState().tables.tasks.values()].find((r) => r.data.listId === listId && r.data.task.uid === uid);
}
const syncOf = (h: Harness, listId: string, uid: string) => rowOf(h, listId, uid)?.sync as TaskSync | undefined;
const dirty = (h: Harness, listId: string, uid: string) => taskDirty(rowOf(h, listId, uid)!, WORK.url);

async function passCalls(h: Harness, options?: { full?: boolean }): Promise<{ calls: string[]; failures: string[] }> {
  const from = h.todos.calls.length;
  const failures = await h.pass(options);
  return { calls: h.todos.calls.slice(from), failures };
}

/** Work with the given server tasks, pulled by a first pass. */
async function setup(...tasks: Fields[]) {
  const h = await harness();
  for (const fields of tasks) h.todos.seed(fields.UID, todoIcs({ DTSTAMP: '20261201T090000Z', ...fields }), WORK.url);
  expect(await h.pass()).toEqual([]);
  return { h, id: h.listId('Work') };
}

function newTask(h: Harness, listId: string, uid: string, title: string, extra: Partial<Task> = {}): void {
  h.edit((tx) => {
    const id = tx.newId();
    tx.put('tasks', id, { id, listId, task: { uid, title, tags: [], completed: false, sortOrder: 99, ...extra } });
  });
}

const rename = (h: Harness, listId: string, uid: string, title: string) => h.edit((tx) => void updateTask(tx, listId, uid, { title }));
const retitle = (h: Harness, uid: string, title: string) =>
  h.todos.tamper(url(uid), (ics) => ics.replace(/^SUMMARY:.*$/m, `SUMMARY:${title}`));
const remove = (h: Harness, listId: string, uids: string[], reason: 'user' | 'clear' = 'user') =>
  h.edit((tx) => void deleteTasks(tx, listId, uids, reason));

function setParent(h: Harness, listId: string, uid: string, parentUid: string | undefined): void {
  h.edit((tx) => {
    const rid = tx.state().index.taskIdByUid.get(listId)!.get(uid)!;
    const row = tx.get('tasks', rid)!;
    const task = { ...row.data.task, parentUid };
    if (parentUid === undefined) delete task.parentUid;
    tx.put('tasks', rid, { ...row.data, task });
  });
}

const resolve = (h: Harness, listId: string, uid: string, kind: Conflict['kind'], resolution: Resolution) =>
  h.center.resolve(conflictId(owner(listId), uid, kind), resolution);
const option = (h: Harness, listId: string, uid: string, kind: Conflict['kind'], choice: string) =>
  resolve(h, listId, uid, kind, { kind: 'option', option: choice });

function tweakListing(h: Harness, change: (info: TaskListInfo) => TaskListInfo): void {
  const original = h.lists.listTaskLists.bind(h.lists);
  h.lists.listTaskLists = async () => (await original()).map(change);
}

/** "buy milk" renamed here to "buy oat milk" and in the cloud to "buy soy milk", then a pass. */
async function overlap() {
  const { h, id } = await setup(t('m', 'buy milk'));
  retitle(h, 'm', 'buy soy milk');
  rename(h, id, 'm', 'buy oat milk');
  expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
  return { h, id, cid: conflictId(owner(id), 'm', 'fields') };
}

describe('merges and holds', () => {
  it('#3: non-overlapping title edits merge and are written with the cloud ETag, no conflict or notice', async () => {
    const { h, id } = await setup(t('m', 'buy milk'));
    retitle(h, 'm', 'buy milk today');
    const cloudEtag = object(h, 'm')!.etag;
    rename(h, id, 'm', 'buy oat milk');
    const put = jest.spyOn(h.todos, 'updateTodo');
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT', 'PUT m.ics'], failures: [] });
    expect(put.mock.calls[0][0]).toEqual({ url: url('m'), etag: cloudEtag });
    expect(serverTask(h, 'm').title).toBe('buy oat milk today');
    expect(rowOf(h, id, 'm')?.data.task.title).toBe('buy oat milk today');
    expect(dirty(h, id, 'm')).toBe(false);
    expect(h.notices).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('holds an overlapping edit and keeps it editable', async () => {
    const { h, id, cid } = await overlap();
    const conflict = conflictOf(h, id, 'm', 'fields');
    expect(conflict).toMatchObject({
      owner: owner(id),
      kind: 'fields',
      object: { type: 'task', key: 'm', title: 'buy oat milk', where: 'Work' },
    });
    expect(conflict!.fields).toEqual([
      expect.objectContaining({ field: 'title', type: 'text', base: 'buy milk', mine: 'buy oat milk', cloud: 'buy soy milk' }),
    ]);
    // Held: the cloud copy is the base, the local title shows, nothing is sent.
    expect(syncOf(h, id, 'm')?.held).toBe(cid);
    expect(syncOf(h, id, 'm')?.base).toEqual(serverTask(h, 'm'));
    expect(rowOf(h, id, 'm')?.data.task.title).toBe('buy oat milk');
    expect(serverTask(h, 'm').title).toBe('buy soy milk');
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);

    // A later local edit is the conflict's live "mine" (decision 12); still nothing is sent.
    rename(h, id, 'm', 'buy almond milk');
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflictOf(h, id, 'm', 'fields')!.fields![0]).toMatchObject({ base: 'buy milk', mine: 'buy almond milk', cloud: 'buy soy milk' });
    expect(syncOf(h, id, 'm')?.held).toBe(cid);

    // The cloud's title: taken locally, the hold ends, nothing left to send.
    await h.center.resolve(cid, { kind: 'fields', choices: { title: 'cloud' } });
    expect(h.center.has(cid)).toBe(false);
    expect(syncOf(h, id, 'm')?.held).toBeUndefined();
    expect(rowOf(h, id, 'm')?.data.task.title).toBe('buy soy milk');
    expect(dirty(h, id, 'm')).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);

    // Another overlap, resolved with a text: written with the cloud's ETag.
    retitle(h, 'm', 'buy rice milk');
    rename(h, id, 'm', 'buy oat milk');
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(h.center.has(cid)).toBe(true);
    const cloudEtag = object(h, 'm')!.etag;
    const put = jest.spyOn(h.todos, 'updateTodo');
    await h.center.resolve(cid, { kind: 'fields', choices: { title: { text: 'buy rice and oat milk' } } });
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT m.ics']);
    expect(put.mock.calls[0][0]).toEqual({ url: url('m'), etag: cloudEtag });
    expect(serverTask(h, 'm').title).toBe('buy rice and oat milk');
    expect(syncOf(h, id, 'm')?.held).toBeUndefined();
    expect(dirty(h, id, 'm')).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('a restart keeps the task held; the new engine resolves it', async () => {
    const { h, id, cid } = await overlap();
    await h.restart();
    expect(syncOf(h, id, 'm')?.held).toBe(cid);
    expect(rowOf(h, id, 'm')?.data.task.title).toBe('buy oat milk');
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);

    await h.center.resolve(cid, { kind: 'fields', choices: { title: 'mine' } });
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT m.ics']);
    expect(serverTask(h, 'm').title).toBe('buy oat milk');
    expect(syncOf(h, id, 'm')?.held).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('a hold whose conflict is missing is released at pass start', async () => {
    const { h, id, cid } = await overlap();
    await h.center.drop(cid);
    expect(syncOf(h, id, 'm')?.held).toBe(cid);
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT m.ics']);
    expect(syncOf(h, id, 'm')?.held).toBeUndefined();
    expect(serverTask(h, 'm').title).toBe('buy oat milk');
  });

  it('a conflict that cannot be stored holds nothing; the next pass tries again', async () => {
    const { h, id } = await setup(t('m', 'buy milk'));
    retitle(h, 'm', 'buy soy milk');
    rename(h, id, 'm', 'buy oat milk');
    const record = jest.spyOn(h.center, 'record').mockRejectedValueOnce(new Error('disk full'));
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
    expect(conflicts(h)).toEqual([]);
    expect(syncOf(h, id, 'm')?.held).toBeUndefined();
    expect(syncOf(h, id, 'm')?.base?.title).toBe('buy milk');
    expect(rowOf(h, id, 'm')?.data.task.title).toBe('buy oat milk');

    record.mockRestore();
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
    expect(conflictOf(h, id, 'm', 'fields')).toBeDefined();
    expect(syncOf(h, id, 'm')?.held).toBe(conflictId(owner(id), 'm', 'fields'));
    expect(serverTask(h, 'm').title).toBe('buy soy milk');
  });

  it('a held row held again on another conflict loses the first one', async () => {
    const { h, id, cid } = await overlap();
    remove(h, id, ['m']);
    retitle(h, 'm', 'buy rice milk');
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    const deleted = conflictOf(h, id, 'm', 'deletedEdited');
    expect(deleted).toBeDefined();
    expect(syncOf(h, id, 'm')?.held).toBe(deleted!.id);
    expect(h.center.has(cid)).toBe(false);
  });

  it('a hold that no longer applies once its conflict is stored drops the conflict', async () => {
    const { h, id } = await setup(t('m', 'buy milk'));
    retitle(h, 'm', 'buy soy milk');
    rename(h, id, 'm', 'buy oat milk');
    const record = h.center.record.bind(h.center);
    // While the conflict is stored, the user types the cloud's title: nothing conflicts any more.
    jest.spyOn(h.center, 'record').mockImplementationOnce(async (conflict) => {
      await record(conflict);
      rename(h, id, 'm', 'buy soy milk');
    });
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
    expect(syncOf(h, id, 'm')?.held).toBeUndefined();
    expect(rowOf(h, id, 'm')?.data.task.title).toBe('buy soy milk');
    expect(dirty(h, id, 'm')).toBe(false);
  });
});

describe('#14: edited here, deleted in the cloud', () => {
  async function editedDeleted() {
    const { h, id } = await setup(t('m', 'Milk', { 'X-FOO': '1' }));
    h.todos.tamperDelete(url('m'));
    rename(h, id, 'm', 'Oat milk');
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
    return { h, id };
  }

  it('records editedDeleted (restore / accept)', async () => {
    const { h, id } = await editedDeleted();
    const conflict = conflictOf(h, id, 'm', 'editedDeleted');
    expect(conflict).toMatchObject({ owner: owner(id), object: { type: 'task', key: 'm', title: 'Oat milk', where: 'Work' } });
    expect(conflict?.options?.map((o) => o.id)).toEqual(['restore', 'accept']);
    expect(syncOf(h, id, 'm')?.held).toBe(conflict!.id);
    expect(rowOf(h, id, 'm')?.data.task.title).toBe('Oat milk');
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
  });

  it('restore re-creates the task with If-None-Match from the local fields and its origin', async () => {
    const { h, id } = await editedDeleted();
    await option(h, id, 'm', 'editedDeleted', 'restore');
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new m']);
    expect(serverTask(h, 'm').title).toBe('Oat milk');
    expect(object(h, 'm')!.ics).toMatch(/^X-FOO:1\r?$/m);
    expect(syncOf(h, id, 'm')?.held).toBeUndefined();
    expect(dirty(h, id, 'm')).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('accept purges the task', async () => {
    const { h, id } = await editedDeleted();
    await option(h, id, 'm', 'editedDeleted', 'accept');
    expect(rowOf(h, id, 'm')).toBeUndefined();
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('#15: deleted here, edited in the cloud', () => {
  async function deletedEdited() {
    const { h, id } = await setup(t('m', 'Milk'));
    retitle(h, 'm', 'Milk (web)');
    remove(h, id, ['m']);
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
    return { h, id };
  }

  it('records deletedEdited (delete / keep)', async () => {
    const { h, id } = await deletedEdited();
    const conflict = conflictOf(h, id, 'm', 'deletedEdited');
    expect(conflict).toMatchObject({ object: { type: 'task', key: 'm', title: 'Milk (web)', where: 'Work' } });
    expect(conflict?.options?.map((o) => o.id)).toEqual(['delete', 'keep']);
    expect(syncOf(h, id, 'm')?.held).toBe(conflict!.id);
    expect(syncOf(h, id, 'm')?.deleted).toEqual({ reason: 'user' });
    expect(object(h, 'm')).toBeDefined();
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
  });

  it('Delete Anyway deletes the cloud version with the fresh ETag', async () => {
    const { h, id } = await deletedEdited();
    const fresh = object(h, 'm')!.etag;
    const del = jest.spyOn(h.todos, 'deleteTodo');
    await option(h, id, 'm', 'deletedEdited', 'delete');
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE m.ics']);
    expect(del.mock.calls[0][0]).toEqual({ url: url('m'), etag: fresh });
    expect(object(h, 'm')).toBeUndefined();
    expect(rowOf(h, id, 'm')).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('Keep shows the cloud version', async () => {
    const { h, id } = await deletedEdited();
    await option(h, id, 'm', 'deletedEdited', 'keep');
    expect(rowOf(h, id, 'm')?.data.task.title).toBe('Milk (web)');
    expect(syncOf(h, id, 'm')?.deleted).toBeUndefined();
    expect(syncOf(h, id, 'm')?.held).toBeUndefined();
    expect(dirty(h, id, 'm')).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a cloud change of the sort order only lets the delete go through', async () => {
    const { h, id } = await setup(t('m', 'Milk'));
    h.todos.tamper(url('m'), (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Milk\r\nX-APPLE-SORT-ORDER:99'));
    remove(h, id, ['m']);
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE m.ics']);
    expect(object(h, 'm')).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(h.notices).toEqual([]);
  });
});

describe('#24: Clear skips a task the cloud reopened or gave an open subtask', () => {
  const reopen = (ics: string) => ics.replace(/^COMPLETED:.*\r\n/m, '').replace(/^STATUS:.*$/m, 'STATUS:NEEDS-ACTION');

  it('a cleared task the cloud reopened is not deleted and a notice says so', async () => {
    const { h, id } = await setup(t('m', 'Milk', DONE));
    remove(h, id, ['m'], 'clear');
    // Reopened while the DELETE is on its way: its 412 is merged.
    h.todos.failNext = (call) => {
      if (call === 'DELETE m.ics') h.todos.tamper(url('m'), reopen);
      return false;
    };
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT', 'DELETE m.ics', 'GET'], failures: [] });
    expect(object(h, 'm')).toBeDefined();
    expect(rowOf(h, id, 'm')?.data.task).toMatchObject({ title: 'Milk', completed: false });
    expect(syncOf(h, id, 'm')?.deleted).toBeUndefined();
    expect(dirty(h, id, 'm')).toBe(false);
    expect(h.notices).toEqual([{ listId: id, message: `"Milk" was reopened on the server, so it wasn't deleted.` }]);
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a user delete of the same is deletedEdited', async () => {
    const { h, id } = await setup(t('m', 'Milk', DONE));
    remove(h, id, ['m'], 'user');
    h.todos.tamper(url('m'), reopen);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflictOf(h, id, 'm', 'deletedEdited')).toBeDefined();
    expect(h.notices).toEqual([]);
  });

  it('a cleared task with a new open subtask is not deleted', async () => {
    const { h, id } = await setup(t('p', 'Parent', DONE));
    remove(h, id, ['p'], 'clear');
    h.todos.seed('k', todoIcs(t('k', 'Kid', { [PARENT]: 'p' })), WORK.url);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(object(h, 'p')).toBeDefined();
    expect(rowOf(h, id, 'p')?.data.task).toMatchObject({ title: 'Parent', completed: true });
    expect(syncOf(h, id, 'p')?.deleted).toBeUndefined();
    expect(rowOf(h, id, 'k')?.data.task.parentUid).toBe('p');
    expect(h.notices).toEqual([{ listId: id, message: `"Parent" has a new open subtask on the server, so it wasn't deleted.` }]);
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });
});

describe('#17: created here under a parent the cloud deleted', () => {
  /** Child (with a Grandchild) created here under Parent, which the cloud deletes. */
  async function orphan() {
    const { h, id } = await setup(t('p', 'Parent', { 'X-FOO': '1' }));
    const parentIcs = object(h, 'p')!.ics;
    newTask(h, id, 'c', 'Child', { parentUid: 'p' });
    newTask(h, id, 'k', 'Grandchild', { parentUid: 'c' });
    h.todos.tamperDelete(url('p'));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    return { h, id, parentIcs };
  }

  it('the orphan is held and its subtask waits', async () => {
    const { h, id, parentIcs } = await orphan();
    const conflict = conflictOf(h, id, 'c', 'orphan');
    expect(conflict).toMatchObject({
      owner: owner(id),
      kind: 'orphan',
      object: { type: 'task', key: 'c', title: 'Child', where: 'Work' },
      options: [
        { id: 'restoreParent', label: 'Restore Parent' },
        { id: 'topLevel', label: 'Make Top-Level' },
        { id: 'discard', label: 'Discard' },
      ],
    });
    expect(syncOf(h, id, 'c')?.held).toBe(conflict!.id);
    expect(syncOf(h, id, 'c')?.seed).toEqual({ uid: 'p', ics: parentIcs });
    expect(rowOf(h, id, 'p')).toBeUndefined();
    expect(syncOf(h, id, 'k')?.held).toBeUndefined();
    const record = jest.spyOn(h.center, 'record');
    const update = jest.spyOn(h.center, 'update');
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
    expect(record).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('Make Top-Level sends the create, then its subtask', async () => {
    const { h, id } = await orphan();
    await option(h, id, 'c', 'orphan', 'topLevel');
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new c', 'PUT-new k']);
    expect(serverTask(h, 'c').parentUid).toBeUndefined();
    expect(serverTask(h, 'k').parentUid).toBe('c');
    expect(syncOf(h, id, 'c')?.held).toBeUndefined();
    expect(syncOf(h, id, 'c')?.seed).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('Restore Parent re-creates the parent from the seed (unknown properties back), then the child', async () => {
    const { h, id } = await orphan();
    await option(h, id, 'c', 'orphan', 'restoreParent');
    expect(rowOf(h, id, 'p')?.data.task.title).toBe('Parent');
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new p', 'PUT-new c', 'PUT-new k']);
    expect(object(h, 'p')!.ics).toMatch(/^X-FOO:1\r?$/m);
    expect(serverTask(h, 'p').title).toBe('Parent');
    expect(serverTask(h, 'c').parentUid).toBe('p');
    expect(syncOf(h, id, 'c')?.seed).toBeUndefined();
    expect(syncOf(h, id, 'c')?.held).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('Discard drops the create and moves its subtask up', async () => {
    const { h, id } = await orphan();
    await option(h, id, 'c', 'orphan', 'discard');
    expect(rowOf(h, id, 'c')).toBeUndefined();
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new k']);
    expect(serverTask(h, 'k').parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('the seed survives a restart', async () => {
    const { h, id } = await orphan();
    await h.restart();
    expect(syncOf(h, id, 'c')?.seed?.uid).toBe('p');
    await option(h, id, 'c', 'orphan', 'restoreParent');
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new p', 'PUT-new c', 'PUT-new k']);
    expect(object(h, 'p')!.ics).toMatch(/^X-FOO:1\r?$/m);
  });
});

describe('#18: deleted here, the cloud added children', () => {
  async function deletedWithChild() {
    const { h, id } = await setup(t('d', 'Trip'), t('q', 'Other'));
    remove(h, id, ['d']);
    h.todos.seed('x', todoIcs(t('x', 'Book hotel', { [PARENT]: 'd' })), WORK.url);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    return { h, id };
  }

  it('deleted here while the cloud added children lists them', async () => {
    const { h, id } = await deletedWithChild();
    const conflict = conflictOf(h, id, 'd', 'deletedEdited');
    expect(conflict).toMatchObject({
      object: { type: 'task', key: 'd', title: 'Trip', where: 'Work' },
      options: [
        { id: 'delete', label: 'Delete Anyway' },
        { id: 'keep', label: 'Keep Cloud Version' },
      ],
      detail: { affected: ['Book hotel'], keys: ['x'] },
    });
    expect(syncOf(h, id, 'd')?.held).toBe(conflict!.id);
    expect(object(h, 'd')).toBeDefined();
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
  });

  it('Delete Anyway deletes the new children too', async () => {
    const { h, id } = await deletedWithChild();
    await option(h, id, 'd', 'deletedEdited', 'delete');
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE d.ics', 'DELETE x.ics']);
    expect(object(h, 'd')).toBeUndefined();
    expect(object(h, 'x')).toBeUndefined();
    expect(rowOf(h, id, 'x')).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('Keep shows the task with its new child', async () => {
    const { h, id } = await deletedWithChild();
    await option(h, id, 'd', 'deletedEdited', 'keep');
    expect(rowOf(h, id, 'd')?.data.task.title).toBe('Trip');
    expect(syncOf(h, id, 'd')?.deleted).toBeUndefined();
    expect(rowOf(h, id, 'x')?.data.task.parentUid).toBe('d');
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('another new child is added to the list; one moved away leaves it, and Delete Anyway keeps it', async () => {
    const { h, id } = await deletedWithChild();
    h.todos.seed('y', todoIcs(t('y', 'Pack', { [PARENT]: 'd', 'X-APPLE-SORT-ORDER': '5' })), WORK.url);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflictOf(h, id, 'd', 'deletedEdited')?.detail).toEqual({ affected: ['Book hotel', 'Pack'], keys: ['x', 'y'] });

    setParent(h, id, 'x', 'q');
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT x.ics']);
    expect(conflictOf(h, id, 'd', 'deletedEdited')?.detail).toEqual({ affected: ['Pack'], keys: ['y'] });
    setParent(h, id, 'y', 'q');
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT y.ics']);
    expect(conflictOf(h, id, 'd', 'deletedEdited')?.detail).toBeUndefined();

    await option(h, id, 'd', 'deletedEdited', 'delete');
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE d.ics']);
    expect(serverTask(h, 'x').parentUid).toBe('q');
    expect(serverTask(h, 'y').parentUid).toBe('q');
  });
});

it('#19: needs nothing', async () => {
  const { h, id } = await setup(t('p', 'Parent'));
  h.edit((tx) => void updateTask(tx, id, 'p', { completed: true }, '2026-12-25T10:00:00.000Z'));
  h.todos.seed('x', todoIcs(t('x', 'Kid', { [PARENT]: 'p' })), WORK.url);
  expect(writes((await passCalls(h)).calls)).toEqual(['PUT p.ics']);
  expect(conflicts(h)).toEqual([]);
  expect(serverTask(h, 'p').completed).toBe(true);
  expect(serverTask(h, 'x').completed).toBe(false);
  expect(rowOf(h, id, 'x')?.data.task).toMatchObject({ completed: false, parentUid: 'p' });
  expect(dirty(h, id, 'p')).toBe(false);
});

describe('#20: each side made one of A and B the child of the other', () => {
  async function cycle() {
    const { h, id } = await setup(t('a', 'A'), t('b', 'B'));
    setParent(h, id, 'a', 'b');
    h.todos.tamper(url('b'), (ics) => ics.replace('SUMMARY:B', `SUMMARY:B\r\n${PARENT}:a`));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    return { h, id, cid: conflictId(owner(id), 'a', 'fields') };
  }

  it('a cycle records a fields conflict on parentUid', async () => {
    const { h, id, cid } = await cycle();
    const conflict = conflictOf(h, id, 'a', 'fields');
    expect(conflict).toMatchObject({ object: { type: 'task', key: 'a', title: 'A', where: 'Work' } });
    expect(conflict!.fields).toEqual([expect.objectContaining({ field: 'parentUid', label: 'Parent', type: 'scalar', mine: 'b' })]);
    expect(conflict!.fields![0].cloud ?? '').toBe('');
    expect(conflictOf(h, id, 'b', 'fields')).toBeUndefined();
    expect(syncOf(h, id, 'a')?.held).toBe(cid);
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
  });

  it('`cloud` ends the cycle', async () => {
    const { h, id, cid } = await cycle();
    await h.center.resolve(cid, { kind: 'fields', choices: { parentUid: 'cloud' } });
    expect(rowOf(h, id, 'a')?.data.task.parentUid).toBeUndefined();
    expect(rowOf(h, id, 'b')?.data.task.parentUid).toBe('a');
    expect(syncOf(h, id, 'a')?.held).toBeUndefined();
    expect(dirty(h, id, 'a')).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('`mine` after a restart is sent and not asked again', async () => {
    const { h, id, cid } = await cycle();
    await h.restart();
    await h.center.resolve(cid, { kind: 'fields', choices: { parentUid: 'mine' } });
    expect(syncOf(h, id, 'a')?.acceptedParent).toBe('b');
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT a.ics']);
    expect(serverTask(h, 'a').parentUid).toBe('b');
    expect(syncOf(h, id, 'a')?.held).toBeUndefined();
    expect(syncOf(h, id, 'a')?.acceptedParent).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('refusals and read-only lists', () => {
  it('refused rows record one readOnly conflict per list; Try Again resends; Discard reverts a refused create and moves its children up', async () => {
    const { h, id } = await setup(t('p', 'Parent'), t('m', 'Milk'));
    rename(h, id, 'm', 'Oat milk');
    newTask(h, id, 'n', 'New', { parentUid: 'p' });
    newTask(h, id, 'kid', 'Kid', { parentUid: 'n' });
    const forbidden = (calls: string[]) => (call: string) => (calls.includes(call) ? new HttpError('Forbidden', 403) : false);
    h.todos.failWhen = forbidden(['PUT m.ics', 'PUT-new n']);
    expect(writes((await passCalls(h)).calls).sort()).toEqual(['PUT m.ics', 'PUT-new n']);
    const cid = conflictId(COLLECTIONS, id, 'readOnly');
    const readOnly = () => conflicts(h).filter((c) => c.kind === 'readOnly');
    expect(readOnly()).toEqual([
      expect.objectContaining({
        id: cid,
        owner: COLLECTIONS,
        object: expect.objectContaining({ type: 'list', key: id }),
        options: [
          { id: 'device', label: 'Keep on This iPhone' },
          { id: 'retry', label: 'Try Again' },
          { id: 'discard', label: 'Discard' },
        ],
        detail: expect.objectContaining({ reason: 'refused' }),
      }),
    ]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);

    // Try Again: both go out again; the update lands, the create is refused once more.
    h.todos.failWhen = forbidden(['PUT-new n']);
    await h.center.resolve(cid, { kind: 'option', option: 'retry' });
    expect(syncOf(h, id, 'm')?.refused).toBeUndefined();
    expect(syncOf(h, id, 'm')?.attempts).toBeUndefined();
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT m.ics', 'PUT-new n']);
    expect(serverTask(h, 'm').title).toBe('Oat milk');
    expect(readOnly()).toHaveLength(1);

    // Discard: the refused create goes, its subtask moves up to its parent and is sent.
    h.todos.failWhen = undefined;
    await h.center.resolve(cid, { kind: 'option', option: 'discard' });
    expect(rowOf(h, id, 'n')).toBeUndefined();
    expect(rowOf(h, id, 'kid')?.data.task.parentUid).toBe('p');
    expect(rowOf(h, id, 'm')?.data.task.title).toBe('Oat milk');
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new kid']);
    expect(serverTask(h, 'kid').parentUid).toBe('p');
    expect(conflicts(h)).toEqual([]);
  });

  it('a resolution on a read-only list is refused and the conflict stays', async () => {
    const { h, id, cid } = await overlap();
    tweakListing(h, (info) => (info.url === WORK.url ? { ...info, readOnly: true } : info));
    await h.pass();
    const refused = h.center.resolve(cid, { kind: 'fields', choices: { title: 'cloud' } });
    await expect(refused).rejects.toThrow('This list is read-only.');
    await expect(refused).rejects.toBeInstanceOf(ResolutionRefused);
    expect(h.center.has(cid)).toBe(true);
    expect(syncOf(h, id, 'm')?.held).toBe(cid);
    expect(rowOf(h, id, 'm')?.data.task.title).toBe('buy oat milk');
  });
});

describe('holds of tasks that left their list', () => {
  const move = (h: Harness, from: string, uid: string, to: string) => h.edit((tx) => void moveTasks(tx, from, uid, to));

  it('a resolution for a task now in another list of this backend is refused, and the conflict stays', async () => {
    const { h, id, cid } = await overlap();
    const personal = h.listId('Personal');
    move(h, id, 'm', personal);
    const refused = h.center.resolve(cid, { kind: 'fields', choices: { title: 'cloud' } });
    await expect(refused).rejects.toBeInstanceOf(ResolutionRefused);
    expect(h.center.has(cid)).toBe(true);
    expect(rowOf(h, personal, 'm')?.sync?.held).toBe(cid);
    expect(rowOf(h, personal, 'm')?.data.task.title).toBe('buy oat milk');
  });

  it('a held task moved to another list takes its conflict along; resolving it there applies the choice', async () => {
    const { h, id, cid } = await overlap();
    const personal = h.listId('Personal');
    move(h, id, 'm', personal);
    expect(writes((await passCalls(h)).calls)).toEqual([]); // held: neither moved nor sent
    const moved = conflictOf(h, personal, 'm', 'fields');
    expect(moved).toMatchObject({ owner: owner(personal), object: { key: 'm', where: 'Personal' } });
    expect(h.center.has(cid)).toBe(false);
    expect(rowOf(h, personal, 'm')?.sync?.held).toBe(moved!.id);

    await h.center.resolve(moved!.id, { kind: 'fields', choices: { title: 'cloud' } });
    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE m.ics', 'PUT m.ics']);
    expect(parseTodo(h.todos.objects.get(`${PERSONAL.url}m.ics`)!.ics)!.task.title).toBe('buy soy milk');
    expect(conflicts(h)).toEqual([]);
  });

  it('a conflict whose task left the device (a held delete the cloud deleted too) is dropped', async () => {
    const { h, id } = await setup(t('m', 'Milk'));
    retitle(h, 'm', 'Milk (web)');
    remove(h, id, ['m']);
    await h.pass();
    expect(conflictOf(h, id, 'm', 'deletedEdited')).toBeDefined();
    h.todos.tamperDelete(url('m'));
    expect(await h.pass()).toEqual([]);
    expect(rowOf(h, id, 'm')).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });
});

describe('engine holds', () => {
  it('a hold whose changed conflict cannot be stored again still drops the conflict it held before', async () => {
    const { h, id } = await setup(t('m', 'Milk'));
    const ctx = (h.engine as unknown as { ctx: EngineContext }).ctx;
    const rid = rowOf(h, id, 'm')!.data.id;
    const record = (kind: Conflict['kind'], extra: Partial<Conflict> = {}) => ({
      id: conflictId(owner(id), 'm', kind), owner: owner(id), object: { type: 'task' as const, key: 'm', title: 'Milk', where: 'Work' }, kind, ...extra,
    });
    const first = record('editedDeleted');
    expect(await ctx.hold('tasks', rid, first, () => true)).toBe(true);
    const second = record('fields', { fields: [] });
    jest.spyOn(h.center, 'update').mockRejectedValueOnce(new Error('disk full'));
    const changed = { ...second, fields: [{ field: 'title', label: 'Title', type: 'text' as const, base: 'a', mine: 'b', cloud: 'c' }] };
    expect(await ctx.hold('tasks', rid, second, () => changed)).toBe(true);
    expect(h.center.has(first.id)).toBe(false);
    expect(rowOf(h, id, 'm')?.sync?.held).toBe(second.id);
  });
});
