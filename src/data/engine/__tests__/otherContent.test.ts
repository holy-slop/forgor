import { HttpError } from '../../errors';
import type { TaskListInfo } from '../../caldav/collections';
import { deleteList, deleteTasks, setListLocation, updateTask } from '../../store/lists';
import type { Conflict } from '../../sync/conflicts';
import { eventIcs } from '../../__tests__/helpers/caldav';
import { BACKEND, harness, PERSONAL, WORK, type Harness } from './harness';

/**
 * A Nextcloud calendar can hold events beside its reminders, which Forgor doesn't show: no path that
 * deletes a list on the server may take them along (docs/conflicts.md #56).
 */

const MIXED: TaskListInfo = { ...WORK, components: ['VEVENT', 'VTODO'] };

async function start(options: { event?: boolean; lists?: TaskListInfo[]; tasks?: string[] } = {}) {
  const h = await harness({ lists: options.lists ?? [MIXED, PERSONAL], tasks: { Work: options.tasks ?? ['Report', 'Call'] } });
  if (options.event !== false) h.todos.seed('ev', eventIcs('ev'), WORK.url);
  await h.pass();
  h.todos.calls.length = 0;
  return { h, id: h.listId('Work') };
}

const conflicts = (h: Harness) => h.center.getSnapshot().conflicts;
const deletes = (h: Harness) => h.todos.calls.filter((call) => call === 'DELETE work/');
const listed = async (h: Harness) => (await h.lists.listTaskLists()).map((list) => list.displayName);
const row = (h: Harness, id: string) => h.store.getState().tables.lists.get(id);
const titles = (h: Harness, id: string) => Object.values(h.store.getState().index.tasksByList.get(id) ?? {}).map((t) => t.title).sort();
const uidOf = (h: Harness, id: string, title: string) => h.task(id, title).data.task.uid;
const choose = (h: Harness, conflict: Conflict, option: string) => h.center.resolve(conflict.id, { kind: 'option', option });

/** Nothing was deleted on the server, and the list is back here as a synced one. */
async function expectKept(h: Harness, id: string, what: 'delete' | 'move') {
  expect(deletes(h)).toEqual([]);
  expect(await listed(h)).toContain('Work');
  expect([...h.todos.objects.keys()]).toContain(`${WORK.url}ev.ics`);
  expect(row(h, id)?.sync).toMatchObject({ backend: BACKEND, stays: what });
  expect(row(h, id)?.sync?.deleted).toBeUndefined();
  expect(row(h, id)?.sync?.relocating).toBeUndefined();
  expect(conflicts(h)).toMatchObject([{
    kind: 'readOnly', object: { type: 'list', key: id, title: 'Work' }, options: [{ id: 'retry', label: 'Keep List' }],
    detail: { reason: 'refused', holdsOther: what },
  }]);
}

it.each(['VEVENT', 'VJOURNAL'] as const)('Delete List: a list that holds a %s stays, whole, and says so', async (component) => {
  const { h, id } = await start({ event: false });
  h.todos.seed('ev', eventIcs('ev', component), WORK.url);
  h.edit((tx) => deleteList(tx, id));
  await h.pass();
  await expectKept(h, id, 'delete');
  expect(titles(h, id)).toEqual(['Call', 'Report']);
  // Keep List is the only answer, and nothing is sent for it.
  await choose(h, conflicts(h)[0], 'retry');
  await h.pass();
  expect(conflicts(h)).toEqual([]);
  expect(row(h, id)?.sync).not.toHaveProperty('stays');
  expect(deletes(h)).toEqual([]);
});

it('moving it to the device: it stays on the server, and changes made meanwhile are sent', async () => {
  const { h, id } = await start();
  h.edit((tx) => setListLocation(tx, id, null));
  h.edit((tx) => updateTask(tx, id, uidOf(h, id, 'Call'), { title: 'Call Ann' }));
  await h.pass();
  await expectKept(h, id, 'move');
  await h.pass();
  expect(h.cloudTask('Work', 'Call Ann')).toBeDefined();
  expect(conflicts(h)).toHaveLength(1); // until it is answered
});

