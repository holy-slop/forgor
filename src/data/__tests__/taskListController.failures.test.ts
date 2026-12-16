import { AuthError, HttpError } from '../errors';
import { createTodoIcs, parseTodo, type Task } from '../../model';
import { MemoryTodoStore } from '../memoryStore';
import { TaskListController } from '../taskListController';

/**
 * Failed writes (FX3): persistent failures are list state (`error`, `refused`), one-off notices
 * are a queue of events. W8a2 review probes W2, W2b, W4, W4b and W5 are kept as regressions.
 */

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');
const LIST_URL = 'https://cloud.test/remote.php/dav/calendars/u/tasks/';

function t(uid: string, extra: Partial<Task> = {}): Task {
  return { uid, title: uid, tags: [], completed: false, sortOrder: 1, ...extra };
}

async function setup(...tasks: Task[]) {
  const store = new MemoryTodoStore(LIST_URL);
  for (const task of tasks) store.seed(task.uid, createTodoIcs(task, SEEDED));
  const c = new TaskListController(store, LIST_URL, { now: () => NOW });
  await c.refresh();
  store.calls.length = 0;
  return { store, c };
}

const refusedPut = (uid: string, status = 415) => (call: string) =>
  call === `PUT ${uid}.ics` && new HttpError('Unsupported Media Type', status);

describe('TaskListController: sync errors are dismissible state (W8a2 I2, W8g I3)', () => {
  it('W2: a failed write error can be dismissed and stays dismissed while the failure lasts', async () => {
    const { store, c } = await setup(t('m'));
    store.failWhen = (call) => call === 'PUT m.ics' && new HttpError('Service Unavailable', 503);
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    expect(c.getSnapshot().error).toBe('The server refused the request (HTTP 503).');
    c.dismissError();
    expect(c.getSnapshot().error).toBeUndefined();
    // Later snapshot updates and reads do not bring the same failure back.
    await c.refresh();
    await c.flush(); // the same write fails the same way again
    c.dispatch({ type: 'toggleCollapsed', uid: 'm' });
    expect(c.getSnapshot().error).toBeUndefined();
    // The edit itself is kept for the next attempt.
    expect(c.getSnapshot().pending).toBe(1);
    expect(c.getSnapshot().ui.tasks.m.title).toBe('Milk');
  });

  it('a dismissed error shows again when a different task starts failing', async () => {
    const { store, c } = await setup(t('m'), t('n'));
    store.failWhen = (call) => call === 'PUT m.ics' && new HttpError('Service Unavailable', 503);
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    c.dismissError();
    store.failWhen = (call) => call === 'PUT n.ics' && new HttpError('Service Unavailable', 503);
    c.dispatch({ type: 'rename', uid: 'n', title: 'Nuts' });
    await c.flush();
    expect(c.getSnapshot().error).toMatch(/HTTP 503/);
  });

  it('Retry (sync) shows the outcome again even if it was dismissed', async () => {
    const { store, c } = await setup(t('m'));
    store.failWhen = (call) => call === 'PUT m.ics' && new HttpError('Service Unavailable', 503);
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    c.dismissError();
    await c.sync();
    expect(c.getSnapshot().error).toMatch(/HTTP 503/);
  });

  it('W2b: dismissing the error never erases an unseen conflict notice; notices are dismissed one at a time', async () => {
    const { store, c } = await setup(t('m'), t('n'));
    store.failWhen = (call) => call === 'PUT m.ics' && new HttpError('Service Unavailable', 503);
    store.tamper(LIST_URL + 'n.ics', (ics) => ics.replace('SUMMARY:n', 'SUMMARY:web'));
    c.dispatch({ type: 'rename', uid: 'n', title: 'Mine' });
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    expect(c.getSnapshot().error).toMatch(/HTTP 503/);
    expect(c.getSnapshot().notice).toMatch(/changed on the server/);
    c.dismissError();
    expect(c.getSnapshot().notice).toMatch(/changed on the server/);
    c.clearNotice();
    expect(c.getSnapshot().notice).toBeUndefined();
  });

  it('clearing the shown notice leaves the error and the next notice', async () => {
    const { store, c } = await setup(t('m'), t('n'));
    store.failWhen = (call) => call === 'PUT m.ics' && new HttpError('Service Unavailable', 503);
    store.tamper(LIST_URL + 'n.ics', (ics) => ics.replace('SUMMARY:n', 'SUMMARY:web'));
    c.dispatch({ type: 'rename', uid: 'n', title: 'Mine' });
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    c.setReadOnly(true, { preservePending: true });
    c.dispatch({ type: 'rename', uid: 'm', title: 'Again' });
    expect(c.getSnapshot().notice).toBe('"n" was changed on the server. Showing the latest version.');
    c.clearNotice();
    expect(c.getSnapshot().notice).toBe('This list is read-only.');
    expect(c.getSnapshot().error).toMatch(/HTTP 503/);
    c.clearNotice();
    expect(c.getSnapshot().notice).toBeUndefined();
  });

  it('the same refusal is queued once, not once per attempt', () => {
    const c = new TaskListController(new MemoryTodoStore(LIST_URL), LIST_URL, { readOnly: true });
    c.dispatch({ type: 'addAtEnd' });
    c.dispatch({ type: 'addAtEnd' });
    expect(c.getSnapshot().notice).toBe('This list is read-only.');
    c.clearNotice();
    expect(c.getSnapshot().notice).toBeUndefined();
  });

  it('sync() flushes the failed write, then reads', async () => {
    const { store, c } = await setup(t('m'));
    store.failNext = (call) => call === 'PUT m.ics' && new TypeError('Network request failed');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    expect(c.getSnapshot().error).toBe('Could not reach the server.');
    store.calls.length = 0;
    await c.sync();
    expect(store.calls).toEqual(['PUT m.ics', 'REPORT']);
    expect(c.getSnapshot().error).toBeUndefined();
    expect(c.getSnapshot().pending).toBe(0);
  });
});

