import { parseTodo, type Card, type Column, type Comment, type Label, type TaskRecord } from '../../../model';
import { HttpError } from '../../errors';
import {
  addComment, createBoard, createCard, createColumn, createLabel, editComment, setBoardLocation, updateCard,
} from '../../store/boards';
import { createList, deleteList, deleteTasks, moveTasks, setListLocation, updateTask } from '../../store/lists';
import type { Row } from '../../store/types';
import { conflictId, type Conflict } from '../../sync/conflicts';
import { todoIcs } from '../../__tests__/helpers/caldav';
import type { BoardSync, CommentSync, ListSync, TaskSync } from '../types';
import { BACKEND, boardRow, harness, PERSONAL, WORK, type Harness } from './harness';

/**
 * Changing a list's or board's location (docs/conflicts.md #55): device → backend creates the
 * container and pushes its rows as creates; backend → device pulls and merges once, then deletes
 * the container on the server and keeps it on the device, unless the cloud changed it since that
 * pull (#55). A task moved across locations is a create on the target and a delete at its source.
 */

type Fields = Record<string, string>;

const COLLECTIONS = { kind: 'collections' } as const;
const BOARDS = { kind: 'boards' } as const;
const NOW = '2026-12-25T10:00:00.000Z';
const t = (uid: string, title: string, extra: Fields = {}): Fields => ({ UID: uid, SUMMARY: title, ...extra });
const under = (parent: string) => ({ 'RELATED-TO;RELTYPE=PARENT': parent });

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const option = (option: string) => ({ kind: 'option' as const, option });
const writes = (calls: string[]) => calls.filter((c) => /^(PUT|DELETE|MOVE|MKCALENDAR|PROPPATCH)/.test(c));
const serverUids = (h: Harness, list: string) =>
  [...h.todos.objects].filter(([url]) => url.startsWith(list) && !url.slice(list.length).includes('/')).map(([, o]) => parseTodo(o.ics)!.task.uid).sort();
const listed = async (h: Harness) => (await h.lists.listTaskLists()).map((info) => info.url);
const listRow = (h: Harness, id: string) => h.store.getState().tables.lists.get(id);
const tasksIn = (h: Harness, listId: string): Row<TaskRecord>[] =>
  [...h.store.getState().tables.tasks.values()].filter((r) => r.data.listId === listId && !r.sync?.deleted);
const rowOf = (h: Harness, listId: string, uid: string) => tasksIn(h, listId).find((r) => r.data.task.uid === uid);
const rowsWithUid = (h: Harness, uid: string) => [...h.store.getState().tables.tasks.values()].filter((r) => r.data.task.uid === uid);

async function passCalls(h: Harness, options?: { full?: boolean }): Promise<{ calls: string[]; failures: string[] }> {
  const from = h.todos.calls.length;
  const failures = await h.pass(options);
  return { calls: h.todos.calls.slice(from), failures };
}

/** The server's lists with these tasks, pulled by a first pass. */
async function setup(work: Fields[], personal: Fields[] = []) {
  const h = await harness({ lists: [WORK, PERSONAL] });
  for (const fields of work) h.todos.seed(fields.UID, todoIcs({ DTSTAMP: '20261201T090000Z', ...fields }), WORK.url);
  for (const fields of personal) h.todos.seed(fields.UID, todoIcs({ DTSTAMP: '20261201T090000Z', ...fields }), PERSONAL.url);
  expect(await h.pass()).toEqual([]);
  return { h, work: h.listId('Work'), personal: h.listId('Personal') };
}

/** Calls `change` right before the n-th list listing the device asks for from now on (1: the next). */
function beforeListing(h: Harness, n: number, change: () => void): void {
  const original = h.lists.listTaskLists.bind(h.lists);
  let count = 0;
  h.lists.listTaskLists = async () => {
    if (++count === n) change();
    return original();
  };
}