it('deleted offline: refused when it is sent, with every unsent change still there', async () => {
  const { h, id } = await start({ tasks: ['Report', 'Call', 'Old'] });
  h.goOffline();
  h.edit((tx) => {
    updateTask(tx, id, uidOf(h, id, 'Call'), { title: 'Call Ann' });
    deleteTasks(tx, id, [uidOf(h, id, 'Old')], 'user');
    const rowId = tx.newId();
    tx.put('tasks', rowId, { id: rowId, listId: id, task: { uid: 'new-1', title: 'Never sent', tags: [], completed: false, sortOrder: 9 } });
  });
  h.edit((tx) => deleteList(tx, id));
  await h.pass();
  await h.restart();
  h.goOnline();
  h.todos.calls.length = 0;
  await h.pass();
  await expectKept(h, id, 'delete');
  expect(titles(h, id)).toEqual(['Call Ann', 'Never sent', 'Report']);
  await h.pass();
  expect(h.cloudTask('Work', 'Call Ann')).toBeDefined();
  expect(h.cloudTask('Work', 'Never sent')).toBeDefined();
  expect(h.cloudTask('Work', 'Old')).toBeUndefined(); // deleted before the list: still deleted
});

it('Delete Anyway doesn’t skip it, after a delete or a move', async () => {
  for (const what of ['delete', 'move'] as const) {
    const { h, id } = await start();
    h.edit((tx) => (what === 'delete' ? deleteList(tx, id) : setListLocation(tx, id, null)));
    let listings = 0;
    h.todos.failWhen = (call) => {
      // A delete: changed before the pass. A move: changed after its pull, before the listing right before the delete.
      if (call === 'PROPFIND' && ++listings === (what === 'delete' ? 1 : 2)) h.cloudEdit('Work', 'Call', (ics) => ics.replace('Call', 'Call Bob'));
      return false;
    };
    await h.pass();
    expect(conflicts(h)).toMatchObject([{ kind: 'containerDeleteChanged' }]);
    await choose(h, conflicts(h)[0], 'delete');
    await h.pass();
    await expectKept(h, id, what);
  }
});

it('a delete whose answer was lost, or that the app quit during, is checked again', async () => {
  const { h, id } = await start({ event: false });
  h.edit((tx) => setListLocation(tx, id, null));
  h.todos.failWhen = (call) => call === 'DELETE work/' && new HttpError('Server trouble (HTTP 500)', 500);
  await h.pass();
  expect(row(h, id)?.sync?.relocating).toMatchObject({ sent: true, attempts: 1 });
  h.todos.failWhen = undefined;
  h.todos.seed('ev', eventIcs('ev'), WORK.url);
  await h.restart();
  h.todos.calls.length = 0;
  await h.pass(); // the event moved the token: asked first
  await choose(h, conflicts(h)[0], 'delete');
  await h.pass();
  await expectKept(h, id, 'move');
});

it('a move the iOS version before this left behind (`force`, `sent`) is checked too', async () => {
  const { h, id } = await start();
  h.edit((tx) => tx.setSync('lists', id, { ...tx.raw('lists', id)!.sync!, relocating: { from: BACKEND, to: null, force: true, sent: true } }));
  await h.pass();
  await expectKept(h, id, 'move');
});

