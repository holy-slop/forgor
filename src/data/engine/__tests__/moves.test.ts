import { parseTodo, type TaskRecord } from '../../../model';
import { HttpError, OfflineError } from '../../errors';
import { createList, deleteList, deleteTasks, moveTasks, updateTask } from '../../store/lists';
import type { Row } from '../../store/types';
import { conflictId, type Conflict } from '../../sync/conflicts';
import { listEntry, todoIcs } from '../../__tests__/helpers/caldav';
import { dropUnheld } from '../moves';
import { taskDirty, type EngineContext, type ListSync, type TaskSync } from '../types';
import { BACKEND, harness, HOME, PERSONAL, WORK, type Harness } from './harness';

/**
 * Task 7: moves between lists of one backend (docs/conflicts.md #21–#23). A move is a MOVE per task,
 * parents first, then the field update; a reminted uid is a create in the target and a delete in
 * the source. Rows are never locked (decision 9 withdrawn).
 */

type Fields = Record<string, string>;

const ERRANDS = listEntry(`${HOME}errands/`, 'Errands', { color: '#FF9500', order: 3 });
const PARENT = 'RELATED-TO;RELTYPE=PARENT';
const t = (uid: string, title: string, extra: Fields = {}): Fields => ({ UID: uid, SUMMARY: title, ...extra });
const under = (parent: string) => ({ [PARENT]: parent });

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const writes = (calls: string[]) => calls.filter((c) => /^(PUT|DELETE|MOVE)/.test(c));
const object = (h: Harness, list: string, uid: string) => h.todos.objects.get(`${list}${uid}.ics`);
const serverTask = (h: Harness, list: string, uid: string) => parseTodo(object(h, list, uid)!.ics)!.task;
/** The uids the server has in a list. */
const serverUids = (h: Harness, list: string) =>
  [...h.todos.objects].filter(([url]) => url.startsWith(list) && !url.slice(list.length).includes('/')).map(([, o]) => parseTodo(o.ics)!.task.uid).sort();
const hrefOf = (h: Harness, listId: string) => (h.store.getState().tables.lists.get(listId)?.sync as ListSync | undefined)?.remote?.href;

function rowOf(h: Harness, listId: string, uid: string): Row<TaskRecord> | undefined {
  return [...h.store.getState().tables.tasks.values()].find((r) => r.data.listId === listId && r.data.task.uid === uid);
}
const syncOf = (h: Harness, listId: string, uid: string) => rowOf(h, listId, uid)?.sync as TaskSync | undefined;
const rowsWithUid = (h: Harness, uid: string) => [...h.store.getState().tables.tasks.values()].filter((r) => r.data.task.uid === uid);
const dirty = (h: Harness, listId: string, uid: string) => taskDirty(rowOf(h, listId, uid)!, hrefOf(h, listId));

async function passCalls(h: Harness, options?: { full?: boolean }): Promise<{ calls: string[]; failures: string[] }> {
  const from = h.todos.calls.length;
  const failures = await h.pass(options);
  return { calls: h.todos.calls.slice(from), failures };
}

/** The server's lists with these tasks (Work's, Personal's, Errands'), pulled by a first pass. */
async function setup(work: Fields[], personal: Fields[] = [], errands?: Fields[]) {
  const h = await harness({ lists: errands ? [WORK, PERSONAL, ERRANDS] : [WORK, PERSONAL] });
  const seed = (list: string, tasks: Fields[]) => {
    for (const fields of tasks) h.todos.seed(fields.UID, todoIcs({ DTSTAMP: '20261201T090000Z', ...fields }), list);
  };
  seed(WORK.url, work);
  seed(PERSONAL.url, personal);
  if (errands) seed(ERRANDS.url, errands);
  expect(await h.pass()).toEqual([]);
  return { h, work: h.listId('Work'), personal: h.listId('Personal'), errands: errands ? h.listId('Errands') : '' };
}

/** The user moves the task (with its subtasks) to another list; returns its uid there. */
function move(h: Harness, from: string, uid: string, to: string): string {
  let moved = uid;
  h.edit((tx) => {
    moved = moveTasks(tx, from, uid, to).uid;
  });
  return moved;
}

const rename = (h: Harness, listId: string, uid: string, title: string) => h.edit((tx) => void updateTask(tx, listId, uid, { title }));

/** Another client moves a task between lists (a new ETag at the new address). */
function cloudMove(h: Harness, from: string, uid: string, to: string): void {
  const ics = object(h, from, uid)!.ics;
  h.todos.tamperDelete(`${from}${uid}.ics`);
  h.todos.seed(uid, ics, to);
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 0));
  if (!condition()) throw new Error('Timed out');
}

const TRIP = [
  t('trip', 'Plan trip'),
  t('hotel', 'Book hotel', under('trip')),
  t('prices', 'Compare prices', under('hotel')),
  t('bags', 'Pack bags', under('trip')),
  t('milk', 'Milk'),
];

const DUE = { 'DUE;VALUE=DATE': '20261226' };
const DUE_MILK = [t('milk', 'Milk', DUE)];
const HOTEL = [t('trip', 'Plan trip'), t('hotel', 'Book hotel', { ...under('trip'), ...DUE }), t('milk', 'Milk')];
const copyNotice = (named: string, copy: string) =>
  `"${named}" changed here and in the cloud in ways that can\u2019t be merged. Yours is now "${copy}".`;
const titlesIn = (h: Harness, listId: string) =>
  [...h.store.getState().tables.tasks.values()].filter((r) => r.data.listId === listId && !r.sync?.deleted).map((r) => r.data.task.title);
/** The server's tasks in a list. */
const serverTasks = (h: Harness, list: string) =>
  [...h.todos.objects].filter(([url]) => url.startsWith(list) && !url.slice(list.length).includes('/')).map(([, o]) => parseTodo(o.ics)!.task);
const serverTitles = (h: Harness, list: string) => serverTasks(h, list).map((task) => task.title);