const keepOn = (label: string) => ({ id: 'keep', label: `Keep It on ${label}` });
const DELETE_ANYWAY = { id: 'delete', label: 'Delete Anyway' };
const REFUSED_OPTIONS = [
  { id: 'device', label: 'Keep on This iPhone' }, { id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard My Change' },
];

describe('a list moved to the backend', () => {
  it('moving a device list to the backend creates it with its tasks', async () => {
    const h = await harness({ lists: [WORK] });
    expect(await h.pass()).toEqual([]);
    let id = '';
    h.edit((tx) => {
      id = createList(tx, { name: 'Groceries', color: '#FF9500' });
      for (const [uid, title, parent] of [['milk', 'Milk'], ['oat', 'Oat', 'milk'], ['bread', 'Bread']] as const) {
        const rid = tx.newId();
        tx.put('tasks', rid, { id: rid, listId: id, task: { uid, title, tags: [], completed: false, sortOrder: 1, ...(parent ? { parentUid: parent } : {}) } });
      }
    });
    expect((await passCalls(h)).calls.filter((c) => c.startsWith('MKCALENDAR'))).toEqual([]);

    h.edit((tx) => setListLocation(tx, id, BACKEND));
    expect(listRow(h, id)?.sync).toEqual({ backend: BACKEND });
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls).map((c) => c.replace(/^MKCALENDAR groceries.*$/, 'MKCALENDAR groceries'))).toEqual(['MKCALENDAR groceries', 'PUT-new milk', 'PUT-new bread', 'PUT-new oat']);
    const href = (listRow(h, id)?.sync as ListSync).remote!.href;
    expect(await listed(h)).toContain(href);
    expect(serverUids(h, href)).toEqual(['bread', 'milk', 'oat']);
    expect(parseTodo(h.todos.objects.get(`${href}oat.ics`)!.ics)!.task.parentUid).toBe('milk');
    for (const row of tasksIn(h, id)) expect((row.sync as TaskSync).remote?.etag).toBeDefined();
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('a list moved to the device', () => {
  it('moving to the device pulls unseen cloud edits before deleting (Review Focus 2)', async () => {
    const { h, work } = await setup([t('milk', 'Milk'), t('eggs', 'Eggs')]);
    const origin = (rowOf(h, work, 'milk')!.origin as { ics: string }).ics;
    h.goOffline();
    h.edit((tx) => setListLocation(tx, work, null));
    // Cloud edits nobody here has seen yet.
    h.cloudEdit('Work', 'Milk', (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Oat milk'));
    h.todos.seed('bread', todoIcs({ UID: 'bread', SUMMARY: 'Bread', DTSTAMP: '20261201T090000Z' }), WORK.url);
    expect(await h.pass()).toEqual(['offline']);
    expect(listRow(h, work)?.sync?.relocating).toEqual({ from: BACKEND, to: null });

    h.goOnline();
    expect(await listed(h)).toContain(WORK.url);
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    // Pulled, then deleted on the server: nothing else is written.
    expect(calls.indexOf('REPORT')).toBeLessThan(calls.indexOf('DELETE work/'));
    expect(writes(calls)).toEqual(['DELETE work/']);
    expect(await listed(h)).not.toContain(WORK.url);
    // The list stays on the device, with the cloud's edits merged and no sync left.
    expect(listRow(h, work)?.sync).toBeUndefined();
    expect(listRow(h, work)?.data.name).toBe('Work');
    expect(tasksIn(h, work).map((r) => r.data.task.title).sort()).toEqual(['Bread', 'Eggs', 'Oat milk']);
    for (const row of tasksIn(h, work)) expect(row.sync).toBeUndefined();
    // Data Forgor doesn't edit stays with each row (`origin`): the latest server copy.
    expect((rowOf(h, work, 'milk')!.origin as { ics: string }).ics).not.toBe(origin);
    expect((rowOf(h, work, 'milk')!.origin as { ics: string }).ics).toContain('Oat milk');
    expect(conflicts(h)).toEqual([]);
    expect(h.removed).toEqual([]);
    // Nothing more goes to the server for it.
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
  });

  it('a cloud change after the pull asks #55; Keep It keeps the list synced', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    // The pass's own listing is the first; its check right before the delete is the second.
    beforeListing(h, 2, () => h.cloudEdit('Work', 'Milk', (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Oat milk')));
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls)).toEqual([]);
    expect(await listed(h)).toContain(WORK.url);
    const cid = conflictId(COLLECTIONS, work, 'containerDeleteChanged');
    const conflict = conflicts(h).find((c) => c.id === cid);
    expect(conflict).toEqual(expect.objectContaining({
      kind: 'containerDeleteChanged', options: [DELETE_ANYWAY, keepOn('Demo Server')],
      object: { type: 'list', key: work, title: 'Work', where: 'Lists' }, detail: { reason: 'relocating' },
    }));
    expect(listRow(h, work)?.sync?.held).toBe(cid);

    // Until it is decided the list stays synced: the next pass merges the change and deletes nothing.
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(rowOf(h, work, 'milk')?.data.task.title).toBe('Oat milk');
    expect(conflicts(h).map((c) => c.id)).toEqual([cid]);

    await h.center.resolve(cid, option('keep'));
    expect(listRow(h, work)?.sync?.relocating).toBeUndefined();
    expect(listRow(h, work)?.sync?.held).toBeUndefined();
    h.edit((tx) => void updateTask(tx, work, 'milk', { title: 'Soy milk' }));
    const after = await passCalls(h);
    expect(after.failures).toEqual([]);
    expect(writes(after.calls)).toEqual(['PUT milk.ics']);
    expect(await listed(h)).toContain(WORK.url);
    expect(parseTodo(h.todos.objects.get(`${WORK.url}milk.ics`)!.ics)!.task.title).toBe('Soy milk');
    expect((listRow(h, work)?.sync as ListSync).remote?.href).toBe(WORK.url);
    expect(conflicts(h)).toEqual([]);
  });

  it('Delete Anyway on #55 deletes the list on the server and keeps it here with the cloud change merged', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    beforeListing(h, 2, () => h.cloudEdit('Work', 'Milk', (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Oat milk')));
    await h.pass();
    const cid = conflictId(COLLECTIONS, work, 'containerDeleteChanged');
    await h.center.resolve(cid, option('delete'));
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls)).toEqual(['DELETE work/']);
    expect(calls.indexOf('REPORT')).toBeLessThan(calls.indexOf('DELETE work/'));
    expect(await listed(h)).not.toContain(WORK.url);
    expect(listRow(h, work)?.sync).toBeUndefined();
    expect(tasksIn(h, work).map((r) => r.data.task.title)).toEqual(['Oat milk']);
    expect(conflicts(h)).toEqual([]);
  });

  it('a cloud change between two passes of a move that could not finish asks #55', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    h.todos.failNext = (call) => (call === 'DELETE work/' ? new HttpError('Server error (HTTP 503)', 503) : false);
    expect(await h.pass()).toEqual([]);
    expect(await listed(h)).toContain(WORK.url);
    h.cloudEdit('Work', 'Milk', (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Oat milk'));
    const { calls } = await passCalls(h);
    expect(writes(calls)).toEqual([]);
    expect(rowOf(h, work, 'milk')?.data.task.title).toBe('Oat milk');
    expect(conflicts(h).map((c) => c.id)).toEqual([conflictId(COLLECTIONS, work, 'containerDeleteChanged')]);
  });

  it('moving to the device offline waits and goes when online', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.goOffline();
    h.edit((tx) => setListLocation(tx, work, null));
    // The list stays usable meanwhile.
    h.edit((tx) => void updateTask(tx, work, 'milk', { title: 'Oat milk' }));
    expect(await h.pass()).toEqual(['offline']);
    expect(await h.pass()).toEqual(['offline']);
    expect(listRow(h, work)?.sync?.relocating).toBeDefined();

    h.goOnline();
    expect(await listed(h)).toContain(WORK.url);
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    // Its unsent edit isn't sent: it stays on the device with the list.
    expect(writes(calls)).toEqual(['DELETE work/']);
    expect(await listed(h)).not.toContain(WORK.url);
    expect(listRow(h, work)?.sync).toBeUndefined();
    expect(tasksIn(h, work).map((r) => r.data.task.title)).toEqual(['Oat milk']);
    expect(conflicts(h)).toEqual([]);
  });

  it('a list whose create was never sent just becomes a device list', async () => {
    const h = await harness({ lists: [WORK] });
    expect(await h.pass()).toEqual([]);
    let id = '';
    h.goOffline();
    h.edit((tx) => void (id = createList(tx, { name: 'New', color: '' }, BACKEND)));
    expect(await h.pass()).toEqual(['offline']);
    h.edit((tx) => setListLocation(tx, id, null));
    h.goOnline();
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(listRow(h, id)?.sync).toBeUndefined();
    expect(listRow(h, id)?.data.name).toBe('New');
  });

  it('moving it back to the backend before the pass cancels the move', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    h.edit((tx) => setListLocation(tx, work, BACKEND));
    expect(listRow(h, work)?.sync?.relocating).toBeUndefined();
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(await listed(h)).toContain(WORK.url);
  });

  it('a list deleted in the cloud while it moves to the device stays here', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    await h.lists.deleteList(WORK.url);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(listRow(h, work)?.sync).toBeUndefined();
    expect(tasksIn(h, work).map((r) => r.data.task.title)).toEqual(['Milk']);
    expect(h.removed).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a held task waits: the list moves once its conflict is resolved', async () => {
    const link = (name: string) => `https://${name}.test`;
    const { h, work } = await setup([t('milk', 'Milk', { URL: link('a') })]);
    h.edit((tx) => void updateTask(tx, work, 'milk', { url: link('mine') }));
    h.goOffline();
    h.edit((tx) => setListLocation(tx, work, null));
    h.todos.tamper(`${WORK.url}milk.ics`, (ics) => ics.replace(/^URL[;:].*$/m, `URL:${link('cloud')}`));
    h.goOnline();
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    const cid = conflictId({ kind: 'list', id: work }, 'milk', 'fields');
    expect(conflicts(h).map((c) => c.id)).toEqual([cid]);
    expect(await listed(h)).toContain(WORK.url);

    await h.center.resolve(cid, { kind: 'fields', choices: { url: 'cloud' } });
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE work/']);
    expect(rowOf(h, work, 'milk')?.data.task.url).toBe(link('cloud'));
    expect(rowOf(h, work, 'milk')?.sync).toBeUndefined();
  });

  it('a refused move-to-device delete offers Keep on This iPhone, Try Again and Discard My Change', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    h.edit((tx) => void updateTask(tx, work, 'milk', { title: 'Oat milk' }));
    h.todos.failNext = (call) => (call === 'DELETE work/' ? new HttpError('Forbidden (HTTP 403)', 403) : false);
    expect(await h.pass()).toEqual([]);
    expect(await listed(h)).toContain(WORK.url);
    const cid = conflictId(COLLECTIONS, work, 'readOnly');
    expect(conflicts(h).find((c) => c.id === cid)).toEqual(expect.objectContaining({
      kind: 'readOnly', options: REFUSED_OPTIONS, detail: expect.objectContaining({ reason: 'relocating' }),
      object: expect.objectContaining({ type: 'list', key: work, title: 'Work' }),
    }));
    expect(h.notices).toEqual([]);
    // It waits for the answer: nothing is sent meanwhile.
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(listRow(h, work)?.sync?.relocating).toBeDefined();

    // Try Again sends the delete again.
    await h.center.resolve(cid, option('retry'));
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE work/']);
    expect(await listed(h)).not.toContain(WORK.url);
    expect(listRow(h, work)?.sync).toBeUndefined();
    expect(tasksIn(h, work).map((r) => r.data.task.title)).toEqual(['Oat milk']);
    expect(conflicts(h)).toEqual([]);
  });

  it('Discard My Change on a refused move keeps the list synced and sends what waited', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    h.edit((tx) => void updateTask(tx, work, 'milk', { title: 'Oat milk' }));
    h.todos.failNext = (call) => (call === 'DELETE work/' ? new HttpError('Forbidden (HTTP 403)', 403) : false);
    await h.pass();
    await h.center.resolve(conflictId(COLLECTIONS, work, 'readOnly'), option('discard'));
    expect(listRow(h, work)?.sync?.relocating).toBeUndefined();
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT milk.ics']);
    expect(parseTodo(h.todos.objects.get(`${WORK.url}milk.ics`)!.ics)!.task.title).toBe('Oat milk');
    expect((listRow(h, work)?.sync as ListSync).remote?.href).toBe(WORK.url);
    expect(conflicts(h)).toEqual([]);
  });

  it('Keep on This iPhone on a refused move keeps a device copy and leaves the server\'s', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    h.todos.failNext = (call) => (call === 'DELETE work/' ? new HttpError('Forbidden (HTTP 403)', 403) : false);
    await h.pass();
    await h.center.resolve(conflictId(COLLECTIONS, work, 'readOnly'), option('device'));
    expect(listRow(h, work)?.sync).toBeUndefined();
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(await listed(h)).toContain(WORK.url);
    expect(tasksIn(h, work).map((r) => r.data.task.title)).toEqual(['Milk']);
    expect(conflicts(h)).toEqual([]);
  });

  it('a move to the device that keeps failing ends on the same conflict', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    h.todos.failWhen = (call) => (call === 'DELETE work/' ? new HttpError('Server error (HTTP 503)', 503) : false);
    for (let i = 0; i < 5; i++) await h.pass();
    expect(h.todos.calls.filter((c) => c === 'DELETE work/')).toHaveLength(5);
    expect(conflicts(h).find((c) => c.id === conflictId(COLLECTIONS, work, 'readOnly'))?.options).toEqual(REFUSED_OPTIONS);
    await h.pass();
    expect(h.todos.calls.filter((c) => c === 'DELETE work/')).toHaveLength(5);
  });

  it('Delete Anyway waits when the pull fails, then deletes after a good pull with the cloud change merged', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    beforeListing(h, 2, () => h.cloudEdit('Work', 'Milk', (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Oat milk')));
    await h.pass();
    await h.center.resolve(conflictId(COLLECTIONS, work, 'containerDeleteChanged'), option('delete'));
    h.todos.failNext = (call) => (call === 'REPORT' ? new HttpError('Server error (HTTP 503)', 503) : false);
    const failed = await passCalls(h);
    expect(failed.calls).toContain('REPORT');
    expect(writes(failed.calls)).toEqual([]);
    expect(await listed(h)).toContain(WORK.url);
    expect(rowOf(h, work, 'milk')?.data.task.title).toBe('Milk');

    const { calls } = await passCalls(h);
    expect(writes(calls)).toEqual(['DELETE work/']);
    expect(calls.indexOf('REPORT')).toBeLessThan(calls.indexOf('DELETE work/'));
    expect(listRow(h, work)?.sync).toBeUndefined();
    expect(tasksIn(h, work).map((r) => r.data.task.title)).toEqual(['Oat milk']);
    expect(conflicts(h)).toEqual([]);
  });

  it('a list deleted here while its server delete was out is purged', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    let done = false;
    h.todos.failNext = (call) => {
      if (call === 'DELETE work/' && !done) {
        done = true;
        h.edit((tx) => deleteList(tx, work));
      }
      return false;
    };
    expect(await h.pass()).toEqual([]);
    expect(listRow(h, work)).toBeUndefined();
    expect(tasksIn(h, work)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a list moved back to the account while its server delete was out is created there again', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    let done = false;
    h.todos.failNext = (call) => {
      if (call === 'DELETE work/' && !done) {
        done = true;
        h.edit((tx) => setListLocation(tx, work, BACKEND));
      }
      return false;
    };
    expect(await h.pass()).toEqual([]);
    expect(listRow(h, work)?.sync).toEqual({ backend: BACKEND });
    const { calls } = await passCalls(h);
    expect(writes(calls).map((c) => c.replace(/^MKCALENDAR work.*$/, 'MKCALENDAR work'))).toEqual(['MKCALENDAR work', 'PUT-new milk']);
    expect(tasksIn(h, work).map((r) => r.data.task.title)).toEqual(['Milk']);
    expect(conflicts(h)).toEqual([]);
  });

  it('a list moved back after its server delete landed with the answer lost is created there again with its reminders', async () => {
    const { h, work } = await setup([t('milk', 'Milk'), t('eggs', 'Eggs')]);
    h.edit((tx) => setListLocation(tx, work, null));
    h.todos.failAfter = (call) => (call === 'DELETE work/' ? new TypeError('Network request failed') : false);
    expect(await h.pass()).toEqual(['offline']);
    expect(await listed(h)).not.toContain(WORK.url);
    // The delete was stamped before it went out.
    expect(listRow(h, work)?.sync?.relocating).toMatchObject({ sent: true });

    h.edit((tx) => setListLocation(tx, work, BACKEND));
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls).filter((c) => c.startsWith('MKCALENDAR'))).toHaveLength(1);
    const sync = listRow(h, work)?.sync as ListSync;
    expect(sync.relocating).toBeUndefined();
    expect(await listed(h)).toContain(sync.remote!.href);
    expect(serverUids(h, sync.remote!.href)).toEqual(['eggs', 'milk']);
    expect(tasksIn(h, work).map((r) => r.data.task.title).sort()).toEqual(['Eggs', 'Milk']);
    expect(conflicts(h)).toEqual([]);
    expect(h.removed).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a list moved back and then to the device again after a lost delete stays on the device', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    h.todos.failAfter = (call) => (call === 'DELETE work/' ? new TypeError('Network request failed') : false);
    expect(await h.pass()).toEqual(['offline']);
    h.edit((tx) => setListLocation(tx, work, BACKEND));
    expect(listRow(h, work)?.sync?.relocating).toEqual({ from: BACKEND, to: null, sent: true, back: true });
    h.edit((tx) => setListLocation(tx, work, null));
    expect(listRow(h, work)?.sync?.relocating).toEqual({ from: BACKEND, to: null, sent: true });
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls)).toEqual([]);
    expect(listRow(h, work)?.sync).toBeUndefined();
    expect(tasksIn(h, work).map((r) => r.data.task.title)).toEqual(['Milk']);
    expect(conflicts(h)).toEqual([]);
  });

  it('Discard My Change on a move refused after a fifth failure that landed creates the list there again', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    // Four server errors before the delete is served, then a fifth whose delete went through.
    let tries = 0;
    const unavailable = () => new HttpError('Server error (HTTP 503)', 503);
    h.todos.failWhen = (call) => (call === 'DELETE work/' && ++tries < 5 ? unavailable() : false);
    h.todos.failAfter = (call) => (call === 'DELETE work/' ? unavailable() : false);
    for (let i = 0; i < 5; i++) await h.pass();
    expect(tries).toBe(5);
    expect(await listed(h)).not.toContain(WORK.url);
    const cid = conflictId(COLLECTIONS, work, 'readOnly');
    expect(conflicts(h).map((c) => c.id)).toContain(cid);
    await h.center.resolve(cid, option('discard'));
    expect(listRow(h, work)?.sync?.relocating).toEqual({ from: BACKEND, to: null, sent: true, back: true });

    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls).filter((c) => c.startsWith('MKCALENDAR'))).toHaveLength(1);
    const sync = listRow(h, work)?.sync as ListSync;
    expect(sync.relocating).toBeUndefined();
    expect(serverUids(h, sync.remote!.href)).toEqual(['milk']);
    expect(conflicts(h)).toEqual([]);
  });

  it('a list whose lost delete landed stays on the device when it was not moved back', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    h.todos.failAfter = (call) => (call === 'DELETE work/' ? new TypeError('Network request failed') : false);
    expect(await h.pass()).toEqual(['offline']);
    expect(await h.pass()).toEqual([]);
    expect(listRow(h, work)?.sync).toBeUndefined();
    expect(tasksIn(h, work).map((r) => r.data.task.title)).toEqual(['Milk']);
    expect(conflicts(h)).toEqual([]);
  });

  it('a list moved back after a server delete that never landed keeps syncing: no second copy', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    h.todos.failNext = (call) => (call === 'DELETE work/' ? new TypeError('Network request failed') : false);
    expect(await h.pass()).toEqual(['offline']);
    expect(await listed(h)).toContain(WORK.url);

    h.edit((tx) => setListLocation(tx, work, BACKEND));
    h.edit((tx) => void updateTask(tx, work, 'milk', { title: 'Oat milk' }));
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls)).toEqual(['PUT milk.ics']);
    expect(listRow(h, work)?.sync).toMatchObject({ backend: BACKEND, remote: { href: WORK.url } });
    expect(listRow(h, work)?.sync?.relocating).toBeUndefined();
    expect(await listed(h)).toEqual([WORK.url, PERSONAL.url]);
    expect([...h.store.getState().tables.lists.values()].filter((r) => r.data.name === 'Work')).toHaveLength(1);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('tasks moved across locations', () => {
  it('a task moved from a synced list to a device list is deleted at the source', async () => {
    const { h, work } = await setup([t('milk', 'Milk'), t('oat', 'Oat', under('milk')), t('eggs', 'Eggs')]);
    const origin = rowOf(h, work, 'milk')!.origin;
    let device = '';
    h.edit((tx) => void (device = createList(tx, { name: 'On the device', color: '' })));
    h.edit((tx) => void moveTasks(tx, work, 'milk', device));
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls).sort()).toEqual(['DELETE milk.ics', 'DELETE oat.ics']);
    expect(serverUids(h, WORK.url)).toEqual(['eggs']);
    for (const uid of ['milk', 'oat']) {
      expect(rowsWithUid(h, uid)).toHaveLength(1);
      expect(rowOf(h, device, uid)?.sync).toBeUndefined();
    }
    expect(rowOf(h, device, 'milk')?.origin).toEqual(origin);
    expect(rowOf(h, device, 'oat')?.data.task.parentUid).toBe('milk');
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a task moved into a list that is moving to the device leaves its source too', async () => {
    const { h, work, personal } = await setup([t('milk', 'Milk')], [t('eggs', 'Eggs')]);
    h.goOffline();
    h.edit((tx) => void moveTasks(tx, work, 'milk', personal));
    h.edit((tx) => setListLocation(tx, personal, null));
    expect(await h.pass()).toEqual(['offline']);
    h.goOnline();
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls).sort()).toEqual(['DELETE milk.ics', 'DELETE personal/']);
    expect(serverUids(h, WORK.url)).toEqual([]);
    expect(tasksIn(h, personal).map((r) => r.data.task.title).sort()).toEqual(['Eggs', 'Milk']);
    expect(rowsWithUid(h, 'milk')).toHaveLength(1);
    expect(conflicts(h)).toEqual([]);
  });

  it('a list moving to the device waits for a task moved out of it to another list', async () => {
    const { h, work, personal } = await setup([t('milk', 'Milk')]);
    h.goOffline();
    h.edit((tx) => void moveTasks(tx, work, 'milk', personal));
    h.edit((tx) => setListLocation(tx, work, null));
    h.goOnline();
    // The move goes first; the list, pulled again once it is out, moves with the next pass.
    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE milk.ics', 'PUT milk.ics']);
    expect(await listed(h)).toContain(WORK.url);
    expect(h.engine.stalled()).toBe(true);
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE work/']);
    expect(serverUids(h, PERSONAL.url)).toEqual(['milk']);
    expect(conflicts(h)).toEqual([]);
    expect(rowOf(h, personal, 'milk')?.sync).toBeDefined();
  });

  it('a restored row whose source list is gone becomes a create in its list, never purged (#23 carried)', async () => {
    const { h, work, personal } = await setup([t('p', 'Parent'), t('c', 'Child', under('p'))]);
    h.goOffline();
    h.edit((tx) => void moveTasks(tx, work, 'p', personal));
    h.edit((tx) => deleteList(tx, personal));
    h.edit((tx) => deleteList(tx, work));
    h.goOnline();
    // Work goes; Personal's delete is refused, and Discard My Change brings it back with p and c.
    h.todos.failNext = (call) => (call === 'DELETE personal/' ? new HttpError('Forbidden (HTTP 403)', 403) : false);
    expect(await h.pass()).toEqual([]);
    expect(await listed(h)).not.toContain(WORK.url);
    const cid = conflictId(COLLECTIONS, personal, 'readOnly');
    expect(conflicts(h).map((c) => c.id)).toContain(cid);
    await h.center.resolve(cid, option('discard'));
    expect(rowOf(h, personal, 'c')).toBeDefined();

    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls)).toEqual(['PUT-new p', 'PUT-new c']);
    expect(serverUids(h, PERSONAL.url)).toEqual(['c', 'p']);
    expect(parseTodo(h.todos.objects.get(`${PERSONAL.url}c.ics`)!.ics)!.task.parentUid).toBe('p');
    expect(rowsWithUid(h, 'p')).toHaveLength(1);
    expect(rowsWithUid(h, 'c')).toHaveLength(1);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('boards changing location', () => {
  const rows = <T>(table: ReadonlyMap<string, Row<T>>, test: (data: T) => boolean) => [...table.values()].filter((r) => test(r.data));
  const deckWrites = (h: Harness, from: number) => h.deck.calls.slice(from).filter((call) => !call.startsWith('GET'));

  it('moving a device board to the backend creates its columns, tags, cards and comments', async () => {
    const h = await harness({ deck: true });
    expect(await h.pass()).toEqual([]);
    let board = '';
    let card = '';
    h.edit((tx) => {
      board = createBoard(tx, { title: 'Trip', color: '#FF9500' });
      const column = createColumn(tx, board, 'To do');
      const label = createLabel(tx, board, 'Urgent', '#FF0000');
      card = createCard(tx, column, 'Book hotel', { description: 'Near the station' }, NOW);
      updateCard(tx, card, { labelIds: [label] });
      addComment(tx, card, 'First', '2026-12-25T09:00:00.000Z');
      addComment(tx, card, 'Second', '2026-12-25T09:30:00.000Z');
    });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(deckWrites(h, from)).toEqual([]);

    h.edit((tx) => setBoardLocation(tx, board, BACKEND));
    expect(boardRow(h, board)?.sync).toEqual({ backend: BACKEND });
    expect(await h.pass()).toEqual([]);
    const remote = boardRow(h, board)!.sync!.remote!.id;
    const stacks = await h.deckCloud.listStacks(remote);
    expect(stacks.map((s) => s.title)).toEqual(['To do']);
    expect(stacks[0].cards.map((c) => [c.title, c.description, c.labels.map((l) => l.title)])).toEqual([['Book hotel', 'Near the station', ['Urgent']]]);
    const cardRef = { boardId: remote, stackId: stacks[0].id, cardId: stacks[0].cards[0].id };
    // Reposted in their order, one POST each.
    expect((await h.deckCloud.listComments(cardRef)).map((c) => c.message).reverse()).toEqual(['First', 'Second']);
    const posts = h.deck.calls.slice(from).filter((call) => call.startsWith('POST ocs:'));
    expect(posts).toHaveLength(2);
    for (const row of rows(h.store.getState().tables.comments, (c: Comment) => c.cardId === card)) {
      expect((row.sync as CommentSync).remote).toBeDefined();
    }
    const after = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(deckWrites(h, after)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('moving a board to the device deletes it on the server; its contents stay, others\' comments read-only', async () => {
    const h = await harness({ deck: true });
    const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9', labels: [{ title: 'Red', color: 'FF0000' }] });
    const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
    const draft = h.deck.addCard(todo, { title: 'Draft' });
    h.deck.addComment(draft, { message: 'Mine' });
    h.deck.addComment(draft, { message: 'Theirs', actorId: 'alice', actorDisplayName: 'Alice' });
    expect(await h.pass()).toEqual([]);
    const id = h.boardId('Plans');
    const tables = () => h.store.getState().tables;
    const cardId = rows(tables().cards, (c: Card) => c.boardId === id)[0].data.id;
    // The comments are read once the card is watched (an open card).
    const off = h.engine.watch(cardId);
    expect(await h.pass()).toEqual([]);
    off();
    expect(rows(tables().comments, (c: Comment) => c.cardId === cardId)).toHaveLength(2);

    h.edit((tx) => setBoardLocation(tx, id, null));
    expect((boardRow(h, id)?.sync as BoardSync).relocating).toEqual({ from: BACKEND, to: null });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(deckWrites(h, from)).toEqual([`DELETE /boards/${remote}`]);
    expect(h.deck.board(remote)?.deletedAt).toBeTruthy();
    expect(boardRow(h, id)?.sync).toBeUndefined();
    expect(boardRow(h, id)?.data).toEqual(expect.objectContaining({ title: 'Plans', archived: false, canEdit: true, canManage: true }));
    for (const table of ['columns', 'labels', 'cards'] as const) {
      const contents = rows(tables()[table] as ReadonlyMap<string, Row<Column | Label | Card>>, (r) => r.boardId === id);
      expect(contents).toHaveLength(1);
      expect(contents[0].sync).toBeUndefined();
      expect(contents[0].origin).toBeDefined();
    }
    const comments = rows(tables().comments, (c: Comment) => c.cardId === cardId);
    expect(comments.map((r) => [r.data.message, r.data.mine, r.sync]).sort()).toEqual([['Mine', true, undefined], ['Theirs', false, undefined]]);
    // Someone else's comment stays read-only on the device; mine stays editable.
    const theirs = comments.find((r) => r.data.message === 'Theirs')!.data.id;
    const mine = comments.find((r) => r.data.message === 'Mine')!.data.id;
    h.edit((tx) => {
      editComment(tx, theirs, 'Changed');
      editComment(tx, mine, 'Mine, edited');
    });
    expect(tables().comments.get(theirs)?.data.message).toBe('Theirs');
    expect(tables().comments.get(mine)?.data.message).toBe('Mine, edited');
    expect(conflicts(h)).toEqual([]);
    expect(h.removedBoards).toEqual([]);
  });

  it('a board changed in the cloud after the pull asks #55; Keep It keeps it synced', async () => {
    const h = await harness({ deck: true });
    const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
    const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
    h.deck.addCard(todo, { title: 'Draft' });
    expect(await h.pass()).toEqual([]);
    const id = h.boardId('Plans');
    h.edit((tx) => setBoardLocation(tx, id, null));
    let listings = 0;
    h.deckFaults.before = (req) => {
      if (req.method === 'GET' && req.path.startsWith('/boards?') && ++listings === 2) {
        h.deck.serve({ api: 'rest', method: 'POST', path: `/boards/${remote}/stacks/${todo}/cards`, body: { title: 'New', type: 'plain', order: 1 } });
      }
      return undefined;
    };
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(deckWrites(h, from)).toEqual([]);
    const cid = conflictId(BOARDS, id, 'containerDeleteChanged');
    expect(conflicts(h).find((c) => c.id === cid)).toEqual(expect.objectContaining({ options: [DELETE_ANYWAY, keepOn('Demo Server')] }));
    await h.center.resolve(cid, option('keep'));
    expect((boardRow(h, id)?.sync as BoardSync).relocating).toBeUndefined();
    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.deletedAt).toBeFalsy();
    expect(rows(h.store.getState().tables.cards, (c: Card) => c.boardId === id).map((r) => r.data.title).sort()).toEqual(['Draft', 'New']);
    expect(conflicts(h)).toEqual([]);
  });

  it('a board moved to the device brings cloud comments added before the move', async () => {
    const h = await harness({ deck: true });
    const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
    const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
    const draft = h.deck.addCard(todo, { title: 'Draft' });
    expect(await h.pass()).toEqual([]);
    const id = h.boardId('Plans');
    // Comments don't move the board's token: nothing here has read this one.
    h.deck.addComment(draft, { message: 'Seen?', actorId: 'alice', actorDisplayName: 'Alice' });
    h.edit((tx) => setBoardLocation(tx, id, null));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(deckWrites(h, from)).toEqual([`DELETE /boards/${remote}`]);
    const comments = [...h.store.getState().tables.comments.values()];
    expect(comments.map((r) => [r.data.message, r.data.mine, r.sync])).toEqual([['Seen?', false, undefined]]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a refused board move to the device offers Keep on This iPhone, Try Again and Discard My Change', async () => {
    const h = await harness({ deck: true });
    const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
    h.deck.addStack(remote, { title: 'To do', order: 0 });
    expect(await h.pass()).toEqual([]);
    const id = h.boardId('Plans');
    h.edit((tx) => setBoardLocation(tx, id, null));
    let refuse = true;
    h.deckFaults.before = (req) => {
      if (refuse && req.method === 'DELETE' && req.path === `/boards/${remote}`) {
        refuse = false;
        return new HttpError('Forbidden (HTTP 403)', 403);
      }
      return undefined;
    };
    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.deletedAt).toBeFalsy();
    const cid = conflictId(BOARDS, id, 'readOnly');
    expect(conflicts(h).find((c) => c.id === cid)).toEqual(expect.objectContaining({
      kind: 'readOnly', options: REFUSED_OPTIONS, detail: expect.objectContaining({ reason: 'relocating' }),
    }));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(deckWrites(h, from)).toEqual([]);

    await h.center.resolve(cid, option('discard'));
    expect((boardRow(h, id)?.sync as BoardSync).relocating).toBeUndefined();
    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.deletedAt).toBeFalsy();
    expect(conflicts(h)).toEqual([]);
  });

  /** The board Plans (To do: Draft) pulled, then moved to the device; `fault` fails its DELETE. */
  async function movingBoard(fault: 'before' | 'after') {
    const h = await harness({ deck: true });
    const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
    const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
    h.deck.addCard(todo, { title: 'Draft' });
    expect(await h.pass()).toEqual([]);
    const id = h.boardId('Plans');
    h.edit((tx) => setBoardLocation(tx, id, null));
    let once = true;
    h.deckFaults[fault] = (req) => {
      if (once && req.method === 'DELETE' && req.path === `/boards/${remote}`) {
        once = false;
        return new TypeError('Network request failed');
      }
      return undefined;
    };
    expect(await h.pass()).toEqual(['offline']);
    return { h, remote, id };
  }

  it('a board moved back after its server delete landed with the answer lost is created there again with its cards', async () => {
    const { h, remote, id } = await movingBoard('after');
    expect(h.deck.board(remote)?.deletedAt).toBeTruthy();
    expect((boardRow(h, id)?.sync as BoardSync).relocating).toMatchObject({ sent: true });

    h.edit((tx) => setBoardLocation(tx, id, BACKEND));
    expect(await h.pass()).toEqual([]);
    expect(await h.pass()).toEqual([]);
    const sync = boardRow(h, id)?.sync as BoardSync;
    expect(sync.relocating).toBeUndefined();
    expect(sync.remote?.id).toEqual(expect.any(Number));
    expect(sync.remote!.id).not.toBe(remote);
    const stacks = await h.deckCloud.listStacks(sync.remote!.id);
    expect(stacks.map((s) => s.title)).toEqual(['To do']);
    expect(stacks[0].cards.map((c) => c.title)).toEqual(['Draft']);
    expect([...h.store.getState().tables.cards.values()].filter((r) => r.data.boardId === id).map((r) => r.data.title)).toEqual(['Draft']);
    expect(conflicts(h)).toEqual([]);
    expect(h.removedBoards).toEqual([]);
  });

  it('a board whose lost delete landed stays on the device when it was not moved back', async () => {
    const { h, id } = await movingBoard('after');
    expect(await h.pass()).toEqual([]);
    expect(boardRow(h, id)?.sync).toBeUndefined();
    expect(rows(h.store.getState().tables.cards, (c: Card) => c.boardId === id).map((r) => r.data.title)).toEqual(['Draft']);
    expect(conflicts(h)).toEqual([]);
  });

  it('a board moved back after a server delete that never landed keeps syncing: no second copy', async () => {
    const { h, remote, id } = await movingBoard('before');
    expect(h.deck.board(remote)?.deletedAt).toBeFalsy();

    h.edit((tx) => setBoardLocation(tx, id, BACKEND));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(deckWrites(h, from)).toEqual([]);
    expect(boardRow(h, id)?.sync).toMatchObject({ backend: BACKEND, remote: { id: remote } });
    expect((boardRow(h, id)?.sync as BoardSync).relocating).toBeUndefined();
    expect(h.deck.board(remote)?.deletedAt).toBeFalsy();
    expect([...h.store.getState().tables.boards.values()].filter((r) => r.data.title === 'Plans')).toHaveLength(1);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('a deleted list or task while moving', () => {
  it('a list deleted here while it moves to the device is simply deleted', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.goOffline();
    h.edit((tx) => setListLocation(tx, work, null));
    h.edit((tx) => deleteList(tx, work));
    h.goOnline();
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE work/']);
    expect(listRow(h, work)).toBeUndefined();
  });

  it('a task deleted here in a list moving to the device is not sent', async () => {
    const { h, work } = await setup([t('milk', 'Milk'), t('eggs', 'Eggs')]);
    h.goOffline();
    h.edit((tx) => setListLocation(tx, work, null));
    h.edit((tx) => void deleteTasks(tx, work, ['eggs'], 'user'));
    h.goOnline();
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE work/']);
    expect(tasksIn(h, work).map((r) => r.data.task.title)).toEqual(['Milk']);
    expect([...h.store.getState().tables.tasks.values()].filter((r) => r.data.listId === work)).toHaveLength(1);
  });
});

describe('relocation: part 6 residuals', () => {
  it('a 403 on a delete already sent for a moved-back item records no refusal', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    h.edit((tx) => setListLocation(tx, work, null));
    let done = false;
    h.todos.failNext = (call) => {
      if (call === 'DELETE work/' && !done) {
        done = true;
        h.edit((tx) => setListLocation(tx, work, BACKEND));
        return new HttpError('Forbidden (HTTP 403)', 403);
      }
      return false;
    };
    expect(await h.pass()).toEqual([]);
    expect(listRow(h, work)?.sync?.relocating?.refused).toBeUndefined();
    expect(listRow(h, work)?.sync?.relocating?.attempts).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    // The listing shows the list is still there: it keeps syncing, no second copy.
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect((listRow(h, work)?.sync as ListSync).remote?.href).toBe(WORK.url);
    expect(listRow(h, work)?.sync?.relocating).toBeUndefined();
    expect(await listed(h)).toEqual([WORK.url, PERSONAL.url]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a relocation conflict resolves by its payload, not the row\'s current state', async () => {
    const { h, work } = await setup([t('milk', 'Milk')]);
    // A refused task edit waits on the list's readOnly conflict.
    h.edit((tx) => void updateTask(tx, work, 'milk', { title: 'Oat milk' }));
    h.todos.failNext = (call) => (call === 'PUT milk.ics' ? new HttpError('Forbidden (HTTP 403)', 403) : false);
    expect(await h.pass()).toEqual([]);
    expect(rowOf(h, work, 'milk')?.sync?.refused).toBeDefined();
    // The list then moves to the device and its delete is refused: the conflict asks about the move.
    h.edit((tx) => setListLocation(tx, work, null));
    h.todos.failNext = (call) => (call === 'DELETE work/' ? new HttpError('Forbidden (HTTP 403)', 403) : false);
    expect(await h.pass()).toEqual([]);
    const cid = conflictId(COLLECTIONS, work, 'readOnly');
    expect(conflicts(h).find((c) => c.id === cid)).toEqual(expect.objectContaining({
      options: REFUSED_OPTIONS, detail: expect.objectContaining({ reason: 'relocating' }),
    }));
    // Moved back before the answer: Discard My Change still answers the move it asked about, so the
    // refused task edit it never mentioned stays.
    h.edit((tx) => setListLocation(tx, work, BACKEND));
    await h.center.resolve(cid, option('discard'));
    expect(rowOf(h, work, 'milk')?.data.task.title).toBe('Oat milk');
    expect(rowOf(h, work, 'milk')?.sync?.refused).toBeDefined();
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflicts(h).find((c) => c.id === cid)).toEqual(expect.objectContaining({
      options: REFUSED_OPTIONS, detail: expect.objectContaining({ reason: 'refused' }),
    }));
  });

  it('a board move to This iPhone ends on the refused conflict after MAX_ATTEMPTS failed comment listings', async () => {
    const h = await harness({ deck: true });
    const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
    const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
    h.deck.addCard(todo, { title: 'Draft' });
    expect(await h.pass()).toEqual([]);
    const id = h.boardId('Plans');
    h.edit((tx) => setBoardLocation(tx, id, null));
    h.deckFaults.before = (req) => (req.api === 'ocs' && req.method === 'GET' ? new HttpError('Server error (HTTP 503)', 503) : undefined);
    for (let i = 0; i < 4; i++) {
      await h.pass();
      expect((boardRow(h, id)?.sync as BoardSync).relocating).toMatchObject({ failedReads: i + 1 });
    }
    await h.pass();
    const cid = conflictId(BOARDS, id, 'readOnly');
    expect(conflicts(h).find((c) => c.id === cid)).toEqual(expect.objectContaining({ kind: 'readOnly', options: REFUSED_OPTIONS }));
    expect((boardRow(h, id)?.sync as BoardSync).relocating).toMatchObject({ refused: true });
    expect(h.deck.board(remote)?.deletedAt).toBeFalsy();
  });

  it('a device board moved to the account that fails partway is finished on retry without duplicates (coverage)', async () => {
    const h = await harness({ deck: true });
    expect(await h.pass()).toEqual([]);
    let board = '';
    h.edit((tx) => {
      board = createBoard(tx, { title: 'Trip', color: '#FF9500' });
      const todo = createColumn(tx, board, 'To do');
      const doing = createColumn(tx, board, 'Doing');
      createLabel(tx, board, 'Urgent', '#FF0000');
      createCard(tx, todo, 'Book hotel', {}, NOW);
      createCard(tx, doing, 'Pack', {}, NOW);
    });
    h.edit((tx) => setBoardLocation(tx, board, BACKEND));
    // The board's POST lands with its answer lost, then a card's POST lands with its answer lost.
    let boardLost = true;
    let cardLost = true;
    h.deckFaults.after = (req) => {
      if (req.method !== 'POST') return undefined;
      if (boardLost && req.path === '/boards') {
        boardLost = false;
        return new TypeError('Network request failed');
      }
      if (cardLost && /\/cards$/.test(req.path)) {
        cardLost = false;
        return new TypeError('Network request failed');
      }
      return undefined;
    };
    for (let i = 0; i < 4; i++) await h.pass();
    const live = h.deck.snapshot();
    expect(live.boards.filter((b) => b.title === 'Trip' && !b.deletedAt)).toHaveLength(1);
    const remote = boardRow(h, board)!.sync!.remote!.id;
    const stacks = await h.deckCloud.listStacks(remote);
    expect(stacks.map((s) => s.title).sort()).toEqual(['Doing', 'To do']);
    expect(stacks.flatMap((s) => s.cards.map((c) => c.title)).sort()).toEqual(['Book hotel', 'Pack']);
    expect(h.deck.board(remote)!.labels.filter((l) => l.title === 'Urgent')).toHaveLength(1); // beside Deck's default tags
    expect([...h.store.getState().tables.cards.values()]).toHaveLength(2);
    expect(conflicts(h)).toEqual([]);
  });

  it('a refused board move: Keep on This iPhone keeps a device copy and the server\'s board comes back as its own (coverage)', async () => {
    const h = await harness({ deck: true });
    const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
    const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
    h.deck.addCard(todo, { title: 'Draft' });
    expect(await h.pass()).toEqual([]);
    const id = h.boardId('Plans');
    h.edit((tx) => setBoardLocation(tx, id, null));
    let refuse = true;
    h.deckFaults.before = (req) => {
      if (refuse && req.method === 'DELETE' && req.path === `/boards/${remote}`) {
        refuse = false;
        return new HttpError('Forbidden (HTTP 403)', 403);
      }
      return undefined;
    };
    expect(await h.pass()).toEqual([]);
    await h.center.resolve(conflictId(BOARDS, id, 'readOnly'), option('device'));
    expect(boardRow(h, id)?.sync).toBeUndefined();
    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.deletedAt).toBeFalsy();
    const plans = [...h.store.getState().tables.boards.entries()].filter(([, r]) => r.data.title === 'Plans');
    expect(plans).toHaveLength(2);
    expect(plans.filter(([, r]) => !r.sync).map(([key]) => key)).toEqual([id]);
    expect(plans.find(([, r]) => !!r.sync)![1].sync).toMatchObject({ remote: { id: remote } });
    expect(conflicts(h)).toEqual([]);
  });

  it('a board deleted on the server while its move to the device was refused stays here (coverage)', async () => {
    const h = await harness({ deck: true });
    const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
    const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
    h.deck.addCard(todo, { title: 'Draft' });
    expect(await h.pass()).toEqual([]);
    const id = h.boardId('Plans');
    h.edit((tx) => setBoardLocation(tx, id, null));
    let refuse = true;
    h.deckFaults.before = (req) => {
      if (refuse && req.method === 'DELETE' && req.path === `/boards/${remote}`) {
        refuse = false;
        return new HttpError('Forbidden (HTTP 403)', 403);
      }
      return undefined;
    };
    expect(await h.pass()).toEqual([]);
    expect(conflicts(h).map((c) => c.id)).toEqual([conflictId(BOARDS, id, 'readOnly')]);
    // Someone deletes it on the server before the answer.
    await h.deckCloud.deleteBoard(remote);
    expect(await h.pass()).toEqual([]);
    expect(boardRow(h, id)?.sync).toBeUndefined();
    expect([...h.store.getState().tables.cards.values()].filter((r) => r.data.boardId === id).map((r) => r.data.title)).toEqual(['Draft']);
    expect(conflicts(h)).toEqual([]);
    expect(h.removedBoards).toEqual([]);
  });

  it('a good comment listing starts the failed-listing count over, apart from the delete\'s attempts', async () => {
    const h = await harness({ deck: true });
    const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
    const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
    h.deck.addCard(todo, { title: 'Draft' });
    expect(await h.pass()).toEqual([]);
    const id = h.boardId('Plans');
    h.edit((tx) => setBoardLocation(tx, id, null));
    let failComments = true;
    let failDelete = false;
    h.deckFaults.before = (req) => {
      if (failComments && req.api === 'ocs' && req.method === 'GET') return new HttpError('Server error (HTTP 503)', 503);
      if (failDelete && req.method === 'DELETE' && req.path === `/boards/${remote}`) return new HttpError('Server error (HTTP 503)', 503);
      return undefined;
    };
    const relocating = () => (boardRow(h, id)?.sync as BoardSync).relocating!;
    for (let i = 0; i < 4; i++) await h.pass();
    expect(relocating()).toMatchObject({ failedReads: 4 });
    expect(relocating().attempts).toBeUndefined();
    expect(h.engine.stalled()).toBe(true);
    // A pass whose listing goes through starts the count over; its delete fails once (its own attempt).
    failComments = false;
    failDelete = true;
    await h.pass();
    expect(relocating()).toMatchObject({ attempts: 1 });
    expect(relocating().failedReads).toBeUndefined();
    expect(relocating().refused).toBeUndefined();
    // Pulled now, the comments aren't listed in full again: only the delete's own attempts count on.
    failComments = true;
    await h.pass();
    expect(relocating()).toMatchObject({ attempts: 2 });
    expect(relocating().failedReads).toBeUndefined();
    expect(relocating().refused).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });
});
