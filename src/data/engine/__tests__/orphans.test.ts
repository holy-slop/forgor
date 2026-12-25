import { parseTodo, type Task, type TaskRecord } from '../../../model';
import { HttpError, OfflineError } from '../../errors';
import { moveTasks, updateTask } from '../../store/lists';
import type { Row } from '../../store/types';
import { conflictId, ownerKey, type Conflict } from '../../sync/conflicts';
import { todoIcs } from '../../__tests__/helpers/caldav';
import { taskDirty, type TaskSync } from '../types';
import { harness, PERSONAL, WORK, type Harness } from './harness';

/**
 * #17: a task created or moved here under a parent the cloud deleted goes to the top level by
 * itself, like an edit, and is sent (its own subtasks stay under it). A held, moving or refused
 * row changes only once the engine would send it.
 */

type Fields = Record<string, string>;

const t = (uid: string, title: string, extra: Fields = {}): Fields => ({ UID: uid, SUMMARY: title, ...extra });
const url = (uid: string) => `${WORK.url}${uid}.ics`;
const owner = (listId: string) => ({ kind: 'list', id: listId }) as const;

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const writes = (calls: string[]) => calls.filter((c) => /^(PUT|DELETE|MOVE)/.test(c));
const object = (h: Harness, uid: string) => h.todos.objects.get(url(uid));
const serverTask = (h: Harness, uid: string) => parseTodo(object(h, uid)!.ics)!.task;

function rowOf(h: Harness, listId: string, uid: string): Row<TaskRecord> | undefined {
  return [...h.store.getState().tables.tasks.values()].find((r) => r.data.listId === listId && r.data.task.uid === uid);
}
const syncOf = (h: Harness, listId: string, uid: string) => rowOf(h, listId, uid)?.sync as TaskSync | undefined;
const dirty = (h: Harness, listId: string, uid: string) => taskDirty(rowOf(h, listId, uid)!, WORK.url);

async function passCalls(h: Harness): Promise<{ calls: string[]; failures: string[] }> {
  const from = h.todos.calls.length;
  const failures = await h.pass();
  return { calls: h.todos.calls.slice(from), failures };
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 0));
  if (!condition()) throw new Error('Timed out');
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

function setParent(h: Harness, listId: string, uid: string, parentUid: string): void {
  h.edit((tx) => {
    const rid = tx.state().index.taskIdByUid.get(listId)!.get(uid)!;
    const row = tx.get('tasks', rid)!;
    tx.put('tasks', rid, { ...row.data, task: { ...row.data.task, parentUid } });
  });
}

/** The parents the updates of `uid` carried, in order. */
function sentParents(h: Harness, uid: string): (string | undefined)[] {
  const sent: (string | undefined)[] = [];
  const update = h.todos.updateTodo.bind(h.todos);
  h.todos.updateTodo = (obj, ics) => {
    const task = parseTodo(ics)?.task;
    if (task?.uid === uid) sent.push(task.parentUid);
    return update(obj, ics);
  };
  return sent;
}