describe('moves', () => {
  it('moves parent first, then descendants; keeps UIDs and RELATED-TO; the moved root is top-level and last in the target', async () => {
    const { h, work, personal } = await setup(TRIP, [t('report', 'Report', { 'X-APPLE-SORT-ORDER': '4096' })]);
    const before = Object.fromEntries(['hotel', 'prices', 'bags'].map((uid) => [uid, object(h, WORK.url, uid)!]));
    move(h, work, 'trip', personal);

    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    const sent = writes(calls);
    expect(sent.filter((c) => c.startsWith('MOVE')).sort()).toEqual(['MOVE bags.ics', 'MOVE hotel.ics', 'MOVE prices.ics', 'MOVE trip.ics']);
    expect(sent[0]).toBe('MOVE trip.ics');
    expect(sent.indexOf('MOVE hotel.ics')).toBeLessThan(sent.indexOf('MOVE prices.ics'));
    expect(sent.at(-1)).toBe('PUT trip.ics'); // one PUT, for the root's placement
    expect(sent).toHaveLength(5);

    // The subtasks are byte-identical and kept their ETags; RELATED-TO by UID is untouched.
    for (const uid of ['hotel', 'prices', 'bags']) expect(object(h, PERSONAL.url, uid)).toEqual(before[uid]);
    const trip = serverTask(h, PERSONAL.url, 'trip');
    expect(trip.parentUid).toBeUndefined();
    expect(trip.sortOrder).toBe(4096 + 1024);
    expect(serverUids(h, WORK.url)).toEqual(['milk']);
    expect(serverUids(h, PERSONAL.url)).toEqual(['bags', 'hotel', 'prices', 'report', 'trip']);

    for (const uid of ['trip', 'hotel', 'prices', 'bags']) {
      expect(syncOf(h, personal, uid)?.remote).toEqual({ list: PERSONAL.url, href: `${PERSONAL.url}${uid}.ics`, etag: object(h, PERSONAL.url, uid)!.etag });
      expect(dirty(h, personal, uid)).toBe(false);
    }
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a subtask moved alone becomes top-level in the target', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'hotel', personal);
    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE hotel.ics', 'MOVE prices.ics', 'PUT hotel.ics']);
    expect(serverTask(h, PERSONAL.url, 'hotel').parentUid).toBeUndefined();
    expect(object(h, PERSONAL.url, 'hotel')!.ics).not.toContain(PARENT);
    expect(serverTask(h, PERSONAL.url, 'prices').parentUid).toBe('hotel');
    expect(serverUids(h, WORK.url)).toEqual(['bags', 'milk', 'trip']);
    expect(rowOf(h, personal, 'hotel')?.data.task.parentUid).toBeUndefined();
  });

  it('#21: moved here and edited in the cloud: merged, then moved', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    rename(h, personal, 'milk', 'Oat milk');
    h.todos.tamper(`${WORK.url}milk.ics`, (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Milk\r\nDESCRIPTION:From the web'));

    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE milk.ics', 'PUT milk.ics']);
    expect(serverTask(h, PERSONAL.url, 'milk')).toEqual(expect.objectContaining({ title: 'Oat milk', notes: 'From the web' }));
    expect(rowOf(h, personal, 'milk')?.data.task).toEqual(expect.objectContaining({ title: 'Oat milk', notes: 'From the web' }));
    expect(object(h, WORK.url, 'milk')).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(dirty(h, personal, 'milk')).toBe(false);
  });

  it('the copy a MOVE reads back is reconciled like a pulled copy: an edit another client made just before it stays', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    const before = h.todos.beforeRequest!;
    h.todos.beforeRequest = async (call) => {
      if (call === 'MOVE milk.ics') h.todos.tamper(`${WORK.url}milk.ics`, (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Milk\r\nDESCRIPTION:Just now'));
      return before(call);
    };

    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE milk.ics', 'PUT milk.ics']);
    expect(serverTask(h, PERSONAL.url, 'milk').notes).toBe('Just now');
    expect(rowOf(h, personal, 'milk')?.data.task.notes).toBe('Just now');
    expect(dirty(h, personal, 'milk')).toBe(false);
  });

  it('#23: subtasks the cloud added meanwhile move with their parent', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'trip', personal);
    // Meanwhile the cloud adds a subtask under the moving task and deletes another one.
    h.todos.seed('cab', todoIcs({ UID: 'cab', SUMMARY: 'Book a cab', [PARENT]: 'trip', DTSTAMP: '20261201T090000Z' }), WORK.url);
    h.todos.tamperDelete(`${WORK.url}bags.ics`);

    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls)).toEqual(expect.arrayContaining(['MOVE cab.ics', 'PUT trip.ics']));
    expect(serverUids(h, WORK.url)).toEqual(['milk']);
    expect(serverUids(h, PERSONAL.url)).toEqual(['cab', 'hotel', 'prices', 'trip']);
    expect(serverTask(h, PERSONAL.url, 'cab').parentUid).toBe('trip');
    expect(rowOf(h, personal, 'cab')?.data.task.parentUid).toBe('trip');
    expect(rowOf(h, work, 'cab')).toBeUndefined();
    expect(rowsWithUid(h, 'bags')).toEqual([]); // removed in the cloud, unchanged here: gone
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a lost MOVE answer: the next pass adopts the task in the target; no second MOVE', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    h.todos.failAfter = (call) => call === 'MOVE milk.ics';
    expect(await h.pass()).toEqual(['offline']);
    expect(syncOf(h, personal, 'milk')?.remote?.moving).toEqual({ list: PERSONAL.url, href: `${PERSONAL.url}milk.ics` });
    await h.restart();

    expect(writes((await passCalls(h)).calls)).toEqual(['PUT milk.ics']);
    expect(syncOf(h, personal, 'milk')?.remote).toEqual({ list: PERSONAL.url, href: `${PERSONAL.url}milk.ics`, etag: object(h, PERSONAL.url, 'milk')!.etag });
    expect(serverTask(h, PERSONAL.url, 'milk').sortOrder).toBe(rowOf(h, personal, 'milk')!.data.task.sortOrder);
    expect(rowsWithUid(h, 'milk')).toHaveLength(1);
    expect(conflicts(h)).toEqual([]);
  });

  it('a MOVE that did not land is retried next pass', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    h.todos.failNext = (call) => (call === 'MOVE milk.ics' ? new OfflineError() : false);
    expect(await h.pass()).toEqual(['offline']);
    expect(syncOf(h, personal, 'milk')?.remote?.moving).toBeDefined();
    expect(rowOf(h, personal, 'milk')).toBeDefined(); // its source's read lacks nothing: still there

    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE milk.ics', 'PUT milk.ics']);
    expect(serverUids(h, PERSONAL.url)).toEqual(['milk']);
    expect(syncOf(h, personal, 'milk')?.remote?.moving).toBeUndefined();
  });

  it('a reminted uid (collision in the target) is a create in the target and a delete in the source; unknown properties survive', async () => {
    const { h, work, personal } = await setup([t('milk', 'Milk', { 'X-OTHER;FOO=bar': 'keep' })], [t('milk', 'Other milk')]);
    const uid = move(h, work, 'milk', personal);
    expect(uid).not.toBe('milk');

    expect(writes((await passCalls(h)).calls)).toEqual([`PUT-new ${uid}`, 'DELETE milk.ics']);
    const created = object(h, PERSONAL.url, uid)!;
    expect(created.ics).toContain('X-OTHER;FOO=bar:keep');
    expect(parseTodo(created.ics)!.task).toEqual(expect.objectContaining({ uid, title: 'Milk' }));
    expect(serverTask(h, PERSONAL.url, 'milk').title).toBe('Other milk');
    expect(serverUids(h, WORK.url)).toEqual([]);
    expect(syncOf(h, personal, uid)?.remote).toEqual({ list: PERSONAL.url, href: `${PERSONAL.url}${uid}.ics`, etag: created.etag });
    expect(rowOf(h, work, 'milk')).toBeUndefined();
    expect(dirty(h, personal, uid)).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a reminted copy whose create landed but answered 502 is adopted in the target and its source deleted, once', async () => {
    const { h, work, personal } = await setup([t('milk', 'Milk')], [t('milk', 'Other milk')]);
    const uid = move(h, work, 'milk', personal);
    h.todos.failAfter = (call) => (call === `PUT-new ${uid}` ? new HttpError('Bad Gateway', 502) : false);
    expect(await h.pass()).toEqual([]);
    expect(syncOf(h, personal, uid)?.remote?.moving).toEqual(expect.objectContaining({ list: PERSONAL.url, copy: true }));

    expect(await h.pass()).toEqual([]);
    expect(serverUids(h, PERSONAL.url)).toEqual(['milk', uid].sort());
    expect(serverUids(h, WORK.url)).toEqual([]);
    expect(rowsWithUid(h, uid)).toHaveLength(1);
    expect(dirty(h, personal, uid)).toBe(false);
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a reminted copy whose source list was deleted here checks its source first: the cloud moved it to a third list, so it asks (#22)', async () => {
    const { h, work, personal } = await setup([t('milk', 'Milk')], [t('milk', 'Other milk')], []);
    const uid = move(h, work, 'milk', personal);
    h.edit((tx) => deleteList(tx, work));
    cloudMove(h, WORK.url, 'milk', ERRANDS.url);

    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(serverUids(h, PERSONAL.url)).toEqual(['milk']);
    expect(serverUids(h, ERRANDS.url)).toEqual(['milk']);
    expect(conflicts(h).map((c) => c.kind)).toEqual(['moveClash']);
    expect(syncOf(h, personal, uid)?.held).toBe(conflictId({ kind: 'list', id: personal }, uid, 'moveClash'));
  });

  it('a reminted copy whose source list was deleted here goes out once its source is still there', async () => {
    const { h, work, personal } = await setup([t('milk', 'Milk')], [t('milk', 'Other milk')]);
    const uid = move(h, work, 'milk', personal);
    h.edit((tx) => deleteList(tx, work));

    expect(writes((await passCalls(h)).calls)).toEqual([`PUT-new ${uid}`]);
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE work/']); // the source goes with its list
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(serverUids(h, PERSONAL.url)).toEqual(['milk', uid].sort());
    expect(rowsWithUid(h, uid)).toHaveLength(1);
    expect(conflicts(h)).toEqual([]);
  });

  it('a refused copy stays where its server copy is: refused on the row, nothing claimed; Try Again sends it', async () => {
    const { h, work, personal } = await setup([t('milk', 'Milk')], [t('milk', 'Other milk')]);
    const uid = move(h, work, 'milk', personal);
    h.todos.failNext = (call) => (call === `PUT-new ${uid}` ? new HttpError('Saving the task failed (HTTP 403)', 403) : false);
    expect(writes((await passCalls(h)).calls)).toEqual([`PUT-new ${uid}`]);
    const sync = syncOf(h, personal, uid)!;
    expect(sync.refused).toBeDefined();
    expect(sync.uncertain).toBeUndefined();
    expect(sync.remote).toEqual({ list: WORK.url, href: `${WORK.url}milk.ics`, etag: object(h, WORK.url, 'milk')!.etag });
    expect(serverUids(h, WORK.url)).toEqual(['milk']);

    await h.center.resolve(conflictId({ kind: 'collections' }, personal, 'readOnly'), { kind: 'option', option: 'retry' });
    expect(writes((await passCalls(h)).calls)).toEqual([`PUT-new ${uid}`, 'DELETE milk.ics']);
    expect(serverUids(h, WORK.url)).toEqual([]);
  });

  it('a part 3 parent seed goes when a reminted move\'s create lands', async () => {
    const { h, work, personal } = await setup([t('milk', 'Milk')], [t('milk', 'Other milk')]);
    const uid = move(h, work, 'milk', personal);
    const rid = [...h.store.getState().tables.tasks].find(([, row]) => row.data.listId === personal && row.data.task.uid === uid)![0];
    h.store.transact((tx) => {
      const sync = tx.raw('tasks', rid)!.sync!;
      tx.setSync('tasks', rid, { ...sync, seed: { uid: 'p', ics: 'BEGIN:VCALENDAR' } } as TaskSync);
    }, { source: 'sync' });

    expect(writes((await passCalls(h)).calls)).toEqual([`PUT-new ${uid}`, 'DELETE milk.ics']);
    expect((syncOf(h, personal, uid) as { seed?: unknown } | undefined)?.seed).toBeUndefined();
  });

  it('a reminted uid whose create answer was lost is adopted in the target, and the source is deleted', async () => {
    const { h, work, personal } = await setup([t('milk', 'Milk')], [t('milk', 'Other milk')]);
    const uid = move(h, work, 'milk', personal);
    h.todos.failAfter = (call) => call === `PUT-new ${uid}`;
    expect(await h.pass()).toEqual(['offline']);
    await h.restart();

    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE milk.ics']);
    expect(serverUids(h, WORK.url)).toEqual([]);
    expect(serverUids(h, PERSONAL.url)).toEqual([uid, 'milk'].sort());
    expect(rowsWithUid(h, uid)).toHaveLength(1);
    expect(rowOf(h, work, 'milk')).toBeUndefined();
  });

  it.each(['mine', 'cloud'] as const)(
    '#22 for a reminted task: the cloud moved its source to a third list, so no copy goes out before the choice (%s)',
    async (choice) => {
      const { h, work, personal, errands } = await setup([t('milk', 'Milk')], [t('milk', 'Other milk')], []);
      const uid = move(h, work, 'milk', personal);
      expect(uid).not.toBe('milk');
      cloudMove(h, WORK.url, 'milk', ERRANDS.url);

      const first = await passCalls(h);
      expect(first.failures).toEqual([]);
      expect(writes(first.calls)).toEqual([]);
      const id = conflictId({ kind: 'list', id: personal }, uid, 'moveClash');
      expect(conflicts(h).map((c) => c.id)).toEqual([id]);
      expect(syncOf(h, personal, uid)?.held).toBe(id);
      expect(serverUids(h, PERSONAL.url)).toEqual(['milk']);
      expect(serverUids(h, ERRANDS.url)).toEqual(['milk']);
      expect(rowOf(h, errands, 'milk')).toBeUndefined();

      await h.center.resolve(id, { kind: 'option', option: choice });
      const { calls, failures } = await passCalls(h);
      expect(failures).toEqual([]);
      if (choice === 'mine') {
        expect(writes(calls)).toEqual([`PUT-new ${uid}`, 'DELETE milk.ics']);
        expect(serverUids(h, ERRANDS.url)).toEqual([]);
        expect(serverUids(h, PERSONAL.url)).toEqual([uid, 'milk'].sort());
        expect(rowsWithUid(h, uid)).toHaveLength(1);
      } else {
        expect(writes(calls)).toEqual([]);
        expect(serverUids(h, ERRANDS.url)).toEqual(['milk']);
        expect(rowsWithUid(h, uid)).toHaveLength(0);
        expect(rowOf(h, errands, 'milk')?.data.task).toEqual(serverTask(h, ERRANDS.url, 'milk'));
        expect(dirty(h, errands, 'milk')).toBe(false);
      }
      expect(conflicts(h)).toEqual([]);
    },
  );

  it.each(['mine', 'cloud'])(
    '#22: moved here, moved elsewhere in the cloud: moveClash; mine moves it to my target; cloud keeps it there with my edit (%s)',
    async (choice) => {
      const { h, work, personal, errands } = await setup(TRIP, [], []);
      move(h, work, 'milk', personal);
      rename(h, personal, 'milk', 'Oat milk');
      cloudMove(h, WORK.url, 'milk', ERRANDS.url);

      expect(await h.pass()).toEqual([]);
      const id = conflictId({ kind: 'list', id: personal }, 'milk', 'moveClash');
      expect(conflicts(h)).toEqual([
        expect.objectContaining({
          id,
          kind: 'moveClash',
          object: expect.objectContaining({ type: 'task', key: 'milk' }),
          options: [{ id: 'mine', label: 'Move to Personal' }, { id: 'cloud', label: 'Keep in Errands' }],
        }),
      ]);
      expect(syncOf(h, personal, 'milk')?.held).toBe(id);
      expect(rowOf(h, errands, 'milk')).toBeUndefined(); // no second row where the cloud has it
      expect(rowsWithUid(h, 'milk')).toHaveLength(1);
      expect(writes((await passCalls(h)).calls)).toEqual([]); // held: waits for the choice

      await h.center.resolve(id, { kind: 'option', option: choice });
      expect(conflicts(h)).toEqual([]);
      const { calls, failures } = await passCalls(h);
      expect(failures).toEqual([]);
      if (choice === 'mine') {
        expect(writes(calls)).toEqual(['MOVE milk.ics', 'PUT milk.ics']);
        expect(serverUids(h, ERRANDS.url)).toEqual([]);
        expect(serverTask(h, PERSONAL.url, 'milk').title).toBe('Oat milk');
        expect(dirty(h, personal, 'milk')).toBe(false);
      } else {
        // Only the location is the cloud's: the rename made here is kept and sent there.
        expect(writes(calls)).toEqual(['PUT milk.ics']);
        expect(rowOf(h, personal, 'milk')).toBeUndefined();
        expect(rowOf(h, errands, 'milk')?.data.task).toEqual(serverTask(h, ERRANDS.url, 'milk'));
        expect(serverTask(h, ERRANDS.url, 'milk').title).toBe('Oat milk');
        expect(dirty(h, errands, 'milk')).toBe(false);
      }
      expect(rowsWithUid(h, 'milk')).toHaveLength(1);
      expect(conflicts(h)).toEqual([]);
    },
  );

  it.each(['mine', 'cloud'] as const)(
    '#22 with the same field changed on both sides: once the move is chosen (%s), the field asks before anything is sent',
    async (choice) => {
      const { h, work, personal, errands } = await setup(DUE_MILK, [], []);
      move(h, work, 'milk', personal);
      h.edit((tx) => void updateTask(tx, personal, 'milk', { due: '2026-12-27' }));
      cloudMove(h, WORK.url, 'milk', ERRANDS.url);
      h.cloudEdit('Errands', 'Milk', (ics) => ics.replace('20261226', '20261228'));

      expect(await h.pass()).toEqual([]);
      const clash = conflictId({ kind: 'list', id: personal }, 'milk', 'moveClash');
      expect(conflicts(h).map((c) => c.id)).toEqual([clash]);
      await h.center.resolve(clash, { kind: 'option', option: choice });

      const where = choice === 'mine' ? personal : errands;
      const fields = conflictId({ kind: 'list', id: where }, 'milk', 'fields');
      expect(conflicts(h)).toEqual([
        expect.objectContaining({ id: fields, kind: 'fields', fields: [expect.objectContaining({ field: 'schedule' })] }),
      ]);
      expect(syncOf(h, where, 'milk')?.held).toBe(fields);
      expect(syncOf(h, where, 'milk')?.folded).toBeUndefined();
      expect(rowOf(h, where, 'milk')?.data.task.due).toBe('2026-12-27');
      expect(writes((await passCalls(h)).calls)).toEqual([]); // held: the field waits for its choice
      expect(serverTask(h, ERRANDS.url, 'milk').due).toBe('2026-12-28');

      await h.center.resolve(fields, { kind: 'fields', choices: { schedule: choice } });
      const { calls, failures } = await passCalls(h);
      expect(failures).toEqual([]);
      if (choice === 'mine') {
        expect(writes(calls)).toEqual(['MOVE milk.ics', 'PUT milk.ics']);
        expect(serverUids(h, ERRANDS.url)).toEqual([]);
        expect(serverTask(h, PERSONAL.url, 'milk').due).toBe('2026-12-27');
      } else {
        expect(writes(calls)).toEqual([]);
        expect(serverTask(h, ERRANDS.url, 'milk').due).toBe('2026-12-28');
        expect(rowOf(h, errands, 'milk')?.data.task.due).toBe('2026-12-28');
      }
      expect(dirty(h, where, 'milk')).toBe(false);
      expect(rowsWithUid(h, 'milk')).toHaveLength(1);
      expect(conflicts(h)).toEqual([]);
    },
  );

  it.each(['mine', 'cloud'] as const)(
    '#22 with the title changed on both sides: once the move is chosen (%s), mine becomes a copy there; nothing is asked or overwritten',
    async (choice) => {
      const { h, work, personal, errands } = await setup(TRIP, [], []);
      move(h, work, 'milk', personal);
      rename(h, personal, 'milk', 'Oat milk');
      cloudMove(h, WORK.url, 'milk', ERRANDS.url);
      h.cloudEdit('Errands', 'Milk', (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Soy milk'));

      expect(await h.pass()).toEqual([]);
      const clash = conflictId({ kind: 'list', id: personal }, 'milk', 'moveClash');
      await h.center.resolve(clash, { kind: 'option', option: choice });

      const where = choice === 'mine' ? personal : errands;
      const href = choice === 'mine' ? PERSONAL.url : ERRANDS.url;
      expect(conflicts(h)).toEqual([]);
      expect(rowOf(h, where, 'milk')?.data.task.title).toBe('Soy milk');
      expect(syncOf(h, where, 'milk')?.held).toBeUndefined();
      expect(syncOf(h, where, 'milk')?.folded).toBeUndefined();
      expect(titlesIn(h, where)).toContain('Oat milk (copy)');
      expect(h.notices).toEqual([{ listId: where, message: copyNotice('Milk', 'Oat milk (copy)') }]);

      expect(await h.pass()).toEqual([]);
      expect(serverTask(h, href, 'milk').title).toBe('Soy milk');
      expect(serverTitles(h, href)).toContain('Oat milk (copy)');
      if (choice === 'mine') expect(serverUids(h, ERRANDS.url)).toEqual([]);
      expect(rowsWithUid(h, 'milk')).toHaveLength(1);
      expect(writes((await passCalls(h)).calls)).toEqual([]);
      expect(h.notices).toHaveLength(1);
      expect(conflicts(h)).toEqual([]);
    },
  );

  it('moved here, deleted in the cloud: editedDeleted; restore creates it in the target', async () => {
    const { h, work, personal } = await setup([t('milk', 'Milk', { 'X-OTHER;FOO=bar': 'keep' })]);
    move(h, work, 'milk', personal);
    h.todos.tamperDelete(`${WORK.url}milk.ics`);

    expect(await h.pass()).toEqual([]);
    const id = conflictId({ kind: 'list', id: personal }, 'milk', 'editedDeleted');
    expect(conflicts(h).map((c) => c.id)).toEqual([id]);
    expect(syncOf(h, personal, 'milk')?.held).toBe(id);

    await h.center.resolve(id, { kind: 'option', option: 'restore' });
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new milk']);
    expect(object(h, PERSONAL.url, 'milk')!.ics).toContain('X-OTHER;FOO=bar:keep');
    expect(syncOf(h, personal, 'milk')?.remote).toEqual({ list: PERSONAL.url, href: `${PERSONAL.url}milk.ics`, etag: object(h, PERSONAL.url, 'milk')!.etag });
    expect(serverUids(h, WORK.url)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a move whose target list is not created yet waits for it', async () => {
    const { h, work } = await setup(TRIP);
    let errands = '';
    h.edit((tx) => {
      errands = createList(tx, { name: 'Errands', color: '#FF9500' });
      tx.setSync('lists', errands, { backend: BACKEND });
    });
    move(h, work, 'milk', errands);
    h.todos.failWhen = (call) => call.startsWith('MKCALENDAR');

    const first = await passCalls(h);
    expect(first.calls.filter((c) => c.startsWith('MOVE'))).toEqual([]);
    expect(serverUids(h, WORK.url)).toContain('milk');
    expect(rowOf(h, errands, 'milk')?.sync).toEqual(expect.objectContaining({ remote: expect.objectContaining({ list: WORK.url }) }));

    h.todos.failWhen = undefined;
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls)).toEqual(['MOVE milk.ics', 'PUT milk.ics']);
    const href = hrefOf(h, errands)!;
    expect(serverUids(h, href)).toEqual(['milk']);
    expect(serverUids(h, WORK.url)).not.toContain('milk');
    expect(dirty(h, errands, 'milk')).toBe(false);
  });

  it('a move made offline goes out once online, without locking the row (decision 9 withdrawn)', async () => {
    const { h, work, personal } = await setup(TRIP);
    h.goOffline();
    move(h, work, 'trip', personal);
    rename(h, personal, 'trip', 'Plan the trip'); // editable while it waits
    rename(h, personal, 'hotel', 'Book a hotel');
    expect(await h.pass()).toEqual(['offline']);
    h.goOnline();

    // An edit made while a MOVE is out goes out too, after the move.
    h.todos.gate.hold((call) => call === 'MOVE hotel.ics');
    const running = h.pass();
    await waitFor(() => h.todos.calls.includes('MOVE hotel.ics'));
    rename(h, personal, 'hotel', 'Book the hotel');
    h.todos.gate.release();
    expect(await running).toEqual([]);
    expect(serverTask(h, PERSONAL.url, 'trip').title).toBe('Plan the trip');

    await h.pass();
    expect(serverTask(h, PERSONAL.url, 'hotel').title).toBe('Book the hotel');
    expect(serverUids(h, WORK.url)).toEqual(['milk']);
    expect(serverUids(h, PERSONAL.url)).toEqual(['bags', 'hotel', 'prices', 'trip']);
    for (const uid of ['trip', 'hotel', 'prices', 'bags']) expect(dirty(h, personal, uid)).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });
});

