import { parseTodo, type Task, type TaskRecord } from '../../../model';
import { OfflineError } from '../../errors';
import { moveTasks, updateTask } from '../../store/lists';
import type { Row } from '../../store/types';
import { conflictId, type Conflict } from '../../sync/conflicts';
import { todoIcs } from '../../__tests__/helpers/caldav';
import { taskDirty, type TaskSync } from '../types';
import { harness, PERSONAL, WORK, type Harness } from './harness';

/**
 * Decision 13 for reminders: a complex clash (a text field, or two or more fields) is not asked
 * about. The original takes the cloud's values for the clashing fields; my version becomes a new
 * "… (copy)" reminder right after it, made in the same transaction and sent like any create, with
 * a one-time notice (docs/conflicts.md #3, #4, #51; Review Focus 1 and 3).
 */

type Fields = Record<string, string>;

const t = (uid: string, title: string, extra: Fields = {}): Fields => ({ UID: uid, SUMMARY: title, ...extra });
const order = (n: number): Fields => ({ 'X-APPLE-SORT-ORDER': String(n) });
const url = (uid: string, list = WORK.url) => `${list}${uid}.ics`;
const owner = (listId: string) => ({ kind: 'list', id: listId }) as const;
const notice = '"Trip" changed here and in the cloud in ways that can\u2019t be merged. Yours is now "Trip (copy)".';

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const writes = (calls: string[]) => calls.filter((c) => /^(PUT|DELETE|MOVE)/.test(c));
const serverTask = (h: Harness, uid: string) => parseTodo(h.todos.objects.get(url(uid))!.ics)!.task;
/** The server's tasks in Work, by sort order. */
const serverTasks = (h: Harness): Task[] =>
  [...h.todos.objects]
    .filter(([u]) => u.startsWith(WORK.url) && !u.slice(WORK.url.length).includes('/'))
    .map(([, o]) => parseTodo(o.ics)!.task)
    .sort((a, b) => a.sortOrder - b.sortOrder);
const serverCopy = (h: Harness) => serverTasks(h).find((x) => x.title === 'Trip (copy)');

function rowOf(h: Harness, listId: string, uid: string): Row<TaskRecord> | undefined {
  return [...h.store.getState().tables.tasks.values()].find((r) => r.data.listId === listId && r.data.task.uid === uid);
}
const rowsIn = (h: Harness, listId: string) => [...h.store.getState().tables.tasks.values()].filter((r) => r.data.listId === listId);
const copies = (h: Harness, listId: string) => rowsIn(h, listId).filter((r) => r.data.task.title === 'Trip (copy)');
const syncOf = (h: Harness, listId: string, uid: string) => rowOf(h, listId, uid)?.sync as TaskSync | undefined;
const anyDirty = (h: Harness, listId: string) => rowsIn(h, listId).some((r) => taskDirty(r, WORK.url));

async function passCalls(h: Harness): Promise<{ calls: string[]; failures: string[] }> {
  const from = h.todos.calls.length;
  const failures = await h.pass();
  return { calls: h.todos.calls.slice(from), failures };
}

/** Work (and Personal) with the given server tasks, pulled by a first pass. */
async function setup(work: Fields[], personal: Fields[] = []) {
  const h = await harness();
  for (const fields of work) h.todos.seed(fields.UID, todoIcs({ DTSTAMP: '20261201T090000Z', ...fields }), WORK.url);
  for (const fields of personal) h.todos.seed(fields.UID, todoIcs({ DTSTAMP: '20261201T090000Z', ...fields }), PERSONAL.url);
  expect(await h.pass()).toEqual([]);
  return { h, id: h.listId('Work'), personal: h.listId('Personal') };
}

/** Another client changes the task's notes (and whatever else `more` adds). */
function cloudNotes(h: Harness, uid: string, notes: string, more = ''): void {
  h.todos.tamper(url(uid), (ics) => ics.replace(/^DESCRIPTION:.*$/m, `DESCRIPTION:${notes}${more}`));
}

const edit = (h: Harness, listId: string, uid: string, patch: Partial<Task>) => h.edit((tx) => void updateTask(tx, listId, uid, patch));