it.each([['a server error', 500], ['a refusal', 403], ['an unsupported report', 501]])(
  'a check that fails (%s) never leads to a DELETE: it counts as a failed attempt', async (_name, status) => {
    const { h, id } = await start();
    h.todos.failWhen = (call) => call.startsWith('REPORT-other') && new HttpError(`Check failed (HTTP ${status})`, status);
    h.edit((tx) => deleteList(tx, id));
    for (let i = 1; i < 5; i++) {
      await h.pass();
      expect(row(h, id)?.sync).toMatchObject({ attempts: i, deleted: { reason: 'user' } });
      expect(conflicts(h)).toEqual([]);
    }
    await h.pass();
    expect(conflicts(h)).toMatchObject([{ kind: 'readOnly', detail: { reason: 'refused' }, options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard' }] }]);
    expect(conflicts(h)[0].detail).not.toHaveProperty('holdsOther');
    expect(deletes(h)).toEqual([]);
    // Try Again checks again.
    h.todos.failWhen = undefined;
    await choose(h, conflicts(h)[0], 'retry');
    await h.pass();
    await expectKept(h, id, 'delete');
  });

it('offline during the check ends the pass, and counts nothing', async () => {
  const { h, id } = await start();
  h.todos.failWhen = (call) => call.startsWith('REPORT-other') && new TypeError('Network request failed');
  h.edit((tx) => deleteList(tx, id));
  expect(await h.pass()).toContain('offline');
  expect(row(h, id)?.sync?.attempts).toBeUndefined();
  expect(deletes(h)).toEqual([]);
});

it('a list already gone when it is checked is gone here too', async () => {
  const { h, id } = await start();
  h.todos.failWhen = (call) => call.startsWith('REPORT-other') && new HttpError('Missing (HTTP 404)', 404);
  h.edit((tx) => deleteList(tx, id));
  await h.pass();
  expect(row(h, id)).toBeUndefined();
  expect(deletes(h)).toEqual([]);
  expect(conflicts(h)).toEqual([]);
});

it('an empty calendar that could hold events is deleted, and moves', async () => {
  for (const what of ['delete', 'move'] as const) {
    const { h, id } = await start({ event: false });
    h.edit((tx) => (what === 'delete' ? deleteList(tx, id) : setListLocation(tx, id, null)));
    await h.pass();
    expect(h.todos.calls.filter((call) => call.endsWith(' work/'))).toEqual(['REPORT-other work/', 'DELETE work/']);
    expect(await listed(h)).not.toContain('Work');
    expect(conflicts(h)).toEqual([]);
  }
});

it.each(['delete', 'move'] as const)('an event moved into a list for reminders only by another client keeps it too (%s)', async (what) => {
  const { h, id } = await start({ lists: [WORK, PERSONAL] });
  h.edit((tx) => (what === 'delete' ? deleteList(tx, id) : setListLocation(tx, id, null)));
  await h.pass();
  await expectKept(h, id, what);
});

it('a list shared with the user says so', async () => {
  const { h, id } = await start({ lists: [{ ...MIXED, shared: true }, PERSONAL] });
  h.edit((tx) => deleteList(tx, id));
  await h.pass();
  await expectKept(h, id, 'delete');
  expect(conflicts(h)[0].detail).toMatchObject({ shared: true });
  await choose(h, conflicts(h)[0], 'retry');
  expect(row(h, id)?.sync).not.toHaveProperty('staysShared');
});

it('moved back to the account while the check is out: no DELETE, and it keeps syncing', async () => {
  const { h, id } = await start({ event: false });
  h.edit((tx) => setListLocation(tx, id, null));
  h.todos.failWhen = (call) => {
    if (call.startsWith('REPORT-other')) h.edit((tx) => setListLocation(tx, id, BACKEND));
    return false;
  };
  await h.pass();
  expect(deletes(h)).toEqual([]);
  h.edit((tx) => updateTask(tx, id, uidOf(h, id, 'Call'), { title: 'Call Ann' }));
  await h.pass();
  expect(row(h, id)?.sync?.relocating).toBeUndefined();
  expect(h.cloudTask('Work', 'Call Ann')).toBeDefined();
  expect(h.todos.calls.filter((call) => call.startsWith('MKCALENDAR'))).toEqual([]);
  expect(conflicts(h)).toEqual([]);
});

it('deleted here while the check of its move is out: the delete is its own, with its own check', async () => {
  const { h, id } = await start({ event: false });
  h.edit((tx) => setListLocation(tx, id, null));
  h.todos.failWhen = (call) => {
    if (call.startsWith('REPORT-other')) h.edit((tx) => deleteList(tx, id));
    return false;
  };
  await h.pass();
  expect(deletes(h)).toEqual([]);
  h.todos.failWhen = undefined;
  await h.pass();
  expect(h.todos.calls.filter((call) => call.endsWith(' work/'))).toEqual(['REPORT-other work/', 'REPORT-other work/', 'DELETE work/']);
  expect(row(h, id)).toBeUndefined();
});

it('deleted again after Keep List was not answered: asked anew once it is refused again', async () => {
  const { h, id } = await start();
  h.edit((tx) => deleteList(tx, id));
  await h.pass();
  h.edit((tx) => setListLocation(tx, id, null));
  expect(row(h, id)?.sync).not.toHaveProperty('stays');
  await h.pass();
  await expectKept(h, id, 'move');
});

it.each(['delete', 'move'] as const)('a list whose check never goes through says so (%s), and Try Again checks again', async (what) => {
  const { h, id } = await start({ event: false });
  h.edit((tx) => (what === 'delete' ? deleteList(tx, id) : setListLocation(tx, id, null)));
  h.todos.failWhen = (call) => (call.startsWith('REPORT-other') ? new HttpError('x', 500) : false);
  for (let i = 0; i < 5; i++) await h.pass();
  expect(deletes(h)).toEqual([]);
  expect(conflicts(h)).toMatchObject([{ kind: 'readOnly', detail: { unchecked: what } }]);
  h.todos.failWhen = (call) => (call.startsWith('DELETE') ? new HttpError('x', 403) : false);
  await choose(h, conflicts(h)[0], 'retry');
  await h.pass();
  expect(conflicts(h)).toMatchObject([{ kind: 'readOnly' }]);
  expect(conflicts(h)[0].detail).not.toHaveProperty('unchecked');
});