describe('TaskListController: a permanently refused write does not stall the queue (W8a2 I4)', () => {
  it('W4: one permanently rejected PUT no longer starves deeper edits', async () => {
    const { store, c } = await setup(t('p'), t('c', { parentUid: 'p' }));
    store.failWhen = refusedPut('p');
    c.dispatch({ type: 'rename', uid: 'p', title: 'P2' });
    await c.flush();
    for (let i = 0; i < 3; i++) {
      c.dispatch({ type: 'rename', uid: 'c', title: 'child ' + i });
      await c.flush();
    }
    expect(parseTodo(store.icsOf('c')!)!.task.title).toBe('child 2');
    // The refused PUT was tried once, not again on every flush.
    expect(store.calls.filter((call) => call === 'PUT p.ics')).toHaveLength(1);
    expect(c.getSnapshot().pending).toBe(1);
    expect(c.getSnapshot().ui.tasks.p.title).toBe('P2'); // never dropped silently
  });

  it('W4b: same-depth edits are written on every flush', async () => {
    const { store, c } = await setup(t('m'), t('n'));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    c.dispatch({ type: 'rename', uid: 'n', title: 'n1' });
    await c.flush();
    c.dispatch({ type: 'rename', uid: 'n', title: 'n2' });
    await c.flush();
    expect(store.calls).toEqual(['PUT m.ics', 'PUT n.ics', 'PUT n.ics']);
    expect(store.icsOf('n')).toContain('SUMMARY:n2');
  });

  it('keeps a refused task visibly failed, apart from the transient error', async () => {
    const { store, c } = await setup(t('m', { title: 'Milk' }));
    store.failWhen = refusedPut('m', 403);
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat milk' });
    await c.flush();
    expect(c.getSnapshot().refused).toEqual([
      { uid: 'm', message: 'Couldn\'t save "Oat milk": the server refused it.', onServer: true },
    ]);
    expect(c.getSnapshot().error).toBeUndefined();
    expect(c.hasPendingWrite('m')).toBe(true);
    await c.refresh();
    expect(c.getSnapshot().refused).toHaveLength(1);
    expect(c.getSnapshot().ui.tasks.m.title).toBe('Oat milk');
  });

  it('a refused delete says so', async () => {
    const { store, c } = await setup(t('m', { title: 'Milk' }));
    store.failWhen = (call) => call === 'DELETE m.ics' && new HttpError('Forbidden', 403);
    c.dispatch({ type: 'delete', uid: 'm' });
    await c.flush();
    expect(c.getSnapshot().refused[0].message).toBe('Couldn\'t delete "Milk": the server refused it.');
  });

  it.each([
    ['offline', new TypeError('Network request failed')],
    ['AuthError', new AuthError()],
    ['500', new HttpError('Internal', 500)],
    ['408', new HttpError('Timeout', 408)],
    ['429', new HttpError('Too Many', 429)],
  ])('a transient failure (%s) stops the worker as before', async (_name, failure) => {
    const { store, c } = await setup(t('m'), t('n'));
    store.failWhen = (call) => call === 'PUT m.ics' && failure;
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    c.dispatch({ type: 'rename', uid: 'n', title: 'Nuts' });
    await c.flush();
    expect(store.calls).toEqual(['PUT m.ics']);
    expect(c.getSnapshot().refused).toEqual([]);
    expect(c.getSnapshot().error).toBeDefined();
  });

  it.each([400, 403, 404, 413, 415, 422])('HTTP %i is permanent: the rest of the queue drains', async (status) => {
    const { store, c } = await setup(t('m'), t('n'));
    store.failWhen = refusedPut('m', status);
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    c.dispatch({ type: 'rename', uid: 'n', title: 'Nuts' });
    await c.flush();
    expect(store.icsOf('n')).toContain('SUMMARY:Nuts');
    expect(c.getSnapshot().refused.map((r) => r.uid)).toEqual(['m']);
  });

  it('children of a refused create wait; children of a refused update do not', async () => {
    const { store, c } = await setup(t('p'), t('q'));
    store.failWhen = (call) => /^PUT(-new)? (p|new)\b/.test(call) && new HttpError('Forbidden', 403);
    // A new parent with a new child, refused at the parent.
    c.dispatch({ type: 'setTasks', tasks: {
      ...c.getSnapshot().ui.tasks,
      new: t('new', { title: 'New', sortOrder: 9 }),
      kid: t('kid', { title: 'Kid', parentUid: 'new' }),
    } });
    // An existing parent refused on update, with a new child.
    c.dispatch({ type: 'rename', uid: 'p', title: 'P2' });
    c.dispatch({ type: 'setTasks', tasks: { ...c.getSnapshot().ui.tasks, pk: t('pk', { title: 'Pk', parentUid: 'p' }) } });
    await c.flush();
    expect(store.calls).toContain('PUT-new pk');
    expect(store.calls).not.toContain('PUT-new kid');
    expect(c.isDirty('kid')).toBe(true);
    expect(c.getSnapshot().refused.map((r) => r.uid).sort()).toEqual(['new', 'p']);
  });

  it('sync() tries a refused write again', async () => {
    const { store, c } = await setup(t('m'));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    store.failWhen = undefined;
    store.calls.length = 0;
    await c.sync();
    expect(store.calls).toEqual(['PUT m.ics', 'REPORT']);
    expect(c.getSnapshot().refused).toEqual([]);
    expect(c.getSnapshot().pending).toBe(0);
  });

  it('a new edit of the refused task tries it again', async () => {
    const { store, c } = await setup(t('m'));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    store.failWhen = undefined;
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk 2' });
    await c.flush();
    expect(store.icsOf('m')).toContain('SUMMARY:Milk 2');
    expect(c.getSnapshot().refused).toEqual([]);
  });

  it('revert takes the server version of a refused update, without a conflict notice', async () => {
    const { store, c } = await setup(t('m', { title: 'Milk' }));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat milk' });
    await c.flush();
    store.tamper(LIST_URL + 'm.ics', (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Web milk'));
    store.calls.length = 0;
    await c.revert('m');
    expect(store.calls).toEqual(['GET']);
    expect(c.getSnapshot().ui.tasks.m.title).toBe('Web milk');
    expect(c.getSnapshot().refused).toEqual([]);
    expect(c.getSnapshot().pending).toBe(0);
    expect(c.getSnapshot().notice).toBeUndefined();
    await c.flush();
    expect(store.calls).toEqual(['GET']);
  });

  it('revert of a refused create discards it and keeps its children under its parent', async () => {
    const { store, c } = await setup(t('p'));
    store.failWhen = (call) => call === 'PUT-new new' && new HttpError('Forbidden', 403);
    c.dispatch({ type: 'setTasks', tasks: {
      ...c.getSnapshot().ui.tasks,
      new: t('new', { title: 'New', parentUid: 'p' }),
      kid: t('kid', { title: 'Kid', parentUid: 'new' }),
    } });
    await c.flush();
    expect(c.getSnapshot().refused[0]).toMatchObject({ uid: 'new', onServer: false });
    await c.revert('new');
    await c.flush();
    expect(c.getSnapshot().ui.tasks.new).toBeUndefined();
    expect(c.getSnapshot().ui.tasks.kid.parentUid).toBe('p');
    expect(parseTodo(store.icsOf('kid')!)!.task.parentUid).toBe('p');
    expect(c.getSnapshot().pending).toBe(0);
  });

  it('a failed revert keeps the edit and the refusal', async () => {
    const { store, c } = await setup(t('m'));
    store.failWhen = (call) => call === 'PUT m.ics' ? new HttpError('x', 415) : call === 'GET' && new TypeError('Network request failed');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    await expect(c.revert('m')).rejects.toThrow();
    expect(c.getSnapshot().ui.tasks.m.title).toBe('Milk');
    expect(c.getSnapshot().refused).toHaveLength(1);
    expect(c.getSnapshot().error).toBe('Could not reach the server.');
  });
});

describe('TaskListController: blank titles (W8a2 M1)', () => {
  it('W5: an edit of a server task with an empty SUMMARY is written', async () => {
    const { store, c } = await setup(t('e', { title: '' }));
    c.dispatch({ type: 'setCompleted', uid: 'e', completed: true, nowIso: NOW.toISOString() });
    await c.flush();
    expect(store.calls).toEqual(['PUT e.ics']);
    expect(store.icsOf('e')).toContain('STATUS:COMPLETED');
    expect(c.getSnapshot().pending).toBe(0);
  });

  it('a blank create is still never written', async () => {
    const { store, c } = await setup(t('m'));
    c.dispatch({ type: 'addAtEnd' });
    await c.flush();
    expect(store.calls).toEqual([]);
  });
});
