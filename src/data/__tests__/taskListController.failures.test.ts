import { AuthError, HttpError } from '../errors';
import { createTodoIcs, parseTodo, type Task } from '../../model';
import { MemoryTodoStore } from '../memoryStore';
import { WriteSession } from '../session';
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

  it('a new edit of the refused task clears the refusal and tries it again', async () => {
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

/** Holds the next GET until `release` is called. */
function holdGet(store: MemoryTodoStore) {
  const original = store.getTodo.bind(store);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  store.getTodo = async (url) => {
    store.getTodo = original;
    await gate;
    return original(url);
  };
  return () => release();
}

describe('TaskListController: fix round 1 (FX3 review)', () => {
  it('C1: a Revert whose GET returns after a newer edit never discards that edit', async () => {
    const { store, c } = await setup(t('m', { title: 'Milk' }));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat' });
    await c.flush();
    const release = holdGet(store);
    const reverting = c.revert('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Soy' });
    await c.flush(); // refused again
    release();
    await reverting;
    expect(c.getSnapshot().ui.tasks.m.title).toBe('Soy');
    expect(c.getSnapshot().pending).toBe(1);
    expect(c.getSnapshot().refused.map((r) => r.uid)).toEqual(['m']);
  });

  it('C1: a retry attempt of the uid while Revert waits invalidates the Revert', async () => {
    const { store, c } = await setup(t('m', { title: 'Milk' }));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat' });
    await c.flush();
    const release = holdGet(store);
    const reverting = c.revert('m');
    await c.sync(); // tries m again: refused again
    release();
    await reverting;
    expect(c.getSnapshot().ui.tasks.m.title).toBe('Oat');
    expect(c.getSnapshot().refused.map((r) => r.uid)).toEqual(['m']);
  });

  it('C1: a stale Revert GET failure is not published', async () => {
    const { store, c } = await setup(t('m', { title: 'Milk' }));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat' });
    await c.flush();
    const original = store.getTodo.bind(store);
    let fail!: () => void;
    store.getTodo = () => new Promise((_, reject) => (fail = () => reject(new TypeError('Network request failed'))));
    const reverting = c.revert('m');
    store.getTodo = original;
    c.dispatch({ type: 'rename', uid: 'm', title: 'Soy' });
    await c.flush();
    fail();
    await reverting.catch(() => {});
    expect(c.getSnapshot().error).toBeUndefined();
    expect(c.getSnapshot().ui.tasks.m.title).toBe('Soy');
  });

  it('I1: Retry keeps a refusal visible when a transient failure stops the worker before it', async () => {
    const { store, c } = await setup(t('p'), t('c', { parentUid: 'p' }));
    store.failWhen = (call) =>
      call === 'PUT c.ics' ? new HttpError('x', 415) : call === 'PUT p.ics' && new HttpError('x', 503);
    c.dispatch({ type: 'rename', uid: 'c', title: 'C2' });
    await c.flush();
    c.dispatch({ type: 'rename', uid: 'p', title: 'P2' });
    await c.flush();
    store.calls.length = 0;
    await c.sync();
    expect(store.calls).toEqual(['PUT p.ics', 'REPORT']);
    expect(c.getSnapshot().refused.map((r) => r.uid)).toEqual(['c']);
    // Still eligible: once p goes through, the same Retry request reaches c.
    store.failWhen = refusedPut('c');
    await c.flush();
    expect(store.calls.slice(-2)).toEqual(['PUT p.ics', 'PUT c.ics']);
    expect(c.getSnapshot().refused.map((r) => r.uid)).toEqual(['c']);
  });

  it('I1: Retry on a read-only list keeps the refusal', async () => {
    const { store, c } = await setup(t('m'));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    c.setReadOnly(true, { preservePending: true });
    await c.sync();
    expect(c.getSnapshot().refused.map((r) => r.uid)).toEqual(['m']);
  });

  it('I2: a failed readback GET after an acknowledged create is not a refusal', async () => {
    const { store, c } = await setup(t('m'));
    store.returnEtags = false;
    store.failWhen = (call) => call === 'GET' && new HttpError('Forbidden', 403);
    c.dispatch({ type: 'setTasks', tasks: { ...c.getSnapshot().ui.tasks, n: t('n', { title: 'New' }) } });
    await c.flush();
    expect(store.icsOf('n')).toContain('SUMMARY:New');
    expect(c.getSnapshot().refused).toEqual([]);
    expect(c.getSnapshot().error).toMatch(/HTTP 403/);
    store.failWhen = undefined;
    store.calls.length = 0;
    await c.flush();
    expect(store.calls).toEqual(['GET']); // verifies the acknowledged create, no second PUT
    expect(c.getSnapshot().pending).toBe(0);
    expect(c.getSnapshot().error).toBeUndefined();
  });

  it('I2: a failed GET after a 412 is not a refusal', async () => {
    const { store, c } = await setup(t('m'));
    store.tamper(LIST_URL + 'm.ics', (ics) => ics.replace('SUMMARY:m', 'SUMMARY:web'));
    store.failWhen = (call) => call === 'GET' && new HttpError('Forbidden', 403);
    c.dispatch({ type: 'rename', uid: 'm', title: 'Mine' });
    await c.flush();
    expect(c.getSnapshot().refused).toEqual([]);
    expect(c.getSnapshot().error).toMatch(/HTTP 403/);
    expect(c.getSnapshot().pending).toBe(1);
  });

  it('I3: two conflicts with the same title are both shown', async () => {
    const { store, c } = await setup(t('a', { title: 'Same' }), t('b', { title: 'Same' }));
    for (const uid of ['a', 'b']) store.tamper(LIST_URL + uid + '.ics', (ics) => ics.replace('SUMMARY:Same', 'SUMMARY:Web'));
    c.dispatch({ type: 'rename', uid: 'a', title: 'A' });
    c.dispatch({ type: 'rename', uid: 'b', title: 'B' });
    await c.flush();
    const first = c.getSnapshot().noticeId;
    expect(c.getSnapshot().notice).toMatch(/"Same" was changed on the server/);
    c.clearNotice(first);
    expect(c.getSnapshot().notice).toMatch(/"Same" was changed on the server/);
    expect(c.getSnapshot().noticeId).not.toBe(first);
  });

  it('I3/I4: clearNotice with a stale id clears nothing', async () => {
    const c = new TaskListController(new MemoryTodoStore(LIST_URL), LIST_URL, { readOnly: true });
    c.dispatch({ type: 'addAtEnd' });
    const id = c.getSnapshot().noticeId!;
    c.clearNotice(id + 100);
    expect(c.getSnapshot().notice).toBe('This list is read-only.');
    c.clearNotice(id);
    expect(c.getSnapshot().notice).toBeUndefined();
  });

  it('M1: a write that turns from 503 into a refusal drops the superseded generic error', async () => {
    const { store, c } = await setup(t('m'));
    store.failWhen = (call) => call === 'PUT m.ics' && new HttpError('x', 503);
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    expect(c.getSnapshot().error).toMatch(/HTTP 503/);
    store.failWhen = refusedPut('m');
    await c.sync();
    expect(c.getSnapshot().error).toBeUndefined();
    expect(c.getSnapshot().refused.map((r) => r.uid)).toEqual(['m']);
  });

  it('M1: another task\'s generic error stays', async () => {
    const { store, c } = await setup(t('m'), t('n', { parentUid: 'm' }));
    store.failWhen = (call) => call === 'PUT m.ics' ? new HttpError('x', 415) : call === 'PUT n.ics' && new HttpError('x', 503);
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    c.dispatch({ type: 'rename', uid: 'n', title: 'Nuts' });
    await c.flush();
    expect(c.getSnapshot().error).toMatch(/HTTP 503/);
    expect(c.getSnapshot().refused.map((r) => r.uid)).toEqual(['m']);
  });

  it('M2: `waiting` counts pending work that only the user can move on', async () => {
    const { store, c } = await setup(t('m'), t('n'));
    store.failWhen = (call) => call === 'PUT-new new' && new HttpError('x', 403);
    c.dispatch({ type: 'setTasks', tasks: {
      ...c.getSnapshot().ui.tasks,
      new: t('new', { title: 'New' }),
      kid: t('kid', { title: 'Kid', parentUid: 'new' }),
    } });
    await c.flush();
    expect(c.getSnapshot()).toMatchObject({ pending: 2, waiting: 2 });
    store.failWhen = (call) => call === 'PUT m.ics' && new HttpError('x', 503);
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    expect(c.getSnapshot()).toMatchObject({ pending: 3, waiting: 2 });
  });
});

/** Holds the next PUT of `name` until `release` is called. */
function holdPut(store: MemoryTodoStore, name: string) {
  const original = store.updateTodo.bind(store);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  store.updateTodo = async (obj, ics) => {
    if (obj.url.endsWith('/' + name)) {
      store.updateTodo = original;
      await gate;
    }
    return original(obj, ics);
  };
  return () => release();
}

describe('TaskListController: fix round 2 (FX3 re-review 1)', () => {
  it('Critical: Revert of an older refusal never discards an edit queued before the tap', async () => {
    const { store, c } = await setup(t('m', { title: 'Milk' }), t('n'));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat' });
    await c.flush();
    store.failWhen = undefined;
    const release = holdPut(store, 'n.ics');
    c.dispatch({ type: 'rename', uid: 'n', title: 'Nuts' }); // the worker is busy with n
    c.dispatch({ type: 'rename', uid: 'm', title: 'Soy' }); // queued, never attempted
    // The newer edit is a new pending write: the old refusal (and its Revert) is gone.
    expect(c.getSnapshot().refused).toEqual([]);
    store.calls.length = 0;
    await c.revert('m');
    expect(store.calls.filter((call) => call === 'GET')).toEqual([]);
    expect(c.getSnapshot().ui.tasks.m.title).toBe('Soy');
    expect(c.getSnapshot().pending).toBe(2);
    release();
    await c.flush();
    expect(store.icsOf('m')).toContain('SUMMARY:Soy');
    expect(c.getSnapshot().pending).toBe(0);
  });

  it('Critical: a Revert GET that returns after a newer queued edit is dropped silently', async () => {
    const { store, c } = await setup(t('m', { title: 'Milk' }), t('n'));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat' });
    await c.flush();
    store.failWhen = undefined;
    const releaseGet = holdGet(store);
    const reverting = c.revert('m');
    const releasePut = holdPut(store, 'n.ics');
    c.dispatch({ type: 'rename', uid: 'n', title: 'Nuts' });
    c.dispatch({ type: 'rename', uid: 'm', title: 'Soy' });
    releaseGet();
    await reverting;
    expect(c.getSnapshot().ui.tasks.m.title).toBe('Soy');
    expect(c.getSnapshot().notice).toBeUndefined();
    releasePut();
    await c.flush();
    expect(store.icsOf('m')).toContain('SUMMARY:Soy');
  });

  it('a refusal of a write that was edited while in flight is not published over the newer edit', async () => {
    const { store, c } = await setup(t('m', { title: 'Milk' }));
    const original = store.updateTodo.bind(store);
    let calls = 0;
    store.updateTodo = async (obj, ics) => {
      if (++calls === 1) {
        c.dispatch({ type: 'rename', uid: 'm', title: 'Soy' }); // edited during the refused PUT
        throw new HttpError('Unsupported Media Type', 415);
      }
      return original(obj, ics);
    };
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat' });
    await c.flush();
    expect(c.getSnapshot().refused).toEqual([]);
    expect(store.icsOf('m')).toContain('SUMMARY:Soy');
    expect(c.getSnapshot().pending).toBe(0);
  });

  it('M2: after Retry on a read-only list the refused work still waits on the user', async () => {
    const { store, c } = await setup(t('m'));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    c.setReadOnly(true, { preservePending: true });
    await c.sync();
    expect(c.getSnapshot()).toMatchObject({ pending: 1, waiting: 1 });
  });
});

describe('TaskListController: fix round 3 (FX3 re-review 2)', () => {
  /** 415 for the first PUT of m, 503 for any later one (a resend must not happen). */
  function refuseOnce(store: MemoryTodoStore) {
    let puts = 0;
    store.failWhen = (call) =>
      call === 'PUT m.ics' && (++puts === 1 ? new HttpError('Unsupported Media Type', 415) : new HttpError('x', 503));
  }

  it('a 415 for a payload built after a sign-in pause is a refusal of the current edit', async () => {
    const store = new MemoryTodoStore(LIST_URL);
    store.seed('m', createTodoIcs(t('m', { title: 'Milk' }), SEEDED));
    store.seed('n', createTodoIcs(t('n'), SEEDED));
    const session = new WriteSession(() => {});
    const c = new TaskListController(store, LIST_URL, { now: () => NOW, session });
    await c.refresh();
    store.calls.length = 0;
    refuseOnce(store);
    session.rejectLogin(session.generation); // sign-in expired: writes wait
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat' });
    await Promise.resolve();
    c.dispatch({ type: 'rename', uid: 'm', title: 'Soy' }); // edited while the worker waits
    c.dispatch({ type: 'rename', uid: 'n', title: 'Nuts' });
    session.renew();
    await c.flush();
    expect(store.calls.filter((call) => call === 'PUT m.ics')).toHaveLength(1);
    expect(c.getSnapshot().refused.map((r) => r.uid)).toEqual(['m']);
    expect(c.getSnapshot().refused[0].message).toMatch(/"Soy"/);
    expect(store.icsOf('n')).toContain('SUMMARY:Nuts');
    expect(c.getSnapshot().error).toBeUndefined();
    expect(c.getSnapshot()).toMatchObject({ pending: 1, waiting: 1 });
  });

  it('a 415 for a payload built after a held recovery GET is a refusal of the current edit', async () => {
    const { store, c } = await setup(t('m', { title: 'Milk' }), t('n'));
    store.returnEtags = false;
    store.failNext = (call) => call === 'GET' && new TypeError('Network request failed');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat' }); // acknowledged, readback fails
    await c.flush();
    store.returnEtags = true;
    refuseOnce(store);
    const release = holdGet(store);
    const flushing = c.flush(); // waits on the recovery GET
    await Promise.resolve();
    c.dispatch({ type: 'rename', uid: 'm', title: 'Soy' });
    c.dispatch({ type: 'rename', uid: 'n', title: 'Nuts' });
    release();
    await flushing;
    await c.flush();
    expect(store.calls.filter((call) => call === 'PUT m.ics')).toHaveLength(2); // Oat, then Soy once
    expect(c.getSnapshot().refused.map((r) => r.uid)).toEqual(['m']);
    expect(c.getSnapshot().refused[0].message).toMatch(/"Soy"/);
    expect(store.icsOf('n')).toContain('SUMMARY:Nuts');
    expect(c.getSnapshot().error).toBeUndefined();
  });
});

describe('TaskListController: retry without a read (FX6 smart refresh)', () => {
  it('retry() sends refused writes again and does not read; sync() is retry() then a read', async () => {
    const { store, c } = await setup(t('m'));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    expect(c.getSnapshot().refused).toHaveLength(1);
    store.failWhen = undefined;
    store.calls.length = 0;
    await c.retry();
    expect(store.calls).toEqual(['PUT m.ics']);
    expect(c.getSnapshot().refused).toEqual([]);
    expect(c.getSnapshot().pending).toBe(0);
  });
});

describe('TaskListController: recovery titles (FX6 fix rounds 2–3)', () => {
  /** An older edit's PUT gets 412 (the web changed the title) and its conflict GET is held. */
  async function lateConflict() {
    const env = await setup(t('m'));
    const { store, c } = env;
    store.tamper(LIST_URL + 'm.ics', (ics) => ics.replace('SUMMARY:m', 'SUMMARY:web'));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const getTodo = store.getTodo.bind(store);
    let hold = true;
    store.getTodo = async (url: string) => {
      if (hold) await held;
      return getTodo(url);
    };
    c.dispatch({ type: 'rename', uid: 'm', title: 'Older edit' });
    const flushing = c.flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.calls).toEqual(['PUT m.ics']);
    c.watchInput(() => ({ m: 'Typed later' }));
    c.setReadOnly(true, { preservePending: true }); // the list left the inventory
    c.stageInput();
    return { ...env, flushing, release: () => { hold = false; release(); } };
  }
  const puts = (calls: string[]) => calls.filter((call) => call.startsWith('PUT'));

  it('a staged title is its own record: late answers and refreshes never change it', async () => {
    const { store, c, flushing, release } = await lateConflict();
    expect(c.getSnapshot().recovery).toEqual([{ uid: 'm', title: 'Typed later' }]);
    release();
    await flushing;
    await c.refresh();
    expect(c.getSnapshot().recovery).toEqual([{ uid: 'm', title: 'Typed later' }]);
    expect(c.getSnapshot().pending).toBe(1);
    expect(puts(store.calls)).toEqual(['PUT m.ics']); // never sent while the list is absent
    c.discardPending(); // Discard ends it
    expect(c.getSnapshot().recovery).toEqual([]);
    expect(c.getSnapshot().pending).toBe(0);
  });

  it('C1: rediscovery before the late conflict answer: sent with If-Match base, 412 keeps the text', async () => {
    const { store, c, flushing, release } = await lateConflict();
    c.setReadOnly(false); // back before the held GET returns
    release();
    await flushing;
    await c.flush();
    expect(store.icsOf('m')).toContain('SUMMARY:web'); // the server wins
    expect(c.getSnapshot().ui.tasks.m.title).toBe('web');
    expect(c.getSnapshot().recovery).toEqual([
      { uid: 'm', title: 'Typed later', kept: 'Your title wasn’t saved because the reminder changed on the server.' },
    ]);
    expect(c.getSnapshot().notice).toMatch(/changed on the server/);
    c.discardRecovery('m');
    expect(c.getSnapshot().recovery).toEqual([]);
  });

  it('a newer server title absorbed while absent is never overwritten on return', async () => {
    const { store, c, flushing, release } = await lateConflict();
    release();
    await flushing; // the readback took the web version and its new ETag while the list was absent
    c.setReadOnly(false);
    await c.flush();
    expect(store.icsOf('m')).toContain('SUMMARY:web');
    expect(c.getSnapshot().recovery[0]).toMatchObject({ title: 'Typed later', kept: expect.any(String) });
  });

  it('a task deleted on the server is never recreated; the text is kept', async () => {
    const { store, c, flushing, release } = await lateConflict();
    const url = LIST_URL + 'm.ics';
    // Deleted on the web before the held readback answers.
    const etag = (await store.listTodos(LIST_URL)).find((o) => o.url === url)!.etag;
    await store.deleteTodo({ url, etag });
    release();
    await flushing;
    store.calls.length = 0;
    c.setReadOnly(false);
    await c.flush();
    expect(store.calls.filter((call) => call.startsWith('PUT'))).toEqual([]);
    expect(await store.getTodo(url)).toBeNull();
    expect(c.getSnapshot().ui.tasks.m).toBeUndefined();
    expect(c.getSnapshot().recovery).toEqual([
      { uid: 'm', title: 'Typed later', kept: 'Your title wasn’t saved because the reminder was deleted on the server.' },
    ]);
  });

  it('with an unchanged server version, the record is sent with If-Match base and cleared', async () => {
    const { store, c } = await setup(t('m'));
    c.watchInput(() => ({ m: 'Typed' }));
    c.setReadOnly(true, { preservePending: true });
    c.stageInput();
    expect(c.getSnapshot().ui.tasks.m.title).toBe('m'); // not in task state
    c.setReadOnly(false);
    await c.flush();
    expect(store.icsOf('m')).toContain('SUMMARY:Typed');
    expect(c.getSnapshot().ui.tasks.m.title).toBe('Typed');
    expect(c.getSnapshot().recovery).toEqual([]);
    expect(c.getSnapshot().pending).toBe(0);
  });

  it('I2: discardBlankDraft drops a blank never-written draft locally, keeping older work', async () => {
    const { store, c } = await setup(t('m'));
    store.failWhen = refusedPut('m');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Refused' });
    await c.flush();
    c.dispatch({ type: 'addAtEnd' });
    const draft = c.getSnapshot().ui.draftUid!;
    c.setReadOnly(true, { preservePending: true });
    store.calls.length = 0;
    expect(c.discardBlankDraft()).toBe(true);
    expect(c.getSnapshot().ui.tasks[draft]).toBeUndefined();
    expect(c.getSnapshot().ui.draftUid).toBeUndefined();
    await c.flush(); // a worker pass that had picked up the blank draft ends without a request
    expect(c.getSnapshot().pending).toBe(1);
    expect(store.calls).toEqual([]);
  });
});