describe('moves: edge cases', () => {
  it('a taken file name in the target is a create there under a fresh name, then the source is deleted', async () => {
    // Personal has another task (another UID) in the file milk.ics.
    const { h, work, personal } = await setup([t('milk', 'Milk', { 'X-OTHER;FOO=bar': 'keep' })]);
    h.todos.seed('milk', todoIcs({ UID: 'other', SUMMARY: 'Other', DTSTAMP: '20261201T090000Z' }), PERSONAL.url);
    await h.pass();
    move(h, work, 'milk', personal);

    const sent = writes((await passCalls(h)).calls);
    expect(sent[0]).toBe('MOVE milk.ics');
    expect(sent.slice(1).map((c) => c.split(' ')[0])).toEqual(['PUT-new', 'DELETE']);
    expect(sent[2]).toBe('DELETE milk.ics');
    const href = syncOf(h, personal, 'milk')!.remote!.href;
    expect(href).not.toBe(`${PERSONAL.url}milk.ics`);
    expect(h.todos.objects.get(href)!.ics).toContain('X-OTHER;FOO=bar:keep');
    expect(serverUids(h, PERSONAL.url)).toEqual(['milk', 'other']);
    expect(serverUids(h, WORK.url)).toEqual([]);
    expect(dirty(h, personal, 'milk')).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a MOVE whose earlier try landed after the target was read is adopted, not asked about', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    const before = h.todos.beforeRequest!;
    h.todos.beforeRequest = async (call) => {
      if (call === 'MOVE milk.ics' && h.todos.objects.has(`${WORK.url}milk.ics`)) {
        // The earlier MOVE lands now (its answer was lost), after this pass read Personal.
        const obj = h.todos.objects.get(`${WORK.url}milk.ics`)!;
        h.todos.objects.delete(`${WORK.url}milk.ics`);
        h.todos.objects.set(`${PERSONAL.url}milk.ics`, obj);
      }
      return before(call);
    };
    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE milk.ics', 'PUT milk.ics']);
    expect(conflicts(h)).toEqual([]);
    expect(serverUids(h, PERSONAL.url)).toEqual(['milk']);
    expect(dirty(h, personal, 'milk')).toBe(false);
  });

  it('a subtask waits while its parent\'s move is refused', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'trip', personal);
    h.todos.failNext = (call) => (call === 'MOVE trip.ics' ? new HttpError('Moving the task failed (HTTP 409)', 409) : false);
    const { calls } = await passCalls(h);
    expect(writes(calls)).toEqual(['MOVE trip.ics']);
    expect(syncOf(h, personal, 'trip')?.refused).toBeDefined();
    expect(syncOf(h, personal, 'trip')?.remote?.moving).toBeUndefined();
    expect(serverUids(h, WORK.url)).toEqual(['bags', 'hotel', 'milk', 'prices', 'trip']);
  });

  it('Try Again moves a refused root with a root reparented under it meanwhile (old "retry moves a waiting root")', async () => {
    const { h, work, personal } = await setup([t('a', 'A'), t('b', 'B'), t('c', 'C')]);
    for (const uid of ['a', 'b', 'c']) move(h, work, uid, personal);
    // While the moves wait, c (moved as a root of its own) becomes b's subtask.
    h.edit((tx) => {
      const rid = tx.state().index.taskIdByUid.get(personal)!.get('c')!;
      const row = tx.get('tasks', rid)!;
      tx.put('tasks', rid, { ...row.data, task: { ...row.data.task, parentUid: 'b' } });
    });
    h.todos.failNext = (call) => (call === 'MOVE b.ics' ? new HttpError('Moving the task failed (HTTP 409)', 409) : false);
    // a's PUT is its new place last in Personal; nothing of c goes out while its parent's move is refused.
    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE a.ics', 'MOVE b.ics', 'PUT a.ics']);
    expect(syncOf(h, personal, 'b')?.refused).toBeDefined();
    expect(serverUids(h, WORK.url)).toEqual(['b', 'c']);
    expect(serverUids(h, PERSONAL.url)).toEqual(['a']);

    await h.center.resolve(conflictId({ kind: 'collections' }, personal, 'readOnly'), { kind: 'option', option: 'retry' });
    const sent = writes((await passCalls(h)).calls);
    // Parent first, then its subtask; then each one's place (and c's new parent) as a field update.
    expect(sent).toEqual(['MOVE b.ics', 'MOVE c.ics', 'PUT b.ics', 'PUT c.ics']);
    expect(serverUids(h, WORK.url)).toEqual([]);
    expect(serverUids(h, PERSONAL.url)).toEqual(['a', 'b', 'c']);
    expect(serverTask(h, PERSONAL.url, 'c').parentUid).toBe('b');
    expect(serverTask(h, PERSONAL.url, 'b').parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(dirty(h, personal, 'b') || dirty(h, personal, 'c')).toBe(false);
  });

  it('a task moved and then deleted here is deleted where the server has it', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    h.edit((tx) => void deleteTasks(tx, personal, ['milk'], 'user'));
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE milk.ics']);
    expect(serverUids(h, WORK.url)).not.toContain('milk');
    expect(rowsWithUid(h, 'milk')).toEqual([]);
  });

  it.each(['mine', 'cloud'])('#22 with a subtask the cloud moved along: one conflict for the subtree (%s)', async (choice) => {
    const { h, work, personal, errands } = await setup([t('trip', 'Plan trip'), t('hotel', 'Book hotel', under('trip'))], [], []);
    move(h, work, 'trip', personal);
    cloudMove(h, WORK.url, 'trip', ERRANDS.url);
    cloudMove(h, WORK.url, 'hotel', ERRANDS.url);

    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE trip.ics']);
    expect(conflicts(h).map((c) => c.kind)).toEqual(['moveClash']);
    expect(rowsWithUid(h, 'hotel')).toHaveLength(1);
    await h.center.resolve(conflicts(h)[0].id, { kind: 'option', option: choice });

    const sent = writes((await passCalls(h)).calls);
    if (choice === 'mine') {
      expect(sent).toEqual(['MOVE trip.ics', 'MOVE hotel.ics', 'PUT trip.ics']);
      expect(serverUids(h, PERSONAL.url)).toEqual(['hotel', 'trip']);
      expect(serverUids(h, ERRANDS.url)).toEqual([]);
    } else {
      expect(sent).toEqual([]);
      expect(rowOf(h, errands, 'trip')).toBeDefined();
      expect(rowOf(h, errands, 'hotel')?.data.task.parentUid).toBe('trip');
      expect(rowOf(h, personal, 'hotel')).toBeUndefined();
      expect(dirty(h, errands, 'hotel')).toBe(false);
    }
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it.each(['restore', 'accept'])('moved here with a subtask, both deleted in the cloud: the subtask follows the choice (%s)', async (choice) => {
    const { h, work, personal } = await setup([t('trip', 'Plan trip'), t('hotel', 'Book hotel', under('trip')), t('milk', 'Milk')]);
    move(h, work, 'trip', personal);
    h.todos.tamperDelete(`${WORK.url}trip.ics`);
    h.todos.tamperDelete(`${WORK.url}hotel.ics`);
    await h.pass();
    expect(conflicts(h).map((c) => c.kind)).toEqual(['editedDeleted']);

    await h.center.resolve(conflicts(h)[0].id, { kind: 'option', option: choice });
    await h.pass();
    await h.pass();
    expect(conflicts(h)).toEqual([]);
    if (choice === 'restore') {
      expect(serverUids(h, PERSONAL.url)).toEqual(['hotel', 'trip']);
      expect(serverTask(h, PERSONAL.url, 'hotel').parentUid).toBe('trip');
      expect(dirty(h, personal, 'hotel')).toBe(false);
    } else {
      expect(serverUids(h, PERSONAL.url)).toEqual([]);
      expect(rowsWithUid(h, 'hotel')).toEqual([]);
    }
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('#22 where the task is in a list this pass did not read: that list is read first', async () => {
    const { h, work, personal } = await setup(TRIP, [], []);
    move(h, work, 'milk', personal);
    cloudMove(h, WORK.url, 'milk', ERRANDS.url);
    h.todos.failNext = (call) => (call === 'MOVE milk.ics' ? new OfflineError() : false);
    expect(await h.pass()).toEqual(['offline']); // Errands was read; its token stays the same

    const { calls } = await passCalls(h);
    expect(calls.filter((c) => c === 'REPORT')).toHaveLength(3);
    expect(conflicts(h).map((c) => c.kind)).toEqual(['moveClash']);
    expect(rowsWithUid(h, 'milk')).toHaveLength(1);
  });
});

describe('moves: review fixes', () => {
  it('a lost MOVE answer, then moved back: adopted where it landed, moved back; one row, no conflict', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    h.todos.failAfter = (call) => call === 'MOVE milk.ics';
    expect(await h.pass()).toEqual(['offline']);
    await h.restart();
    move(h, personal, 'milk', work);

    expect(await h.pass()).toEqual([]);
    expect(await h.pass({ full: true })).toEqual([]);
    expect(rowsWithUid(h, 'milk')).toHaveLength(1);
    expect(rowOf(h, work, 'milk')).toBeDefined();
    expect(conflicts(h)).toEqual([]);
    expect(serverUids(h, WORK.url)).toContain('milk');
    expect(serverUids(h, PERSONAL.url)).toEqual([]);
    expect(dirty(h, work, 'milk')).toBe(false);
  });

  it('a lost MOVE answer, then moved to a third list: adopted where it landed, then moved there; no conflict', async () => {
    const { h, work, personal, errands } = await setup(TRIP, [], []);
    move(h, work, 'milk', personal);
    h.todos.failAfter = (call) => call === 'MOVE milk.ics';
    expect(await h.pass()).toEqual(['offline']);
    await h.restart();
    move(h, personal, 'milk', errands);

    expect(await h.pass()).toEqual([]);
    expect(await h.pass({ full: true })).toEqual([]);
    expect(rowsWithUid(h, 'milk')).toHaveLength(1);
    expect(rowOf(h, errands, 'milk')).toBeDefined();
    expect(conflicts(h)).toEqual([]);
    expect(serverUids(h, ERRANDS.url)).toEqual(['milk']);
    expect(serverUids(h, PERSONAL.url)).toEqual([]);
    expect(serverUids(h, WORK.url)).not.toContain('milk');
  });

  it('a lost MOVE answer, then moved back, while the target can\'t be read: nothing is written until it is', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    h.todos.failAfter = (call) => call === 'MOVE milk.ics';
    expect(await h.pass()).toEqual(['offline']);
    move(h, personal, 'milk', work);
    let reports = 0;
    h.todos.failWhen = (call) => call === 'REPORT' && ++reports === 2; // Personal's read fails

    expect(writes((await passCalls(h)).calls)).toEqual([]);
    h.todos.failWhen = undefined;
    expect(await h.pass()).toEqual([]);
    expect(rowsWithUid(h, 'milk')).toHaveLength(1);
    expect(conflicts(h)).toEqual([]);
    expect(serverUids(h, WORK.url)).toContain('milk');
    expect(serverUids(h, PERSONAL.url)).toEqual([]);
  });

  it('a lost MOVE answer, then deleted here while the target can\'t be read: deleted where it landed', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    h.todos.failAfter = (call) => call === 'MOVE milk.ics';
    expect(await h.pass()).toEqual(['offline']);
    h.edit((tx) => void deleteTasks(tx, personal, ['milk'], 'user'));
    let reports = 0;
    h.todos.failWhen = (call) => call === 'REPORT' && ++reports === 2; // Personal's read fails

    expect(writes((await passCalls(h)).calls)).toEqual([]);
    h.todos.failWhen = undefined;
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE milk.ics']);
    expect(serverUids(h, PERSONAL.url)).toEqual([]);
    expect(serverUids(h, WORK.url)).not.toContain('milk');
    expect(rowsWithUid(h, 'milk')).toEqual([]);
  });

  it('a MOVE that did not land, then moved back and edited: written where it is', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    h.todos.failNext = (call) => (call === 'MOVE milk.ics' ? new OfflineError() : false);
    expect(await h.pass()).toEqual(['offline']);
    move(h, personal, 'milk', work);
    rename(h, work, 'milk', 'Oat milk');

    expect(writes((await passCalls(h)).calls)).toEqual(['PUT milk.ics']);
    expect(serverTask(h, WORK.url, 'milk').title).toBe('Oat milk');
    expect(syncOf(h, work, 'milk')?.remote?.moving).toBeUndefined();
    expect(dirty(h, work, 'milk')).toBe(false);
  });

  it('restored subtasks wait for their source\'s read before they are created in the target', async () => {
    const { h, work, personal } = await setup([t('trip', 'Plan trip'), t('hotel', 'Book hotel', under('trip')), t('milk', 'Milk')]);
    move(h, work, 'trip', personal);
    h.todos.tamperDelete(`${WORK.url}trip.ics`); // the cloud deleted the parent only
    await h.pass();
    expect(conflicts(h).map((c) => c.kind)).toEqual(['editedDeleted']);
    await h.center.resolve(conflicts(h)[0].id, { kind: 'option', option: 'restore' });

    h.todos.failNext = (call) => call === 'REPORT'; // Work's read fails (a transient error)
    await h.pass();
    expect(h.todos.calls.filter((c) => c === 'PUT-new hotel')).toEqual([]);
    for (let i = 0; i < 3; i++) await h.pass();

    expect(rowsWithUid(h, 'hotel')).toHaveLength(1);
    expect(serverUids(h, WORK.url)).toEqual(['milk']);
    expect(serverUids(h, PERSONAL.url)).toEqual(['hotel', 'trip']);
    expect(conflicts(h)).toEqual([]);
  });

  it('accepting a moved parent\'s deletion keeps a subtask edited since the move', async () => {
    const { h, work, personal } = await setup([t('trip', 'Plan trip'), t('hotel', 'Book hotel', under('trip')), t('milk', 'Milk')]);
    move(h, work, 'trip', personal);
    rename(h, personal, 'hotel', 'Book a hotel');
    h.todos.tamperDelete(`${WORK.url}trip.ics`); // the cloud deleted the parent only
    await h.pass();
    expect(conflicts(h).map((c) => c.kind)).toEqual(['editedDeleted']);
    await h.center.resolve(conflicts(h)[0].id, { kind: 'option', option: 'accept' });

    await h.pass();
    await h.pass();
    expect(rowsWithUid(h, 'hotel')).toHaveLength(1);
    expect(serverTask(h, PERSONAL.url, 'hotel').title).toBe('Book a hotel');
    expect(serverUids(h, WORK.url)).toEqual(['milk']);
  });
});