describe('#17: created or moved here under a parent the cloud deleted', () => {
  /** Child (with a Grandchild) created here under Parent, which the cloud deletes. */
  async function orphan() {
    const { h, id } = await setup(t('p', 'Parent'));
    newTask(h, id, 'c', 'Child', { parentUid: 'p' });
    newTask(h, id, 'k', 'Grandchild', { parentUid: 'c' });
    h.todos.tamperDelete(url('p'));
    return { h, id };
  }

  it('goes to the top level by itself, with no conflict, and is sent; its subtask follows under it', async () => {
    const { h, id } = await orphan();
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new c', 'PUT-new k']);
    expect(conflicts(h)).toEqual([]);
    expect(syncOf(h, id, 'c')?.held).toBeUndefined();
    expect(rowOf(h, id, 'c')?.data.task.parentUid).toBeUndefined();
    expect(rowOf(h, id, 'k')?.data.task.parentUid).toBe('c');
    expect(serverTask(h, 'c').parentUid).toBeUndefined();
    expect(serverTask(h, 'k').parentUid).toBe('c');
    expect(dirty(h, id, 'c')).toBe(false);
    expect(dirty(h, id, 'k')).toBe(false);
  });

  it('a task moved here under a deleted parent goes back to the top level by itself', async () => {
    const { h, id } = await setup(t('p', 'Parent'), t('m', 'Milk'));
    setParent(h, id, 'm', 'p');
    h.todos.tamperDelete(url('p'));
    // Back where the cloud has it: nothing left to send.
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
    expect(rowOf(h, id, 'm')?.data.task.parentUid).toBeUndefined();
    expect(serverTask(h, 'm').parentUid).toBeUndefined();
    expect(dirty(h, id, 'm')).toBe(false);
  });

  it('sync() reads first: the orphan goes to the top level before it is sent', async () => {
    const { h, id } = await setup(t('p', 'Parent'));
    h.goOffline();
    newTask(h, id, 'c', 'Child', { parentUid: 'p' });
    await h.pass();
    h.goOnline();
    h.todos.tamperDelete(url('p'));
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT', 'PUT-new c'], failures: [] });
    expect(serverTask(h, 'c').parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('a task being written when the read finds its parent gone goes to the top level too', async () => {
    const { h, id } = await setup(t('p', 'Parent'));
    newTask(h, id, 'c', 'Child', { parentUid: 'p' });
    h.todos.gate.hold((call) => call === 'PUT-new c');
    h.todos.gate.fail((call) => call === 'PUT-new c', new OfflineError());
    const running = h.pass();
    await waitFor(() => h.todos.calls.includes('PUT-new c'));
    h.todos.tamperDelete(url('p'));
    h.todos.gate.release();
    expect(await running).toEqual(['offline']);
    expect(syncOf(h, id, 'c')?.uncertain).toHaveLength(1);

    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new c']);
    expect(rowOf(h, id, 'c')?.data.task.parentUid).toBeUndefined();
    expect(serverTask(h, 'c').parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(dirty(h, id, 'c')).toBe(false);
  });

  it('Accept Deletion of a parent edited here moves its local subtask create to the top level', async () => {
    const { h, id } = await setup(t('p', 'Parent'));
    h.todos.tamperDelete(url('p'));
    h.edit((tx) => void updateTask(tx, id, 'p', { title: 'Parent!' }));
    newTask(h, id, 'k', 'Kid', { parentUid: 'p' });
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    const cid = conflictId(owner(id), 'p', 'editedDeleted');
    expect(syncOf(h, id, 'p')?.held).toBe(cid);

    await h.center.resolve(cid, { kind: 'option', option: 'accept' });
    expect(rowOf(h, id, 'k')?.data.task.parentUid).toBeUndefined();
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new k']);
    expect(serverTask(h, 'k').parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('a held orphan goes to the top level when its hold is released', async () => {
    const { h, id } = await setup(t('p', 'Parent'), t('m', 'Milk', { URL: 'https://milk.test' }));
    // A URL changed on both sides holds Milk on a fields conflict.
    h.todos.tamper(url('m'), (ics) => ics.replace('URL:https://milk.test', 'URL:https://soy.test'));
    h.edit((tx) => void updateTask(tx, id, 'm', { url: 'https://oat.test' }));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    const cid = conflictId(owner(id), 'm', 'fields');
    expect(syncOf(h, id, 'm')?.held).toBe(cid);

    // Still editable while held: moved under Parent, which the cloud then deletes.
    setParent(h, id, 'm', 'p');
    h.todos.tamperDelete(url('p'));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(rowOf(h, id, 'm')?.data.task.parentUid).toBe('p'); // held: left alone
    expect(syncOf(h, id, 'm')?.held).toBe(cid);

    const sent = sentParents(h, 'm');
    await h.center.resolve(cid, { kind: 'fields', choices: { url: 'mine' } });
    // Moved as the hold ends, before anything is sent: never with the dead parent link.
    expect(rowOf(h, id, 'm')?.data.task.parentUid).toBeUndefined();
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT m.ics']);
    expect(sent).toEqual([undefined]);
    expect(serverTask(h, 'm')).toMatchObject({ url: 'https://oat.test' });
    expect(serverTask(h, 'm').parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(dirty(h, id, 'm')).toBe(false);
  });

  it('a refused orphan keeps its parent; tried again during a pass, it goes to the top level before it is sent', async () => {
    const { h, id } = await setup(t('p', 'Parent'));
    newTask(h, id, 'c', 'Child', { parentUid: 'p' });
    h.todos.failWhen = (call) => (call === 'PUT-new c' ? new HttpError('Forbidden', 403) : false);
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new c']);
    expect(syncOf(h, id, 'c')?.refused).toBeDefined();
    h.todos.failWhen = undefined;
    h.todos.tamperDelete(url('p'));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(rowOf(h, id, 'c')?.data.task.parentUid).toBe('p'); // refused: left alone
    expect(syncOf(h, id, 'c')?.refused).toBeDefined();

    // Try Again between Work's read and its writes (while Personal is read).
    let reports = 0;
    h.todos.gate.hold((call) => call === 'REPORT' && ++reports === 2);
    const running = h.pass({ full: true });
    await waitFor(() => reports === 2);
    await h.center.resolve(conflictId({ kind: 'collections' }, id, 'readOnly'), { kind: 'option', option: 'retry' });
    h.todos.gate.release();
    expect(await running).toEqual([]);
    expect(serverTask(h, 'c').parentUid).toBeUndefined();
    expect(rowOf(h, id, 'c')?.data.task.parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(dirty(h, id, 'c')).toBe(false);
  });

  /** Work's Milk and Personal's tasks on the server, pulled; Milk moved to Personal (its uid there). */
  async function moved(personal: Fields[]) {
    const h = await harness();
    h.todos.seed('milk', todoIcs({ DTSTAMP: '20261201T090000Z', ...t('milk', 'Milk') }), WORK.url);
    for (const fields of personal) h.todos.seed(fields.UID, todoIcs({ DTSTAMP: '20261201T090000Z', ...fields }), PERSONAL.url);
    expect(await h.pass()).toEqual([]);
    const work = h.listId('Work');
    const target = h.listId('Personal');
    let uid = 'milk';
    h.edit((tx) => {
      uid = moveTasks(tx, work, 'milk', target).uid;
    });
    return { h, work, target, uid };
  }
  const inPersonal = (h: Harness, uid: string) => parseTodo(h.todos.objects.get(`${PERSONAL.url}${uid}.ics`)!.ics)!.task;

  it('a moving orphan whose interrupted copy goes out again goes to the top level first', async () => {
    // Personal has a Milk too: the moved one is reminted and created there as a copy.
    const { h, target, uid } = await moved([t('milk', 'Other milk'), t('p', 'Parent')]);
    expect(uid).not.toBe('milk');
    setParent(h, target, uid, 'p');
    h.todos.failNext = (call) => (call === `PUT-new ${uid}` ? new OfflineError() : false);
    expect(await h.pass()).toEqual(['offline']);
    expect(syncOf(h, target, uid)?.remote?.moving).toMatchObject({ list: PERSONAL.url, copy: true });
    h.todos.tamperDelete(`${PERSONAL.url}p.ics`);

    expect(writes((await passCalls(h)).calls)).toEqual([`PUT-new ${uid}`, 'DELETE milk.ics']);
    expect(inPersonal(h, uid).parentUid).toBeUndefined();
    expect(rowOf(h, target, uid)?.data.task.parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(taskDirty(rowOf(h, target, uid)!, PERSONAL.url)).toBe(false);
  });

  it('a moving orphan whose MOVE landed is found by the read and goes to the top level', async () => {
    const { h, target, uid } = await moved([t('p', 'Parent')]);
    expect(uid).toBe('milk');
    setParent(h, target, 'milk', 'p');
    h.todos.failAfter = (call) => call === 'MOVE milk.ics';
    expect(await h.pass()).toEqual(['offline']);
    expect(syncOf(h, target, 'milk')?.remote?.moving).toEqual({ list: PERSONAL.url, href: `${PERSONAL.url}milk.ics` });
    h.todos.tamperDelete(`${PERSONAL.url}p.ics`);

    const sent = sentParents(h, 'milk');
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT milk.ics']);
    expect(sent).toEqual([undefined]);
    expect(inPersonal(h, 'milk').parentUid).toBeUndefined();
    expect(rowOf(h, target, 'milk')?.data.task.parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(taskDirty(rowOf(h, target, 'milk')!, PERSONAL.url)).toBe(false);
  });

  it('a stored orphan conflict from part 3 is deleted at hydrate and its row is released', async () => {
    const { h, id } = await setup(t('p', 'Parent'));
    const parentIcs = object(h, 'p')!.ics;
    newTask(h, id, 'c', 'Child', { parentUid: 'p' });
    h.goOffline();
    await h.pass();
    h.goOnline();
    h.todos.tamperDelete(url('p'));
    // What part 3 stored: an orphan conflict, the row held on it with its parent's text as a seed.
    const cid = `${ownerKey(owner(id))}|c|orphan`;
    await h.records.batch([{
      key: `conflict/${cid}`,
      value: {
        id: cid, owner: owner(id), object: { type: 'task', key: 'c', title: 'Child', where: 'Work' }, kind: 'orphan',
        options: [{ id: 'topLevel', label: 'Make Top-Level' }, { id: 'discard', label: 'Discard' }], detectedAt: '2026-12-24T10:00:00.000Z',
      },
    }]);
    const rid = [...h.store.getState().tables.tasks].find(([, row]) => row.data.task.uid === 'c')![0];
    h.store.transact((tx) => {
      const sync = tx.raw('tasks', rid)!.sync ?? { backend: 'demo' };
      tx.setSync('tasks', rid, { ...sync, held: cid, seed: { uid: 'p', ics: parentIcs } } as TaskSync);
    }, { source: 'sync' });

    await h.restart();
    expect(conflicts(h)).toEqual([]);
    expect(await h.records.get(`conflict/${cid}`)).toBeUndefined();

    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new c']);
    expect(syncOf(h, id, 'c')?.held).toBeUndefined();
    expect((syncOf(h, id, 'c') as { seed?: unknown } | undefined)?.seed).toBeUndefined(); // gone with the write
    expect(rowOf(h, id, 'c')?.data.task.parentUid).toBeUndefined();
    expect(serverTask(h, 'c').parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(dirty(h, id, 'c')).toBe(false);
  });
});