/** A user change of the task's parent or sort order (which `updateTask` leaves alone). */
function place(h: Harness, listId: string, uid: string, patch: Pick<Partial<Task>, 'parentUid' | 'sortOrder'>): void {
  h.edit((tx) => {
    const rid = tx.state().index.taskIdByUid.get(listId)!.get(uid)!;
    const row = tx.get('tasks', rid)!;
    tx.put('tasks', rid, { ...row.data, task: { ...row.data.task, ...patch } });
  });
}

/** The user moves the task to another list and its MOVE fails offline: it is left `moving`. */
async function stuckMove(h: Harness, from: string, uid: string, to: string): Promise<void> {
  h.edit((tx) => void moveTasks(tx, from, uid, to));
  h.todos.failNext = (call) => (call === `MOVE ${uid}.ics` ? new OfflineError() : false);
  expect(await h.pass()).toEqual(['offline']);
  expect(syncOf(h, to, uid)?.remote?.moving).toBeDefined();
}

describe('a complex reminder conflict keeps both versions (no conflict recorded)', () => {
  const trip = () => setup([t('m', 'Trip', { DESCRIPTION: 'Pack', ...order(1000) }), t('n', 'n', order(2000))]);

  it('the original keeps the cloud notes; mine become "(copy)" right after it', async () => {
    const { h, id } = await trip();
    cloudNotes(h, 'm', 'Pack shoes');
    edit(h, id, 'm', { notes: 'Pack socks' });
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);

    expect(serverTasks(h).map((x) => [x.title, x.notes])).toEqual([
      ['Trip', 'Pack shoes'],
      ['Trip (copy)', 'Pack socks'],
      ['n', undefined],
    ]);
    const [copy] = copies(h, id);
    expect(copy.data.task.uid).not.toBe('m');
    // The original is the cloud's copy now: only the copy is sent.
    expect(writes(calls)).toEqual([`PUT-new ${copy.data.task.uid}`]);
    expect(rowsIn(h, id)).toHaveLength(3);
    expect(rowOf(h, id, 'm')?.data.task).toMatchObject({ title: 'Trip', notes: 'Pack shoes' });
    expect(h.notices).toEqual([{ listId: id, message: notice }]);
    expect(conflicts(h)).toEqual([]);
    expect(syncOf(h, id, 'm')?.held).toBeUndefined();
    expect(anyDirty(h, id)).toBe(false);

    // Nothing more: no second copy, no second notice.
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(copies(h, id)).toHaveLength(1);
    expect(h.notices).toHaveLength(1);
  });

  it('the copy is an ordinary new reminder: unknown properties and stamps stay with the original', async () => {
    const { h, id } = await setup([t('m', 'Trip', { DESCRIPTION: 'Pack', 'X-OTHER;FOO=bar': 'keep', PRIORITY: '1', ...order(1000) })]);
    cloudNotes(h, 'm', 'Pack shoes');
    edit(h, id, 'm', { notes: 'Pack socks' });
    h.todos.failWhen = (call) => call.startsWith('PUT-new') && new OfflineError();
    expect(await h.pass()).toEqual(['offline']);
    // A create of its own: no origin, a claimed address in the list.
    const copy = copies(h, id)[0];
    expect(copy.origin).toBeUndefined();
    expect((copy.sync as TaskSync).remote).toEqual({ list: WORK.url, href: url(copy.data.task.uid) });
    expect(copy.data.task).not.toHaveProperty('createdAt');
    h.todos.failWhen = undefined;
    expect(await h.pass()).toEqual([]);

    const ics = h.todos.objects.get(url(copy.data.task.uid))!.ics;
    expect(ics).not.toContain('X-OTHER');
    expect(ics).not.toContain('PRIORITY');
    expect(h.todos.objects.get(url('m'))!.ics).toContain('X-OTHER;FOO=bar:keep');
    expect(h.todos.objects.get(url('m'))!.ics).toContain('PRIORITY:1');
  });

  it('two clashing scalar fields copy too', async () => {
    const { h, id } = await setup([t('m', 'Trip', { URL: 'https://a.test', 'DUE;VALUE=DATE': '20261226', ...order(1000) })]);
    h.todos.tamper(url('m'), (ics) => ics.replace('URL:https://a.test', 'URL:https://cloud.test').replace('20261226', '20261228'));
    edit(h, id, 'm', { url: 'https://mine.test', due: '2026-12-27' });
    expect(await h.pass()).toEqual([]);

    expect(serverTask(h, 'm')).toMatchObject({ url: 'https://cloud.test', due: '2026-12-28' });
    expect(serverCopy(h)).toMatchObject({ url: 'https://mine.test', due: '2026-12-27' });
    expect(conflicts(h)).toEqual([]);
    expect(h.notices.map((n) => n.message)).toEqual([notice]);
  });

  it('one clashing scalar field is still held on a fields conflict, named by the merged title', async () => {
    const { h, id } = await setup([t('m', 'Trip', { URL: 'https://a.test' })]);
    h.todos.tamper(url('m'), (ics) => ics.replace('URL:https://a.test', 'URL:https://cloud.test'));
    edit(h, id, 'm', { url: 'https://mine.test', title: 'Road trip' });
    expect(await h.pass()).toEqual([]);
    const cid = conflictId(owner(id), 'm', 'fields');
    expect(syncOf(h, id, 'm')?.held).toBe(cid);
    // The title merged on its own (only mine changed it): the conflict shows it.
    expect(conflicts(h)).toEqual([expect.objectContaining({ id: cid, object: expect.objectContaining({ title: 'Road trip' }) })]);
    expect(copies(h, id)).toEqual([]);
    expect(h.notices).toEqual([]);
  });

  it('siblings without a gap are renumbered and sent, the copy still right after the original', async () => {
    const { h, id } = await setup([t('m', 'Trip', { DESCRIPTION: 'Pack', ...order(1) }), t('n', 'n', order(2))]);
    cloudNotes(h, 'm', 'Pack shoes');
    edit(h, id, 'm', { notes: 'Pack socks' });
    const { calls } = await passCalls(h);
    expect(serverTasks(h).map((x) => x.title)).toEqual(['Trip', 'Trip (copy)', 'n']);
    expect(writes(calls)).toContain('PUT n.ics');
    expect(anyDirty(h, id)).toBe(false);
  });

  it('a clashing parent: the copy goes at the end under my parent, the original under the cloud one', async () => {
    const { h, id } = await setup([
      t('m', 'Trip', { DESCRIPTION: 'Pack', ...order(1) }), t('p', 'P', order(2)), t('q', 'Q', order(3)),
      t('c', 'C', { 'RELATED-TO;RELTYPE=PARENT': 'p', ...order(5000) }),
    ]);
    cloudNotes(h, 'm', 'Pack shoes', '\r\nRELATED-TO;RELTYPE=PARENT:q');
    edit(h, id, 'm', { notes: 'Pack socks' });
    place(h, id, 'm', { parentUid: 'p', sortOrder: 1 }); // first under P (before C) as I placed it
    expect(await h.pass()).toEqual([]);

    expect(serverTask(h, 'm')).toMatchObject({ notes: 'Pack shoes', parentUid: 'q' });
    expect(serverCopy(h)).toMatchObject({ notes: 'Pack socks', parentUid: 'p' });
    expect(copies(h, id)[0].data.task.parentUid).toBe('p');
    // At the end under P: after C, not where mine sat.
    expect(serverTasks(h).filter((x) => x.parentUid === 'p').map((x) => x.title)).toEqual(['C', 'Trip (copy)']);
    expect(serverCopy(h)!.sortOrder).toBeGreaterThan(serverTask(h, 'c').sortOrder);
    expect(anyDirty(h, id)).toBe(false);
  });

  it('a sibling with a MOVE that may have landed (remote.moving) is not renumbered or sent', async () => {
    const { h, id, personal } = await setup([t('m', 'Trip', { DESCRIPTION: 'Pack', ...order(1) })], [t('n', 'n')]);
    await stuckMove(h, personal, 'n', id);
    place(h, id, 'n', { sortOrder: 2 }); // right after Trip, no gap
    const moving = rowOf(h, id, 'n')!.data.task;
    cloudNotes(h, 'm', 'Pack shoes');
    edit(h, id, 'm', { notes: 'Pack socks' });
    // The MOVE fails again: the pass ends after the reads and moves, before anything else is sent.
    h.todos.failNext = (call) => (call === 'MOVE n.ics' ? new OfflineError() : false);
    expect(await h.pass()).toEqual(['offline']);

    expect(rowOf(h, id, 'n')!.data.task).toEqual(moving);
    expect(syncOf(h, id, 'n')?.remote?.moving).toBeDefined();
    expect(rowOf(h, id, 'm')!.data.task.sortOrder).toBe(1);
    expect(copies(h, id)[0].data.task.sortOrder).toBe(2);

    expect(await h.pass()).toEqual([]);
    expect(serverTask(h, 'm').sortOrder).toBe(1);
    expect(serverCopy(h)).toMatchObject({ notes: 'Pack socks', sortOrder: 2 });
  });

  it('a held sibling is not renumbered', async () => {
    const { h, id } = await setup([t('m', 'Trip', { DESCRIPTION: 'Pack', ...order(1) }), t('n', 'n', { URL: 'https://n.test', ...order(2) })]);
    h.todos.tamper(url('n'), (ics) => ics.replace('URL:https://n.test', 'URL:https://soy.test'));
    edit(h, id, 'n', { url: 'https://oat.test' });
    expect(await h.pass()).toEqual([]);
    const cid = conflictId(owner(id), 'n', 'fields');
    expect(syncOf(h, id, 'n')?.held).toBe(cid);
    const held = rowOf(h, id, 'n')!.data.task;

    cloudNotes(h, 'm', 'Pack shoes');
    edit(h, id, 'm', { notes: 'Pack socks' });
    expect(await h.pass()).toEqual([]);

    expect(syncOf(h, id, 'n')?.held).toBe(cid);
    expect(rowOf(h, id, 'n')!.data.task).toEqual(held);
    expect(serverTask(h, 'm').sortOrder).toBe(1);
    expect(serverCopy(h)).toMatchObject({ sortOrder: 2 });
  });

  it('a refused sibling is not renumbered', async () => {
    const { h, id } = await setup([t('m', 'Trip', { DESCRIPTION: 'Pack', ...order(1) }), t('n', 'n', order(2))]);
    edit(h, id, 'n', { title: 'n!' });
    // The server refused the rename (as `failed` marks it).
    h.store.transact((tx) => {
      const rid = tx.state().index.taskIdByUid.get(id)!.get('n')!;
      const sync = tx.raw('tasks', rid)!.sync as TaskSync;
      tx.setSync('tasks', rid, { ...sync, refused: { message: 'No.', attempts: 1 } });
    }, { source: 'sync' });
    const refused = rowOf(h, id, 'n')!.data.task;
    cloudNotes(h, 'm', 'Pack shoes');
    edit(h, id, 'm', { notes: 'Pack socks' });
    expect(await h.pass()).toEqual([]);

    expect(rowOf(h, id, 'n')!.data.task).toEqual(refused);
    expect(serverCopy(h)).toMatchObject({ sortOrder: 2 });
  });

  it('a copy whose parent has a MOVE that may have landed stays beside the original', async () => {
    const { h, id, personal } = await setup([t('m', 'Trip', { DESCRIPTION: 'Pack' }), t('q', 'Q')], [t('p', 'P')]);
    await stuckMove(h, personal, 'p', id);
    cloudNotes(h, 'm', 'Pack shoes', '\r\nRELATED-TO;RELTYPE=PARENT:q');
    edit(h, id, 'm', { notes: 'Pack socks' });
    place(h, id, 'm', { parentUid: 'p' });
    expect(await h.pass()).toEqual([]);

    const copy = copies(h, id)[0];
    expect(copy.data.task.parentUid).toBe('q');
    expect((copy.sync as TaskSync | undefined)?.remote?.moving).toBeUndefined();
    expect(serverCopy(h)).toMatchObject({ notes: 'Pack socks', parentUid: 'q' });
    expect(serverTask(h, 'm')).toMatchObject({ notes: 'Pack shoes', parentUid: 'q' });
  });

  it('Review Focus 3: subtasks stay with the original; the copy keeps the recurrence and has no subtasks', async () => {
    const { h, id } = await setup([
      t('m', 'Trip', { DESCRIPTION: 'Pack', 'DUE;VALUE=DATE': '20261226', RRULE: 'FREQ=WEEKLY', ...order(1000) }),
      t('s', 'Socks', { 'RELATED-TO;RELTYPE=PARENT': 'm', ...order(1000) }),
    ]);
    cloudNotes(h, 'm', 'Pack shoes');
    edit(h, id, 'm', { notes: 'Pack socks' });
    expect(await h.pass()).toEqual([]);

    const copy = serverCopy(h)!;
    expect(copy).toMatchObject({ notes: 'Pack socks', due: '2026-12-26', recurrence: { frequency: 'weekly', interval: 1 } });
    expect(serverTask(h, 'm')).toMatchObject({ notes: 'Pack shoes', recurrence: { frequency: 'weekly' } });
    expect(serverTask(h, 's').parentUid).toBe('m');
    expect(serverTasks(h).filter((x) => x.parentUid === copy.uid)).toEqual([]);
    const local = rowsIn(h, id).map((r) => r.data.task);
    expect(local.filter((x) => x.parentUid === 'm').map((x) => x.uid)).toEqual(['s']);
    expect(local.filter((x) => x.parentUid === copy.uid)).toEqual([]);
    expect(anyDirty(h, id)).toBe(false);
  });

  it('merging the same task again after another 412 makes no second copy', async () => {
    const { h, id } = await trip();
    cloudNotes(h, 'm', 'Pack shoes');
    const update = h.todos.updateTodo.bind(h.todos);
    let puts = 0;
    h.todos.updateTodo = (obj, ics) => {
      // The merged write (it carries my URL) meets one more cloud change.
      if (obj.url === url('m') && ++puts === 1) h.todos.tamper(url('m'), (s) => s.replace(/^SUMMARY:.*$/m, 'SUMMARY:Trip!'));
      return update(obj, ics);
    };
    edit(h, id, 'm', { notes: 'Pack socks', url: 'https://mine.test' });
    expect(await h.pass()).toEqual([]);

    expect(puts).toBe(2);
    expect(serverTasks(h).map((x) => x.title)).toEqual(['Trip!', 'Trip (copy)', 'n']);
    expect(serverTask(h, 'm')).toMatchObject({ notes: 'Pack shoes', url: 'https://mine.test' });
    expect(copies(h, id)).toHaveLength(1);
    expect(h.notices).toHaveLength(1);
    expect(anyDirty(h, id)).toBe(false);
  });

  it('a clash found at a 412 makes the copy there, and it is sent in the same pass', async () => {
    const { h, id } = await trip();
    const update = h.todos.updateTodo.bind(h.todos);
    let puts = 0;
    h.todos.updateTodo = (obj, ics) => {
      // The cloud changes the notes after the read, before my write lands.
      if (obj.url === url('m') && ++puts === 1) cloudNotes(h, 'm', 'Pack shoes');
      return update(obj, ics);
    };
    edit(h, id, 'm', { notes: 'Pack socks' });
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);

    const [copy] = copies(h, id);
    expect(writes(calls)).toEqual(['PUT m.ics', `PUT-new ${copy.data.task.uid}`]);
    expect(serverTasks(h).map((x) => [x.title, x.notes])).toEqual([
      ['Trip', 'Pack shoes'],
      ['Trip (copy)', 'Pack socks'],
      ['n', undefined],
    ]);
    expect(h.notices.map((n) => n.message)).toEqual([notice]);
    expect(anyDirty(h, id)).toBe(false);
  });

  it('a copy made at a 412 renumbers its siblings, and they are sent in the same pass', async () => {
    const { h, id } = await setup([t('m', 'Trip', { DESCRIPTION: 'Pack', ...order(1) }), t('n', 'n', order(2))]);
    const update = h.todos.updateTodo.bind(h.todos);
    let puts = 0;
    h.todos.updateTodo = (obj, ics) => {
      if (obj.url === url('m') && ++puts === 1) cloudNotes(h, 'm', 'Pack shoes');
      return update(obj, ics);
    };
    edit(h, id, 'm', { notes: 'Pack socks' });
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);

    const [copy] = copies(h, id);
    // The 412, the original again (renumbered too: there is no gap), the copy, then its sibling.
    expect(writes(calls)).toEqual(['PUT m.ics', 'PUT m.ics', `PUT-new ${copy.data.task.uid}`, 'PUT n.ics']);
    expect(serverTasks(h).map((x) => x.title)).toEqual(['Trip', 'Trip (copy)', 'n']);
    expect(anyDirty(h, id)).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a copy made by the hold check at a 412 (edited while its conflict was stored) is sent in the same pass, with its siblings', async () => {
    const { h, id } = await setup([t('m', 'Trip', { DESCRIPTION: 'Pack', URL: 'https://a.test', ...order(1) }), t('n', 'n', order(2))]);
    const update = h.todos.updateTodo.bind(h.todos);
    let puts = 0;
    h.todos.updateTodo = (obj, ics) => {
      if (obj.url === url('m') && ++puts === 1) cloudNotes(h, 'm', 'Pack shoes', '\r\nURL:https://cloud.test');
      return update(obj, ics);
    };
    h.todos.tamper(url('m'), (ics) => ics.replace(/^URL:.*\r\n/m, ''));
    expect(await h.pass()).toEqual([]);
    edit(h, id, 'm', { url: 'https://mine.test' });
    // One clashing field at the 412: held. While its conflict is stored the notes change here too.
    const record = h.center.record.bind(h.center);
    jest.spyOn(h.center, 'record').mockImplementationOnce(async (conflict) => {
      edit(h, id, 'm', { notes: 'Pack socks' });
      await record(conflict);
    });
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);

    const [copy] = copies(h, id);
    expect(copy.data.task).toMatchObject({ notes: 'Pack socks', url: 'https://mine.test' });
    expect(writes(calls)).toEqual(expect.arrayContaining([`PUT-new ${copy.data.task.uid}`, 'PUT n.ics']));
    expect(conflicts(h)).toEqual([]);
    expect(serverTasks(h).map((x) => x.title)).toEqual(['Trip', 'Trip (copy)', 'n']);
  });

  it('a read whose transaction fails after the copy was made shows no notice; the next pass makes the copy and its notice once', async () => {
    const { h, id } = await trip();
    cloudNotes(h, 'm', 'Pack shoes');
    edit(h, id, 'm', { notes: 'Pack socks' });
    const transact = h.store.transact.bind(h.store);
    let failed = false;
    const spy = jest.spyOn(h.store, 'transact').mockImplementation((fn, options) =>
      transact((tx) => {
        const result = fn(tx);
        // A later step of the same transaction throws once the copy is in it: nothing of it is stored.
        if (!failed && [...tx.state().tables.tasks.values()].some((r) => r.data.task.title === 'Trip (copy)')) {
          failed = true;
          throw new Error('disk full');
        }
        return result;
      }, options),
    );
    expect(await h.pass()).not.toEqual([]);
    expect(failed).toBe(true);
    spy.mockRestore();
    expect(copies(h, id)).toEqual([]);
    expect(h.notices).toEqual([]);

    expect(await h.pass()).toEqual([]);
    expect(copies(h, id)).toHaveLength(1);
    expect(h.notices).toEqual([{ listId: id, message: notice }]);
    expect(serverTasks(h).map((x) => x.title)).toEqual(['Trip', 'Trip (copy)', 'n']);
  });

  it('Review Focus 1: an unsent copy survives a restart and is sent once', async () => {
    const { h, id } = await trip();
    cloudNotes(h, 'm', 'Pack shoes');
    h.todos.failWhen = (call) => call.startsWith('PUT-new') && new OfflineError();
    edit(h, id, 'm', { notes: 'Pack socks' });
    expect(await h.pass()).toEqual(['offline']);
    expect(serverTasks(h)).toHaveLength(2);
    h.todos.failWhen = undefined;

    await h.restart();
    expect(copies(h, id)).toHaveLength(1);
    const uid = copies(h, id)[0].data.task.uid;
    expect(writes((await passCalls(h)).calls)).toEqual([`PUT-new ${uid}`]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);

    expect(serverTasks(h).map((x) => [x.title, x.notes])).toEqual([
      ['Trip', 'Pack shoes'],
      ['Trip (copy)', 'Pack socks'],
      ['n', undefined],
    ]);
    expect(copies(h, id)).toHaveLength(1);
    expect(anyDirty(h, id)).toBe(false);
  });

  it('Review Focus 1: a copy whose create answer was lost is adopted after a restart, not sent twice', async () => {
    const { h, id } = await trip();
    cloudNotes(h, 'm', 'Pack shoes');
    h.todos.failAfter = (call) => call.startsWith('PUT-new');
    edit(h, id, 'm', { notes: 'Pack socks' });
    expect(await h.pass()).toEqual(['offline']);
    expect(serverTasks(h)).toHaveLength(3);

    await h.restart();
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(serverTasks(h).map((x) => x.title)).toEqual(['Trip', 'Trip (copy)', 'n']);
    expect(copies(h, id)).toHaveLength(1);
    expect(anyDirty(h, id)).toBe(false);
  });
});