describe('moves: carried rules', () => {
  it('a MOVE read back without an ETag is adopted from the target\'s read; no write goes out unconditional', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    h.todos.returnEtags = false; // the MOVE's answer has none either
    const get = h.todos.getTodo.bind(h.todos);
    jest.spyOn(h.todos, 'getTodo').mockImplementationOnce(async (url) => {
      const obj = await get(url);
      return obj && { ...obj, etag: '' };
    });

    expect(await h.pass()).toEqual([]);
    expect(syncOf(h, personal, 'milk')?.remote?.etag).toBeTruthy();
    expect(await h.pass()).toEqual([]);
    expect(h.todos.calls.filter((c) => c.startsWith('PUT-new'))).toEqual([]);
    expect(syncOf(h, personal, 'milk')?.remote).toEqual({ list: PERSONAL.url, href: `${PERSONAL.url}milk.ics`, etag: object(h, PERSONAL.url, 'milk')!.etag });
    expect(serverTask(h, PERSONAL.url, 'milk').sortOrder).toBe(rowOf(h, personal, 'milk')!.data.task.sortOrder);
    expect(dirty(h, personal, 'milk')).toBe(false);
    expect(h.engine.stalled()).toBe(false);
  });

  it('a lost create moved to another list before its answer is adopted in its first list, then moved', async () => {
    const { h, work, personal } = await setup(TRIP);
    h.edit((tx) => {
      const id = tx.newId();
      tx.put('tasks', id, { id, listId: work, task: { uid: 'fresh', title: 'Fresh', tags: [], completed: false, sortOrder: 99 } });
    });
    h.todos.failAfter = (call) => call === 'PUT-new fresh';
    expect(await h.pass()).toEqual(['offline']);
    move(h, work, 'fresh', personal);

    expect(await h.pass()).toEqual([]);
    expect(serverUids(h, WORK.url)).not.toContain('fresh');
    expect(serverUids(h, PERSONAL.url)).toEqual(['fresh']);
    expect(rowsWithUid(h, 'fresh')).toHaveLength(1);
    expect(syncOf(h, personal, 'fresh')?.remote?.list).toBe(PERSONAL.url);
    expect(dirty(h, personal, 'fresh')).toBe(false);
  });

  it('a create that never landed, moved before it was confirmed, is created in its new list', async () => {
    const { h, work, personal } = await setup(TRIP);
    h.edit((tx) => {
      const id = tx.newId();
      tx.put('tasks', id, { id, listId: work, task: { uid: 'fresh', title: 'Fresh', tags: [], completed: false, sortOrder: 99 } });
    });
    h.todos.failNext = (call) => (call === 'PUT-new fresh' ? new OfflineError() : false);
    expect(await h.pass()).toEqual(['offline']);
    expect(syncOf(h, work, 'fresh')?.uncertain).toHaveLength(1);
    move(h, work, 'fresh', personal);

    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new fresh']);
    expect(serverUids(h, PERSONAL.url)).toEqual(['fresh']);
    expect(serverUids(h, WORK.url)).not.toContain('fresh');
    expect(syncOf(h, personal, 'fresh')?.uncertain).toBeUndefined();
    expect(dirty(h, personal, 'fresh')).toBe(false);
  });

  it('a list delete waits for the moves out of it', async () => {
    const { h, work, personal } = await setup(TRIP);
    move(h, work, 'milk', personal);
    h.edit((tx) => deleteList(tx, work));
    const listed = async () => (await h.lists.listTaskLists()).map((info) => info.url);
    h.todos.failNext = (call) => (call === 'MOVE milk.ics' ? new OfflineError() : false);
    expect(await h.pass()).toEqual(['offline']);
    expect(await listed()).toContain(WORK.url);

    expect(await h.pass()).toEqual([]);
    expect(serverUids(h, PERSONAL.url)).toEqual(['milk']);
    await h.pass();
    expect(await listed()).not.toContain(WORK.url);
    expect(rowOf(h, personal, 'milk')).toBeDefined();
    expect(serverTask(h, PERSONAL.url, 'milk').title).toBe('Milk');
  });

  it('a list delete waits for a held move out; choosing a side lets both go out', async () => {
    const link = (name: string) => `https://${name}.test`;
    const { h, work, personal } = await setup([t('milk', 'Milk', { URL: link('milk') })]);
    move(h, work, 'milk', personal);
    h.edit((tx) => void updateTask(tx, personal, 'milk', { url: link('oat') }));
    h.todos.tamper(`${WORK.url}milk.ics`, (ics) => ics.replace(/^URL[;:].*$/m, `URL:${link('soy')}`));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    const cid = conflictId({ kind: 'list', id: personal }, 'milk', 'fields');
    expect(syncOf(h, personal, 'milk')?.held).toBe(cid);

    // The held move keeps the delete waiting (a real server deletes a list's tasks with it); the
    // task's own conflict is the way out.
    h.edit((tx) => deleteList(tx, work));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect((await h.lists.listTaskLists()).map((info) => info.url)).toContain(WORK.url);
    expect(h.center.has(cid)).toBe(true);

    await h.center.resolve(cid, { kind: 'fields', choices: { url: 'mine' } });
    await h.pass();
    await h.pass();
    expect((await h.lists.listTaskLists()).map((info) => info.url)).not.toContain(WORK.url);
    expect(serverUids(h, PERSONAL.url)).toEqual(['milk']);
    expect(serverTask(h, PERSONAL.url, 'milk').url).toBe(link('oat'));
    expect(rowOf(h, personal, 'milk')?.data.task.url).toBe(link('oat'));
    expect(dirty(h, personal, 'milk')).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('a list delete does not wait for a move out to a list on the device', async () => {
    const { h, work } = await setup(TRIP);
    let device = '';
    h.edit((tx) => void (device = createList(tx, { name: 'On the device', color: '' })));
    move(h, work, 'milk', device);
    h.edit((tx) => deleteList(tx, work));
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE work/']);
    expect((await h.lists.listTaskLists()).map((info) => info.url)).not.toContain(WORK.url);
    expect(rowOf(h, device, 'milk')).toBeDefined();
  });
});

describe('moves into a list that leaves the backend', () => {
  const COLLECTIONS = { kind: 'collections' } as const;
  const live = (h: Harness, uid: string) => rowsWithUid(h, uid).filter((r) => !r.sync?.deleted);

  /** Personal made read-only by another client, from the next listing on. */
  function readOnlyPersonal(h: Harness): void {
    const original = h.lists.listTaskLists.bind(h.lists);
    h.lists.listTaskLists = async () => (await original()).map((info) => (info.url === PERSONAL.url ? { ...info, readOnly: true } : info));
  }

  /** T moved Work -> Personal while offline (with a subtask), then Personal gone or read-only in the cloud. */
  async function stranded(how: 'gone' | 'readOnly') {
    const { h, work, personal } = await setup([t('t', 'T'), t('s', 'S', under('t'))], [t('p', 'P')]);
    h.goOffline();
    move(h, work, 't', personal);
    expect(await h.pass()).toEqual(['offline']);
    h.goOnline();
    if (how === 'gone') await h.lists.deleteList(PERSONAL.url);
    else readOnlyPersonal(h);
    expect(await h.pass()).toEqual([]);
    const cid = conflictId(COLLECTIONS, personal, how === 'gone' ? 'containerGone' : 'readOnly');
    expect(conflicts(h).map((c) => c.id)).toContain(cid);
    return { h, work, personal, cid };
  }

  it.each(['gone', 'readOnly'] as const)(
    'Keep on This iPhone keeps a task moved in on the device only: its source object is deleted, not read back (%s)',
    async (how) => {
      const { h, work, personal, cid } = await stranded(how);
      await h.center.resolve(cid, { kind: 'option', option: 'device' });
      const { calls, failures } = await passCalls(h);
      expect(failures).toEqual([]);
      expect(writes(calls).sort()).toEqual(['DELETE s.ics', 'DELETE t.ics']);
      await h.pass({ full: true });
      expect(serverUids(h, WORK.url)).toEqual([]);
      for (const uid of ['t', 's']) {
        expect(live(h, uid)).toHaveLength(1);
        expect(live(h, uid)[0].data.listId).toBe(personal);
        expect(live(h, uid)[0].sync).toBeUndefined();
      }
      expect(rowOf(h, work, 't')).toBeUndefined();
      expect(conflicts(h)).toEqual([]);
    },
  );

  it('Recreate List makes the moved task in the new list once and deletes its source object', async () => {
    const { h, work, personal, cid } = await stranded('gone');
    await h.center.resolve(cid, { kind: 'option', option: 'recreate' });
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls).sort()).toEqual(['DELETE s.ics', 'DELETE t.ics', 'PUT-new p', 'PUT-new s', 'PUT-new t']);
    await h.pass({ full: true });
    const href = hrefOf(h, personal)!;
    expect(serverUids(h, WORK.url)).toEqual([]);
    expect(serverUids(h, href)).toEqual(['p', 's', 't']);
    expect(live(h, 't')).toHaveLength(1);
    expect(live(h, 't')[0].data.listId).toBe(personal);
    expect(rowOf(h, work, 't')).toBeUndefined();
  });

  it('a task moved into a list the user then deletes does not come back in its old list', async () => {
    const { h, work, personal } = await setup([t('t', 'T'), t('s', 'S', under('t'))], [t('p', 'P')]);
    move(h, work, 't', personal);
    h.edit((tx) => deleteList(tx, personal));
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls)).toEqual(['DELETE personal/', 'DELETE t.ics', 'DELETE s.ics']);
    await h.pass({ full: true });
    expect(live(h, 't')).toHaveLength(0);
    expect(live(h, 's')).toHaveLength(0);
    expect(rowOf(h, work, 't')).toBeUndefined();
    expect(serverUids(h, WORK.url)).toEqual([]);
  });

  it('a task moved into a list deleted here and in the cloud is deleted at its source too', async () => {
    const { h, work, personal } = await setup([t('t', 'T')], [t('p', 'P')]);
    h.goOffline();
    move(h, work, 't', personal);
    h.edit((tx) => deleteList(tx, personal));
    expect(await h.pass()).toEqual(['offline']);
    h.goOnline();
    await h.lists.deleteList(PERSONAL.url);
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE t.ics']);
    await h.pass({ full: true });
    expect(live(h, 't')).toHaveLength(0);
    expect(rowOf(h, work, 't')).toBeUndefined();
    expect(serverUids(h, WORK.url)).toEqual([]);
  });

  it('Discard on a list gone in the cloud discards the move: the task stays in its old list', async () => {
    const { h, work, cid } = await stranded('gone');
    await h.center.resolve(cid, { kind: 'option', option: 'discard' });
    expect(live(h, 't').map((r) => r.data.listId)).toEqual([work]);
    expect(dirty(h, work, 't')).toBe(false);
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
    expect(serverUids(h, WORK.url)).toEqual(['s', 't']);
    expect(live(h, 't')).toHaveLength(1);
    expect(live(h, 't')[0].data.listId).toBe(work);
  });
});