describe('part 6 residuals', () => {
  it('a held row meeting a complex clash makes a copy and is released', async () => {
    const { h, id } = await setup([t('m', 'Trip', { URL: 'https://a.test', DESCRIPTION: 'Pack', ...order(1000) })]);
    h.todos.tamper(url('m'), (ics) => ics.replace('URL:https://a.test', 'URL:https://cloud.test'));
    edit(h, id, 'm', { url: 'https://mine.test' });
    expect(await h.pass()).toEqual([]);
    const cid = conflictId(owner(id), 'm', 'fields');
    expect(syncOf(h, id, 'm')?.held).toBe(cid);

    // The notes clash too: decision 13 keeps both versions, the held URL with them.
    cloudNotes(h, 'm', 'Pack shoes');
    edit(h, id, 'm', { notes: 'Pack socks' });
    expect(await h.pass()).toEqual([]);
    expect(syncOf(h, id, 'm')?.held).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(rowOf(h, id, 'm')?.data.task).toMatchObject({ url: 'https://cloud.test', notes: 'Pack shoes' });
    expect(serverTask(h, 'm')).toMatchObject({ url: 'https://cloud.test', notes: 'Pack shoes' });
    expect(serverCopy(h)).toMatchObject({ url: 'https://mine.test', notes: 'Pack socks' });
    expect(h.notices.map((n) => n.message)).toEqual([notice]);
    expect(anyDirty(h, id)).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(copies(h, id)).toHaveLength(1);
  });

  it('a held row whose conflict is gone meeting a complex clash never sends mine over the cloud value', async () => {
    const { h, id } = await setup([t('m', 'Trip', { URL: 'https://a.test', DESCRIPTION: 'Pack', ...order(1000) })]);
    h.todos.tamper(url('m'), (ics) => ics.replace('URL:https://a.test', 'URL:https://cloud.test'));
    edit(h, id, 'm', { url: 'https://mine.test' });
    expect(await h.pass()).toEqual([]);
    const cid = conflictId(owner(id), 'm', 'fields');
    expect(syncOf(h, id, 'm')?.held).toBe(cid);
    // The conflict is lost while the row stays held on it (nothing released it yet).
    await h.center.drop(cid);
    const has = h.center.has.bind(h.center);
    jest.spyOn(h.center, 'has').mockImplementation((key) => key === cid || has(key));

    cloudNotes(h, 'm', 'Pack shoes');
    edit(h, id, 'm', { notes: 'Pack socks' });
    expect(await h.pass()).toEqual([]);
    expect(syncOf(h, id, 'm')?.held).toBeUndefined();
    expect(rowOf(h, id, 'm')?.data.task).toMatchObject({ url: 'https://cloud.test', notes: 'Pack shoes' });
    expect(serverTask(h, 'm')).toMatchObject({ url: 'https://cloud.test', notes: 'Pack shoes' });
    expect(serverCopy(h)).toMatchObject({ url: 'https://mine.test', notes: 'Pack socks' });
  });
});