describe('moves: a moveClash decides its folded subtasks like any merge (decision 13; Review Focus 5)', () => {
  const HOTEL_ICS = `${ERRANDS.url}hotel.ics`;
  const hotelTitle = (ics: string) => ics.replace('SUMMARY:Book hotel', 'SUMMARY:Book cheap hotel');
  const hotelDue = (ics: string) => ics.replace('20261226', '20261228');

  /**
   * Trip (with Book hotel) moved here to Personal and `local` edits made; the cloud moved both to
   * Errands and made `cloud` to the hotel there. Returns after the pass that found the moveClash.
   */
  async function clashed(local: (h: Harness, personal: string) => void, cloud: (ics: string) => string, prepare?: (h: Harness) => Promise<void>) {
    const { h, work, personal, errands } = await setup(HOTEL, [], []);
    await prepare?.(h);
    move(h, work, 'trip', personal);
    local(h, personal);
    cloudMove(h, WORK.url, 'trip', ERRANDS.url);
    cloudMove(h, WORK.url, 'hotel', ERRANDS.url);
    h.todos.tamper(HOTEL_ICS, cloud);
    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE trip.ics']);
    const clash = conflictId({ kind: 'list', id: personal }, 'trip', 'moveClash');
    expect(conflicts(h).map((c) => c.id)).toContain(clash);
    return { h, work, personal, errands, clash };
  }
  const renameHotel = (h: Harness, personal: string) => rename(h, personal, 'hotel', 'Book beach hotel');
  const moveHotelDue = (h: Harness, personal: string) => h.edit((tx) => void updateTask(tx, personal, 'hotel', { due: '2026-12-27' }));
  const copyOfHotel = (h: Harness, listId: string) =>
    [...h.store.getState().tables.tasks.values()].find((r) => r.data.listId === listId && r.data.task.title === 'Book beach hotel (copy)');

  it.each(['mine', 'cloud'] as const)('%s: a subtask\'s title changed on both sides becomes a copy, nothing overwritten', async (choice) => {
    // ("Move to Y: a subtask's title changed on both sides becomes a copy, nothing overwritten", and Keep in X too.)
    const { h, personal, errands, clash } = await clashed(renameHotel, hotelTitle);
    await h.center.resolve(clash, { kind: 'option', option: choice });

    const where = choice === 'mine' ? personal : errands;
    const href = choice === 'mine' ? PERSONAL.url : ERRANDS.url;
    expect(conflicts(h)).toEqual([]);
    expect(rowOf(h, where, 'hotel')?.data.task.title).toBe('Book cheap hotel');
    expect(syncOf(h, where, 'hotel')?.folded).toBeUndefined();
    expect(syncOf(h, where, 'hotel')?.held).toBeUndefined();
    const copy = copyOfHotel(h, where)!;
    expect(copy.data.task).toMatchObject({ parentUid: 'trip', due: '2026-12-26' });
    expect(copy.data.task.uid).not.toBe('hotel');
    expect(h.notices).toEqual([{ listId: where, message: copyNotice('Book hotel', 'Book beach hotel (copy)') }]);

    expect(await h.pass()).toEqual([]);
    expect(serverTask(h, href, 'hotel').title).toBe('Book cheap hotel');
    expect(serverTask(h, href, copy.data.task.uid)).toMatchObject({ title: 'Book beach hotel (copy)', parentUid: 'trip' });
    if (choice === 'mine') expect(serverUids(h, ERRANDS.url)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(rowsWithUid(h, 'hotel')).toHaveLength(1);
    expect(conflicts(h)).toEqual([]);
    expect(h.notices).toHaveLength(1);
  });

  it.each(['mine', 'cloud'] as const)('%s: a subtask\'s due date changed on both sides is a fields conflict on the subtask', async (choice) => {
    // ("Move to Y: a subtask's due date changed on both sides is a fields conflict on the subtask", and Keep in X too.)
    const { h, personal, errands, clash } = await clashed(moveHotelDue, hotelDue);
    await h.center.resolve(clash, { kind: 'option', option: choice });

    const where = choice === 'mine' ? personal : errands;
    const fields = conflictId({ kind: 'list', id: where }, 'hotel', 'fields');
    expect(conflicts(h)).toEqual([
      expect.objectContaining({
        id: fields,
        kind: 'fields',
        object: expect.objectContaining({ key: 'hotel', title: 'Book hotel' }),
        fields: [expect.objectContaining({ field: 'schedule' })],
      }),
    ]);
    expect(syncOf(h, where, 'hotel')?.held).toBe(fields);
    expect(syncOf(h, where, 'hotel')?.folded).toBeUndefined();
    expect(await h.pass()).toEqual([]);
    expect(serverTask(h, ERRANDS.url, 'hotel').due).toBe('2026-12-28'); // held: not sent

    await h.center.resolve(fields, { kind: 'fields', choices: { schedule: 'mine' } });
    expect(await h.pass()).toEqual([]);
    const href = choice === 'mine' ? PERSONAL.url : ERRANDS.url;
    expect(serverTask(h, href, 'hotel')).toMatchObject({ due: '2026-12-27', parentUid: 'trip' });
    if (choice === 'mine') expect(serverUids(h, ERRANDS.url)).toEqual([]);
    expect(dirty(h, where, 'hotel')).toBe(false);
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('Keep in X with the uid already at home: a folded subtask\'s clash is not lost', async () => {
    const { h, personal, clash } = await clashed(moveHotelDue, hotelDue, async (h) => {
      // Errands holds another task with the root's uid, so the root can't go there.
      h.todos.seed('other', todoIcs({ UID: 'trip', SUMMARY: 'Other trip', DTSTAMP: '20261201T090000Z' }), ERRANDS.url);
      expect(await h.pass()).toEqual([]);
    });
    await h.center.resolve(clash, { kind: 'option', option: 'cloud' });

    const fields = conflictId({ kind: 'list', id: personal }, 'hotel', 'fields');
    expect(conflicts(h).map((c) => c.id)).toEqual([fields]);
    expect(syncOf(h, personal, 'hotel')?.held).toBe(fields);
    expect(syncOf(h, personal, 'hotel')?.folded).toBeUndefined();
    expect(rowOf(h, personal, 'hotel')?.data.task.due).toBe('2026-12-27');
    await h.pass();
    expect(serverTask(h, ERRANDS.url, 'hotel').due).toBe('2026-12-28');
  });

  it('Keep in X with the uid already at home: a folded subtask\'s title clash becomes a copy', async () => {
    const { h, personal, clash } = await clashed(renameHotel, hotelTitle, async (h) => {
      h.todos.seed('other', todoIcs({ UID: 'trip', SUMMARY: 'Other trip', DTSTAMP: '20261201T090000Z' }), ERRANDS.url);
      expect(await h.pass()).toEqual([]);
    });
    await h.center.resolve(clash, { kind: 'option', option: 'cloud' });

    expect(conflicts(h)).toEqual([]);
    expect(rowOf(h, personal, 'hotel')?.data.task.title).toBe('Book cheap hotel');
    expect(syncOf(h, personal, 'hotel')?.folded).toBeUndefined();
    expect(copyOfHotel(h, personal)?.data.task.parentUid).toBe('trip');
  });

  /** Book hotel's URL changed on both sides: held on a fields conflict before the moves. */
  async function heldOnUrl(h: Harness): Promise<void> {
    const work = h.listId('Work');
    h.todos.tamper(`${WORK.url}hotel.ics`, (ics) => ics.replace('SUMMARY:Book hotel', 'SUMMARY:Book hotel\r\nURL:https://cloud.test'));
    h.edit((tx) => void updateTask(tx, work, 'hotel', { url: 'https://mine.test' }));
    expect(await h.pass()).toEqual([]);
    expect(syncOf(h, work, 'hotel')?.held).toBe(conflictId({ kind: 'list', id: work }, 'hotel', 'fields'));
  }

  it.each(['mine', 'cloud'] as const)('%s: a subtask already held keeps its hold through a moveClash choice', async (choice) => {
    const { h, personal, errands, clash } = await clashed(moveHotelDue, hotelDue, heldOnUrl);
    await h.pass(); // its conflict follows the row to Personal
    const old = conflictId({ kind: 'list', id: personal }, 'hotel', 'fields');
    expect(syncOf(h, personal, 'hotel')?.held).toBe(old);
    expect(syncOf(h, personal, 'hotel')?.folded).toEqual([expect.objectContaining({ field: 'schedule' })]);

    await h.center.resolve(clash, { kind: 'option', option: choice });
    const where = choice === 'mine' ? personal : errands;
    expect(syncOf(h, where, 'hotel')?.held).toBe(old);
    expect(conflicts(h).map((c) => c.id)).toEqual([old]);
    expect(await h.pass()).toEqual([]);
    expect(await h.pass()).toEqual([]);
    expect(serverTask(h, ERRANDS.url, 'hotel')).toMatchObject({ url: 'https://cloud.test', due: '2026-12-28' }); // still held: nothing sent

    // The folded clash asks once its own conflict is answered, before anything of it is sent.
    const now = conflictId({ kind: 'list', id: where }, 'hotel', 'fields');
    expect(conflicts(h).map((c) => c.id)).toEqual([now]);
    await h.center.resolve(now, { kind: 'fields', choices: { url: 'mine' } });
    expect(conflicts(h)).toEqual([
      expect.objectContaining({ id: now, kind: 'fields', fields: [expect.objectContaining({ field: 'schedule' })] }),
    ]);
    expect(syncOf(h, where, 'hotel')?.held).toBe(now);
    expect(syncOf(h, where, 'hotel')?.folded).toBeUndefined();
    expect(await h.pass()).toEqual([]);
    expect(serverTask(h, ERRANDS.url, 'hotel')).toMatchObject({ url: 'https://cloud.test', due: '2026-12-28' });

    await h.center.resolve(now, { kind: 'fields', choices: { schedule: 'cloud' } });
    expect(await h.pass()).toEqual([]);
    const href = choice === 'mine' ? PERSONAL.url : ERRANDS.url;
    expect(serverTask(h, href, 'hotel')).toMatchObject({ url: 'https://mine.test', due: '2026-12-28' });
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a subtask held on its own conflict, folded again on a newer cloud copy, shows the newer cloud value', async () => {
    const { h, personal, clash } = await clashed(moveHotelDue, hotelDue, heldOnUrl);
    await h.pass(); // its conflict follows the row to Personal
    const own = conflictId({ kind: 'list', id: personal }, 'hotel', 'fields');
    const url = () => conflicts(h).find((c) => c.id === own)?.fields?.find((f) => f.field === 'url');
    expect(url()).toEqual(expect.objectContaining({ mine: 'https://mine.test', cloud: 'https://cloud.test' }));

    h.todos.tamper(HOTEL_ICS, (ics) => ics.replace('URL:https://cloud.test', 'URL:https://cloud2.test'));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(syncOf(h, personal, 'hotel')?.held).toBe(own);
    expect(url()).toEqual(expect.objectContaining({ mine: 'https://mine.test', cloud: 'https://cloud2.test' }));
    expect(conflicts(h).map((c) => c.id).sort()).toEqual([clash, own].sort());

    // Answered with the cloud's value, the newer one is kept.
    await h.center.resolve(clash, { kind: 'option', option: 'mine' });
    await h.center.resolve(own, { kind: 'fields', choices: { url: 'cloud' } });
    expect(rowOf(h, personal, 'hotel')?.data.task.url).toBe('https://cloud2.test');
  });

  it('a pass while a resolution records the folded clash it released: the conflict stays, nothing is overwritten', async () => {
    const { h, personal, clash } = await clashed(moveHotelDue, hotelDue, heldOnUrl);
    await h.pass();
    await h.center.resolve(clash, { kind: 'option', option: 'mine' });
    const old = conflictId({ kind: 'list', id: personal }, 'hotel', 'fields');
    const record = h.center.record.bind(h.center);
    jest.spyOn(h.center, 'record').mockImplementationOnce(async (conflict) => {
      expect(await h.pass()).toEqual([]); // the pass meets the released subtask too
      await record(conflict);
    });
    await h.center.resolve(old, { kind: 'fields', choices: { url: 'mine' } });

    expect(conflicts(h)).toEqual([
      expect.objectContaining({ id: old, kind: 'fields', fields: [expect.objectContaining({ field: 'schedule' })] }),
    ]);
    expect(syncOf(h, personal, 'hotel')?.held).toBe(old);
    expect(await h.pass()).toEqual([]);
    expect(await h.pass()).toEqual([]);
    expect(serverTask(h, ERRANDS.url, 'hotel').due).toBe('2026-12-28');
    expect(conflicts(h).map((c) => c.id)).toEqual([old]);
  });

  it('a folded subtask whose hold ends without a choice asks before anything of it is sent', async () => {
    const { h, personal, clash } = await clashed(moveHotelDue, hotelDue, heldOnUrl);
    await h.pass();
    await h.center.resolve(clash, { kind: 'option', option: 'mine' });
    const old = conflictId({ kind: 'list', id: personal }, 'hotel', 'fields');
    await h.center.drop(old); // lost: the next pass releases the hold

    expect(await h.pass()).toEqual([]);
    expect(serverTask(h, ERRANDS.url, 'hotel').due).toBe('2026-12-28');
    expect(conflicts(h)).toEqual([
      expect.objectContaining({ id: old, kind: 'fields', fields: [expect.objectContaining({ field: 'schedule' })] }),
    ]);
    expect(syncOf(h, personal, 'hotel')?.held).toBe(old);
    expect(syncOf(h, personal, 'hotel')?.folded).toBeUndefined();
  });

  it.each(['mine', 'cloud'] as const)(
    '%s: a folded title the cloud changes again before the choice makes no early copy and is not overwritten',
    async (choice) => {
      const { h, personal, errands, clash } = await clashed(renameHotel, hotelTitle);
      h.todos.tamper(HOTEL_ICS, (ics) => ics.replace('SUMMARY:Book cheap hotel', 'SUMMARY:Book luxury hotel'));
      expect(writes((await passCalls(h)).calls)).toEqual([]);

      // Still undecided: no copy, no notice, no hold of its own; the folded clash has the newer cloud text.
      expect(titlesIn(h, personal).filter((title) => title.includes('(copy)'))).toEqual([]);
      expect(serverTitles(h, PERSONAL.url)).toEqual([]); // nothing sent: the MOVE found the clash
      expect(h.notices).toEqual([]);
      expect(conflicts(h).map((c) => c.id)).toEqual([clash]);
      expect(syncOf(h, personal, 'hotel')?.held).toBeUndefined();
      expect(syncOf(h, personal, 'hotel')?.folded).toEqual([
        expect.objectContaining({ field: 'title', base: 'Book hotel', mine: 'Book beach hotel', cloud: 'Book luxury hotel' }),
      ]);
      expect(rowOf(h, personal, 'hotel')?.data.task.title).toBe('Book beach hotel');

      await h.center.resolve(clash, { kind: 'option', option: choice });
      const where = choice === 'mine' ? personal : errands;
      const href = choice === 'mine' ? PERSONAL.url : ERRANDS.url;
      expect(rowOf(h, where, 'hotel')?.data.task.title).toBe('Book luxury hotel');
      expect(titlesIn(h, where).filter((title) => title.includes('(copy)'))).toEqual(['Book beach hotel (copy)']);
      expect(h.notices).toEqual([{ listId: where, message: copyNotice('Book hotel', 'Book beach hotel (copy)') }]);

      expect(await h.pass()).toEqual([]);
      expect(serverTask(h, href, 'hotel').title).toBe('Book luxury hotel');
      const copies = [...serverTitles(h, PERSONAL.url), ...serverTitles(h, ERRANDS.url)].filter((title) => title.includes('(copy)'));
      expect(copies).toEqual(['Book beach hotel (copy)']);
      expect(serverTitles(h, href)).toContain('Book beach hotel (copy)');
      expect(conflicts(h)).toEqual([]);
      expect(writes((await passCalls(h)).calls)).toEqual([]);
      expect(h.notices).toHaveLength(1);
    },
  );

  it('a subtask folded without a clash that clashes later, before the choice, makes no early copy', async () => {
    const { h, personal, clash } = await clashed(() => undefined, hotelTitle);
    expect(syncOf(h, personal, 'hotel')?.folded).toBeUndefined();
    renameHotel(h, personal);
    h.todos.tamper(HOTEL_ICS, (ics) => ics.replace('SUMMARY:Book cheap hotel', 'SUMMARY:Book luxury hotel'));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(titlesIn(h, personal).filter((title) => title.includes('(copy)'))).toEqual([]);
    expect(h.notices).toEqual([]);
    expect(syncOf(h, personal, 'hotel')?.held).toBeUndefined();
    expect(syncOf(h, personal, 'hotel')?.folded).toEqual([
      expect.objectContaining({ field: 'title', base: 'Book cheap hotel', mine: 'Book beach hotel', cloud: 'Book luxury hotel' }),
    ]);

    await h.center.resolve(clash, { kind: 'option', option: 'mine' });
    expect(rowOf(h, personal, 'hotel')?.data.task.title).toBe('Book luxury hotel');
    expect(titlesIn(h, personal).filter((title) => title.includes('(copy)'))).toEqual(['Book beach hotel (copy)']);
    expect(h.notices).toEqual([{ listId: personal, message: copyNotice('Book cheap hotel', 'Book beach hotel (copy)') }]);
  });

  it('a moveClash survives the cloud changing a folded scalar field of the held task again: the location is still asked', async () => {
    const TRIP_ICS = `${ERRANDS.url}trip.ics`;
    const { h, work, personal } = await setup(HOTEL, [], []);
    move(h, work, 'trip', personal);
    h.edit((tx) => void updateTask(tx, personal, 'trip', { url: 'https://mine.test' }));
    cloudMove(h, WORK.url, 'trip', ERRANDS.url);
    cloudMove(h, WORK.url, 'hotel', ERRANDS.url);
    h.todos.tamper(TRIP_ICS, (ics) => ics.replace('SUMMARY:Plan trip', 'SUMMARY:Plan trip\r\nURL:https://cloud.test'));
    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE trip.ics']);
    const clash = conflictId({ kind: 'list', id: personal }, 'trip', 'moveClash');
    expect(syncOf(h, personal, 'trip')?.held).toBe(clash);

    h.todos.tamper(TRIP_ICS, (ics) => ics.replace('URL:https://cloud.test', 'URL:https://cloud2.test'));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(conflicts(h).map((c) => c.id)).toEqual([clash]);
    expect(syncOf(h, personal, 'trip')?.held).toBe(clash);
    expect(syncOf(h, personal, 'trip')?.folded).toEqual([
      expect.objectContaining({ field: 'url', mine: 'https://mine.test', cloud: 'https://cloud2.test' }),
    ]);
    expect(rowOf(h, personal, 'trip')?.data.task.url).toBe('https://mine.test');

    await h.center.resolve(clash, { kind: 'option', option: 'mine' });
    const fields = conflictId({ kind: 'list', id: personal }, 'trip', 'fields');
    expect(conflicts(h)).toEqual([
      expect.objectContaining({ id: fields, fields: [expect.objectContaining({ field: 'url', cloud: 'https://cloud2.test' })] }),
    ]);
    await h.center.resolve(fields, { kind: 'fields', choices: { url: 'cloud' } });
    expect(await h.pass()).toEqual([]);
    expect(serverTask(h, PERSONAL.url, 'trip').url).toBe('https://cloud2.test');
    expect(serverUids(h, ERRANDS.url)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a failed write applying a moveClash choice leaves no orphan conflicts', async () => {
    const { h, personal, clash } = await clashed(moveHotelDue, hotelDue);
    jest.spyOn(h.store, 'transact').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    await expect(h.center.resolve(clash, { kind: 'option', option: 'mine' })).rejects.toThrow('disk full');
    expect(conflicts(h).map((c) => c.id)).toEqual([clash]);
    expect(syncOf(h, personal, 'trip')?.held).toBe(clash);
    expect(syncOf(h, personal, 'hotel')?.held).toBeUndefined();

    await h.center.resolve(clash, { kind: 'option', option: 'mine' });
    expect(conflicts(h).map((c) => c.id)).toEqual([conflictId({ kind: 'list', id: personal }, 'hotel', 'fields')]);
  });

  it('a pass between recording a folded ask and its hold keeps the cloud value: the ask survives or is asked again', async () => {
    const { h, personal, clash } = await clashed(moveHotelDue, hotelDue);
    const ask = conflictId({ kind: 'list', id: personal }, 'hotel', 'fields');
    const record = h.center.record.bind(h.center);
    let injected = false;
    jest.spyOn(h.center, 'record').mockImplementation(async (conflict) => {
      await record(conflict);
      if (!injected && conflict.id === ask) {
        injected = true;
        expect(await h.pass()).toEqual([]); // ends right between the ask and its hold
      }
    });
    await h.center.resolve(clash, { kind: 'option', option: 'mine' });
    expect(injected).toBe(true);
    const heldBy = (cid: string) => [...h.store.getState().tables.tasks.values()].some((row) => row.sync?.held === cid);
    for (const conflict of conflicts(h)) expect([conflict.id, heldBy(conflict.id)]).toEqual([conflict.id, true]);

    for (let i = 0; i < 3; i++) expect(await h.pass()).toEqual([]);
    expect(conflicts(h).map((c) => c.id)).toEqual([ask]);
    expect(syncOf(h, personal, 'hotel')?.held).toBe(ask);
    expect(serverTask(h, ERRANDS.url, 'hotel').due).toBe('2026-12-28');
  });

  it('a choice written while a pass\'s drop of its ask is still being stored keeps the cloud value', async () => {
    const { h, personal, clash } = await clashed(moveHotelDue, hotelDue);
    const ask = conflictId({ kind: 'list', id: personal }, 'hotel', 'fields');
    // The sweep's delete of the ask waits on storage until the choice has written.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const dropping = new Promise<void>((resolve) => (reached = resolve));
    const batch = h.records.batch.bind(h.records);
    jest.spyOn(h.records, 'batch').mockImplementation(async (puts, deletes = []) => {
      if (deletes.includes(`conflict/${ask}`)) {
        reached();
        await gate;
      }
      return batch(puts, deletes);
    });
    const record = h.center.record.bind(h.center);
    let pass: Promise<string[]> | undefined;
    jest.spyOn(h.center, 'record').mockImplementation(async (conflict) => {
      await record(conflict);
      if (!pass && conflict.id === ask) {
        pass = h.pass(); // its sweep starts dropping the ask, unheld so far
        await dropping;
        setTimeout(release, 0); // stored only after the choice has written (its write runs in microtasks)
      }
    });
    await h.center.resolve(clash, { kind: 'option', option: 'mine' });
    expect(await pass).toEqual([]);
    const heldBy = (cid: string) => [...h.store.getState().tables.tasks.values()].some((row) => row.sync?.held === cid);
    for (const conflict of conflicts(h)) expect([conflict.id, heldBy(conflict.id)]).toEqual([conflict.id, true]);
    expect(syncOf(h, personal, 'hotel')?.held === undefined || conflicts(h).some((c) => c.id === syncOf(h, personal, 'hotel')?.held)).toBe(true);

    for (let i = 0; i < 3; i++) expect(await h.pass()).toEqual([]);
    expect(conflicts(h).map((c) => c.id)).toEqual([ask]);
    expect(syncOf(h, personal, 'hotel')?.held).toBe(ask);
    expect(serverTask(h, ERRANDS.url, 'hotel').due).toBe('2026-12-28');
  });

  it('a crash between recording folded asks and the choice write leaves every remaining conflict held', async () => {
    const { h, personal, clash } = await clashed(moveHotelDue, hotelDue);
    const ask = conflictId({ kind: 'list', id: personal }, 'hotel', 'fields');
    // The app stops right after the asks were stored: neither the choice write nor its cleanup runs.
    jest.spyOn(h.store, 'transact').mockImplementationOnce(() => {
      throw new Error('crash');
    });
    const drop = jest.spyOn(h.center, 'dropIf').mockRejectedValue(new Error('crash'));
    await expect(h.center.resolve(clash, { kind: 'option', option: 'mine' })).rejects.toThrow('crash');
    drop.mockRestore();
    expect(conflicts(h).map((c) => c.id).sort()).toEqual([clash, ask].sort());

    await h.restart();
    const heldBy = (cid: string) => [...h.store.getState().tables.tasks.values()].some((row) => row.sync?.held === cid);
    expect(await h.pass()).toEqual([]);
    expect(conflicts(h).length).toBeGreaterThan(0);
    for (const conflict of conflicts(h)) expect([conflict.id, heldBy(conflict.id)]).toEqual([conflict.id, true]);
    expect(syncOf(h, personal, 'hotel')?.folded).toEqual([expect.objectContaining({ field: 'schedule' })]);

    // The choice asks again, held.
    await h.center.resolve(clash, { kind: 'option', option: 'mine' });
    expect(conflicts(h).map((c) => c.id)).toEqual([ask]);
    expect(syncOf(h, personal, 'hotel')?.held).toBe(ask);
    expect(await h.pass()).toEqual([]);
    expect(serverTask(h, ERRANDS.url, 'hotel').due).toBe('2026-12-28');
  });

  it('dropUnheld and a hold racing it never leave a row held on a missing conflict', async () => {
    const { h, personal } = await clashed(moveHotelDue, hotelDue);
    const owner = { kind: 'list', id: personal } as const;
    const ask = conflictId(owner, 'hotel', 'fields');
    const ctx = { store: h.store, center: h.center } as unknown as EngineContext;
    const record = () => h.center.record({ id: ask, owner, object: { type: 'task', key: 'hotel', title: 'Book hotel', where: 'Personal' }, kind: 'fields', fields: [] });
    const hotel = () => [...h.store.getState().tables.tasks].find(([, row]) => row.data.listId === personal && row.data.task.uid === 'hotel')!;
    const holdIfThere = () => h.store.transact((tx) => {
      const [id, row] = hotel();
      if (h.center.has(ask)) tx.setSync('tasks', id, { ...row.sync!, held: ask });
    }, { source: 'sync' });
    const gated = () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const batch = h.records.batch.bind(h.records);
      jest.spyOn(h.records, 'batch').mockImplementationOnce(async (puts, deletes) => {
        await gate;
        return batch(puts, deletes);
      });
      return release;
    };

    // The drop's turn comes first: the record is gone at once, so the hold doesn't happen.
    await record();
    let release = gated();
    let dropping = dropUnheld(ctx, [ask]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    holdIfThere();
    release();
    await dropping;
    expect(h.center.has(ask)).toBe(false);
    expect(hotel()[1].sync?.held).toBeUndefined();

    // The hold lands first: the drop sees it at its turn and the conflict stays.
    await record();
    release = gated();
    holdIfThere();
    dropping = dropUnheld(ctx, [ask]);
    release();
    await dropping;
    expect(h.center.has(ask)).toBe(true);
    expect(hotel()[1].sync?.held).toBe(ask);
  });

  it('dropUnheld drops only unheld conflicts', async () => {
    const { h, personal, clash } = await clashed(moveHotelDue, hotelDue);
    const owner = { kind: 'list', id: personal } as const;
    const loose = conflictId(owner, 'loose', 'fields');
    await h.center.record({ id: loose, owner, object: { type: 'task', key: 'loose', title: 'Loose', where: 'Personal' }, kind: 'fields', fields: [] });
    const ctx = { store: h.store, center: h.center } as unknown as EngineContext;

    await dropUnheld(ctx, [clash, loose, conflictId(owner, 'unknown', 'fields')]);
    expect(conflicts(h).map((c) => c.id)).toEqual([clash]);
    expect(syncOf(h, personal, 'trip')?.held).toBe(clash);
  });
});

describe('moves: a held or refused move out holds its list\'s delete', () => {
  const listed = async (h: Harness) => (await h.lists.listTaskLists()).map((info) => info.url);
  const readOnly = (h: Harness, listId: string) => conflicts(h).find((c) => c.id === conflictId({ kind: 'collections' }, listId, 'readOnly'));

  it('a refused subtask move holds the list delete; Try Again sends the move, then the delete', async () => {
    const { h, work, personal } = await setup([t('p', 'Parent'), t('c', 'Child', under('p'))]);
    move(h, work, 'p', personal);
    h.todos.failNext = (call) => (call === 'MOVE c.ics' ? new HttpError('Moving the task failed (HTTP 409)', 409) : false);
    await h.pass();
    expect(syncOf(h, personal, 'c')?.refused).toBeDefined();
    expect(serverUids(h, PERSONAL.url)).toEqual(['p']);

    h.edit((tx) => deleteList(tx, work));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(await listed(h)).toContain(WORK.url);
    const conflict = readOnly(h, personal);
    expect(conflict?.detail).toEqual(expect.objectContaining({ reason: 'refused' }));

    await h.center.resolve(conflict!.id, { kind: 'option', option: 'retry' });
    await h.pass();
    await h.pass();
    expect(await listed(h)).not.toContain(WORK.url);
    expect(serverUids(h, PERSONAL.url)).toEqual(['c', 'p']);
    expect(serverTask(h, PERSONAL.url, 'c').parentUid).toBe('p');
    expect(rowsWithUid(h, 'c')).toHaveLength(1);
    expect(rowOf(h, personal, 'c')?.data.task.parentUid).toBe('p');
    expect(dirty(h, personal, 'c')).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('a held subtask move holds the list delete; choosing the cloud sends the move, then the delete', async () => {
    const link = (name: string) => `https://${name}.test`;
    const { h, work, personal } = await setup([t('p', 'Parent'), t('c', 'Child', { ...under('p'), URL: link('milk') })]);
    move(h, work, 'p', personal);
    h.edit((tx) => void updateTask(tx, personal, 'c', { url: link('oat') }));
    h.todos.tamper(`${WORK.url}c.ics`, (ics) => ics.replace(/^URL[;:].*$/m, `URL:${link('soy')}`));
    await h.pass();
    const cid = conflictId({ kind: 'list', id: personal }, 'c', 'fields');
    expect(syncOf(h, personal, 'c')?.held).toBe(cid);

    h.edit((tx) => deleteList(tx, work));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(await listed(h)).toContain(WORK.url);

    await h.center.resolve(cid, { kind: 'fields', choices: { url: 'cloud' } });
    await h.pass();
    await h.pass();
    expect(await listed(h)).not.toContain(WORK.url);
    expect(serverUids(h, PERSONAL.url)).toEqual(['c', 'p']);
    expect(serverTask(h, PERSONAL.url, 'c').url).toBe(link('soy'));
    expect(rowsWithUid(h, 'c')).toHaveLength(1);
    expect(rowOf(h, personal, 'c')?.data.task.url).toBe(link('soy'));
    expect(dirty(h, personal, 'c')).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('a refused move whose list is deleted: Discard My Change keeps the task where it is, as a create', async () => {
    const { h, work, personal } = await setup([t('milk', 'Milk'), t('bread', 'Bread')]);
    move(h, work, 'milk', personal);
    rename(h, personal, 'milk', 'Oat milk');
    h.todos.failNext = (call) => (call === 'MOVE milk.ics' ? new HttpError('Moving the task failed (HTTP 409)', 409) : false);
    await h.pass();
    expect(syncOf(h, personal, 'milk')?.refused).toBeDefined();

    h.edit((tx) => deleteList(tx, work));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    const conflict = readOnly(h, personal);
    expect(conflict).toBeDefined();

    // Its home list is going: the task stays in Personal (the edit rolled back) and is created there.
    await h.center.resolve(conflict!.id, { kind: 'option', option: 'discard' });
    expect(rowOf(h, personal, 'milk')?.data.task.title).toBe('Milk');
    await h.pass();
    await h.pass();
    expect(await listed(h)).not.toContain(WORK.url);
    expect(serverUids(h, PERSONAL.url)).toEqual(['milk']);
    expect(serverTask(h, PERSONAL.url, 'milk').title).toBe('Milk');
    expect(rowsWithUid(h, 'milk')).toHaveLength(1);
    expect(rowsWithUid(h, 'bread')).toHaveLength(0);
    expect(dirty(h, personal, 'milk')).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('a subtask waiting on its parent\'s refused move counts with it: Discard My Change lets the delete go', async () => {
    const { h, work, personal } = await setup([t('p', 'Parent'), t('c', 'Child', under('p'))]);
    move(h, work, 'p', personal);
    h.todos.failNext = (call) => (call === 'MOVE p.ics' ? new HttpError('Moving the task failed (HTTP 409)', 409) : false);
    await h.pass();
    expect(syncOf(h, personal, 'p')?.refused).toBeDefined();

    h.edit((tx) => deleteList(tx, work));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    const conflict = readOnly(h, personal);
    expect(conflict).toBeDefined();

    await h.center.resolve(conflict!.id, { kind: 'option', option: 'discard' });
    // The parent is created here, then the subtask moves under it, then the delete goes.
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new p']);
    expect(writes((await passCalls(h)).calls)).toEqual(['MOVE c.ics']);
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE work/']);
    expect(await listed(h)).not.toContain(WORK.url);
    expect(serverUids(h, PERSONAL.url)).toEqual(['c', 'p']);
    expect(serverTask(h, PERSONAL.url, 'c').parentUid).toBe('p');
    expect(rowsWithUid(h, 'p')).toHaveLength(1);
    expect(rowsWithUid(h, 'c')).toHaveLength(1);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('moves: part 6 residuals', () => {
  const place = (h: Harness, listId: string, uid: string, parentUid: string) => h.edit((tx) => {
    const rid = tx.state().index.taskIdByUid.get(listId)!.get(uid)!;
    const row = tx.get('tasks', rid)!;
    tx.put('tasks', rid, { ...row.data, task: { ...row.data.task, parentUid } });
  });

  it('a moveClash resolution lifts orphans in its own transaction', async () => {
    const { h, work, personal } = await setup([t('trip', 'Plan trip'), t('hotel', 'Book hotel', under('trip'))], [t('p', 'Parent')], []);
    // Moved alone to Personal, under its Parent there; the cloud moved it to Errands.
    move(h, work, 'hotel', personal);
    place(h, personal, 'hotel', 'p');
    cloudMove(h, WORK.url, 'hotel', ERRANDS.url);
    await h.pass();
    const clash = conflictId({ kind: 'list', id: personal }, 'hotel', 'moveClash');
    expect(syncOf(h, personal, 'hotel')?.held).toBe(clash);
    // The cloud deletes the Parent: the held task stays under it until its hold ends.
    h.todos.tamperDelete(`${PERSONAL.url}p.ics`);
    expect(await h.pass()).toEqual([]);
    expect(rowOf(h, personal, 'p')).toBeUndefined();
    expect(rowOf(h, personal, 'hotel')?.data.task.parentUid).toBe('p');

    await h.center.resolve(clash, { kind: 'option', option: 'mine' });
    expect(rowOf(h, personal, 'hotel')?.data.task.parentUid).toBeUndefined();
    expect(await h.pass()).toEqual([]);
    expect(serverTask(h, PERSONAL.url, 'hotel').parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('Try Again lifts orphans in its own transaction', async () => {
    const { h, work } = await setup([t('p', 'Parent'), t('c', 'Child')]);
    place(h, work, 'c', 'p');
    h.todos.failNext = (call) => (call === 'PUT c.ics' ? new HttpError('Forbidden', 403) : false);
    await h.pass();
    expect(syncOf(h, work, 'c')?.refused).toBeDefined();
    // The cloud deletes the Parent: the refused task stays under it until Try Again.
    h.todos.tamperDelete(`${WORK.url}p.ics`);
    expect(await h.pass()).toEqual([]);
    expect(rowOf(h, work, 'p')).toBeUndefined();
    expect(rowOf(h, work, 'c')?.data.task.parentUid).toBe('p');

    await h.center.resolve(conflictId({ kind: 'collections' }, work, 'readOnly'), { kind: 'option', option: 'retry' });
    expect(rowOf(h, work, 'c')?.data.task.parentUid).toBeUndefined();
    expect(await h.pass()).toEqual([]);
    expect(serverTask(h, WORK.url, 'c').parentUid).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });
});
