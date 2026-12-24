import { HttpError } from '../errors';
import { PreconditionFailedError } from '../caldav';
import { createTodoIcs, flattenVisible, parseTodo, type Task } from '../../model';
import { changedNames } from '../../model/__tests__/icsDiff';
import { MemoryTodoStore } from '../memoryStore';
import { TaskListController } from '../taskListController';
import { instrument, type CalDavFaults } from './helpers/caldav';

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');

function task(uid: string, title: string, sortOrder: number, extra: Partial<Task> = {}): Task {
  return { uid, title, tags: [], completed: false, sortOrder, ...extra };
}

const LIST_URL = 'https://cloud.test/remote.php/dav/calendars/u/tasks/';

async function setup(readOnly = false) {
  const store = instrument(new MemoryTodoStore(LIST_URL));
  store.seed('trip', createTodoIcs(task('trip', 'Plan trip', 1024), SEEDED));
  store.seed('hotel', createTodoIcs(task('hotel', 'Book hotel', 1024, { parentUid: 'trip' }), SEEDED));
  store.seed('bags', createTodoIcs(task('bags', 'Pack bags', 2048, { parentUid: 'trip' }), SEEDED));
  store.seed('milk', createTodoIcs(task('milk', 'Milk', 2048), SEEDED));
  const c = new TaskListController(store, store.listUrl, { readOnly, now: () => NOW });
  await c.refresh();
  store.calls.length = 0;
  return { store, c };
}

const titles = (c: TaskListController) =>
  flattenVisible(c.getSnapshot().ui.tasks, { collapsed: new Set(), showCompleted: true }).map(
    (r) => `${'  '.repeat(r.depth)}${r.task.title}`
  );

describe('TaskListController', () => {
  it('loads the server tasks as a tree', async () => {
    const { c } = await setup();
    expect(titles(c)).toEqual(['Plan trip', '  Book hotel', '  Pack bags', 'Milk']);
  });

  it('rename: one conditional PUT that changes only SUMMARY', async () => {
    const { store, c } = await setup();
    const before = store.icsOf('milk')!;
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await c.flush();
    expect(store.calls).toEqual(['PUT milk.ics']);
    expect(changedNames(before, store.icsOf('milk')!)).toEqual(['DTSTAMP', 'LAST-MODIFIED', 'SUMMARY']);
  });

  it('Return creates the next row locally; it reaches the server only once it has a title', async () => {
    const { store, c } = await setup();
    c.dispatch({ type: 'startEditing', uid: 'hotel' });
    c.dispatch({ type: 'submitEdit', uid: 'hotel', title: 'Book hotel' }); // unchanged title
    const newUid = c.getSnapshot().ui.editingUid!;
    await c.flush();
    expect(store.calls).toEqual([]); // empty sibling not created yet
    c.dispatch({ type: 'blurEdit', uid: newUid, title: 'Compare prices' });
    await c.flush();
    expect(store.calls).toEqual([`PUT-new ${newUid}`]);
    const created = parseTodo(store.icsOf(newUid)!)!.task;
    expect(created.parentUid).toBe('trip');
    expect(titles(c)).toEqual(['Plan trip', '  Book hotel', '  Compare prices', '  Pack bags', 'Milk']);
  });

  it('an empty new row that is dropped never touches the server', async () => {
    const { store, c } = await setup();
    c.dispatch({ type: 'addAtEnd' });
    const uid = c.getSnapshot().ui.editingUid!;
    c.dispatch({ type: 'submitEdit', uid, title: '   ' });
    await c.flush();
    expect(store.calls).toEqual([]);
  });

  it('indent writes RELATED-TO and X-APPLE-SORT-ORDER only', async () => {
    const { store, c } = await setup();
    const before = store.icsOf('milk')!;
    c.dispatch({ type: 'indent', uid: 'milk' });
    await c.flush();
    expect(store.calls).toEqual(['PUT milk.ics']);
    expect(changedNames(before, store.icsOf('milk')!)).toEqual([
      'DTSTAMP',
      'LAST-MODIFIED',
      'RELATED-TO',
      'X-APPLE-SORT-ORDER',
    ]);
    expect(parseTodo(store.icsOf('milk')!)!.task.parentUid).toBe('trip');
  });

  it('completing a parent completes its subtasks: one PUT each, parent first', async () => {
    const { store, c } = await setup();
    c.dispatch({ type: 'setCompleted', uid: 'trip', completed: true, nowIso: NOW.toISOString() });
    await c.flush();
    expect(store.calls).toEqual(['PUT trip.ics', 'PUT hotel.ics', 'PUT bags.ics']);
    for (const uid of ['trip', 'hotel', 'bags']) {
      expect(store.icsOf(uid)).toContain('STATUS:COMPLETED');
    }
  });

  it('deleting a parent deletes its subtasks', async () => {
    const { store, c } = await setup();
    c.dispatch({ type: 'delete', uid: 'trip' });
    await c.flush();
    expect(store.calls.sort()).toEqual(['DELETE bags.ics', 'DELETE hotel.ics', 'DELETE trip.ics']);
    expect([...store.objects.keys()].map((u) => u.split('/').pop())).toEqual(['milk.ics']);
  });

  it('drag reorder writes only the moved task when there is a gap', async () => {
    const { store, c } = await setup();
    c.dispatch({ type: 'flatMove', sourceIndex: 2, destination: 1, mode: 'sameParent' }); // bags above hotel
    await c.flush();
    expect(store.calls).toEqual(['PUT bags.ics']);
    expect(titles(c)).toEqual(['Plan trip', '  Pack bags', '  Book hotel', 'Milk']);
  });

  it('412: an edit made in the web meanwhile wins; the local copy is replaced and a notice is shown', async () => {
    const { store, c } = await setup();
    store.tamper(`${store.listUrl}milk.ics`, (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Milk (from web)'));
    // Added at the same spot as the web's words: they overlap (without a conflict center the server wins).
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Milk please' });
    await c.flush();
    expect(store.calls).toEqual(['PUT milk.ics', 'GET']);
    expect(c.getSnapshot().ui.tasks.milk.title).toBe('Milk (from web)');
    expect(c.getSnapshot().notice).toMatch(/changed on the server/);
    expect(store.icsOf('milk')).toContain('SUMMARY:Milk (from web)');
  });

  it('412 on delete because the task was deleted elsewhere: it disappears locally', async () => {
    const { store, c } = await setup();
    store.tamper(`${store.listUrl}milk.ics`, (ics) => ics);
    store.objects.delete(`${store.listUrl}milk.ics`);
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await c.flush();
    expect(c.getSnapshot().ui.tasks.milk).toBeUndefined();
    expect(c.getSnapshot().notice).toMatch(/deleted on the server/);
  });

  it('a PUT without an ETag in the response is followed by a GET for the new ETag', async () => {
    const { store, c } = await setup();
    store.returnEtags = false;
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await c.flush();
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Soy milk' });
    await c.flush();
    expect(store.calls).toEqual(['PUT milk.ics', 'GET', 'PUT milk.ics', 'GET']);
    expect(store.icsOf('milk')).toContain('SUMMARY:Soy milk');
  });

  it('read-only lists refuse edits without any request', async () => {
    const { store, c } = await setup(true);
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    c.dispatch({ type: 'startEditing', uid: 'milk' });
    await c.flush();
    expect(store.calls).toEqual([]);
    expect(c.getSnapshot().ui.tasks.milk.title).toBe('Milk');
    expect(c.getSnapshot().notice).toBe('This list is read-only.');
  });

  it('completing a recurring task advances the master', async () => {
    const { store, c } = await setup();
    store.tamper(`${store.listUrl}milk.ics`, (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Milk\r\nDUE;VALUE=DATE:20260101\r\nRRULE:FREQ=WEEKLY'));
    await c.refresh();
    store.calls.length = 0;
    c.dispatch({ type: 'setCompleted', uid: 'milk', completed: true, nowIso: NOW.toISOString() });
    await c.flush();
    expect(store.calls).toEqual(['PUT milk.ics']);
    expect(store.icsOf('milk')).toContain('DUE;VALUE=DATE:20260108');
    expect(c.getSnapshot().ui.tasks.milk.completed).toBe(false);
  });

  it('a PRIORITY set by another client survives edits made in the app', async () => {
    const { store, c } = await setup();
    store.tamper(`${store.listUrl}milk.ics`, (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Milk\r\nPRIORITY:1'));
    await c.refresh();
    store.calls.length = 0;
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await c.flush();
    c.dispatch({ type: 'setCompleted', uid: 'milk', completed: true, nowIso: NOW.toISOString() });
    await c.flush();
    expect(store.calls).toEqual(['PUT milk.ics', 'PUT milk.ics']);
    expect(store.icsOf('milk')).toMatch(/^PRIORITY:1\r?$/m);
    expect(c.getSnapshot().ui.tasks.milk).not.toHaveProperty('priority');
  });

  it('refresh keeps unsynced local edits and picks up remote ones', async () => {
    const { store, c } = await setup();
    store.tamper(`${store.listUrl}hotel.ics`, (ics) => ics.replace('SUMMARY:Book hotel', 'SUMMARY:Book B&B'));
    await c.refresh();
    expect(c.getSnapshot().ui.tasks.hotel.title).toBe('Book B&B');
  });
});

it('discards unsynced tasks when permissions change', async () => {
  const { c, store } = await setup();
  store.failNext = () => true;
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat' });
  await c.flush();
  c.setReadOnly(true);
  await c.flush();
  expect(store.calls).toEqual(['PUT milk.ics']);
  expect(c.getSnapshot().ui.tasks.milk.title).toBe('Milk');
  expect(c.getSnapshot().notice).toMatch(/read-only/);
  expect(c.getSnapshot().pending).toBe(0);
});

it('recovers a lost create response and drains deeper writes', async () => {
  const { c, store } = await setup();
  c.dispatch({ type: 'addAtEnd' });
  const uid = c.getSnapshot().ui.editingUid!;
  store.failAfter = call => call === `PUT-new ${uid}` && new TypeError('Network request failed');
  c.dispatch({ type: 'blurEdit', uid, title: 'Call mum' });
  await c.flush();
  expect(store.icsOf(uid)).toContain('Call mum');
  c.dispatch({ type: 'setCompleted', uid, completed: true, nowIso: NOW.toISOString() });
  c.dispatch({ type: 'rename', uid: 'hotel', title: 'Reserve hotel' });
  await c.flush();
  expect(store.icsOf(uid)).toContain('STATUS:COMPLETED');
  expect(store.icsOf('hotel')).toContain('Reserve hotel');
  expect(c.getSnapshot().pending).toBe(0);
});

it('keeps the write error through refresh until the failed uid syncs', async () => {
  const { c, store } = await setup();
  store.failNext = () => true;
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat' });
  await c.flush();
  await c.refresh();
  expect(c.getSnapshot().error).toBeDefined();
  await c.flush();
  expect(c.getSnapshot().error).toBeUndefined();
});

it('keeps a second rename after losing the first update response', async () => {
  const { c, store } = await setup();
  store.failAfter = call => call === 'PUT milk.ics';
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
  await c.flush();
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk 2L' });
  await c.flush();
  expect(store.icsOf('milk')).toContain('Oat milk 2L');
  expect(c.getSnapshot().notice).toBeUndefined();
});

it('merges remote notes with a concurrent rename (#1)', async () => {
  const { c, store } = await setup();
  store.tamper(LIST_URL + 'milk.ics', s => s.replace('SUMMARY:', 'DESCRIPTION:Web\r\nSUMMARY:'));
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat' });
  await c.flush();
  expect(store.icsOf('milk')).toContain('SUMMARY:Oat');
  expect(store.icsOf('milk')).toContain('DESCRIPTION:Web');
  expect(c.getSnapshot().notice).toBeUndefined();
  expect(c.getSnapshot().ui.tasks.milk).toMatchObject({ title: 'Oat', notes: 'Web' });
});

it('limits consecutive update 412s and retains the unsaved edit', async () => {
  const { c, store } = await setup();
  await loseUpdate(c, store);
  store.calls.length = 0;
  store.failWhen = call => call === 'PUT milk.ics' && new PreconditionFailedError(LIST_URL + 'milk.ics');
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat' });
  await c.flush();
  expect(store.calls).toEqual(['REPORT', 'PUT milk.ics', 'GET', 'PUT milk.ics']); // a write failed in transit: the list is read first
  expect(c.getSnapshot().pending).toBe(1);
  expect(c.getSnapshot().ui.tasks.milk.title).toBe('Oat');
});

it('never adopts a different UID at a colliding create URL', async () => {
  const { c, store } = await setup();
  c.dispatch({ type: 'addAtEnd' });
  const uid = c.getSnapshot().ui.editingUid!;
  store.seed(uid, createTodoIcs(task('other', 'Other', 1), NOW));
  c.dispatch({ type: 'blurEdit', uid, title: 'Mine' });
  await c.flush();
  c.dispatch({ type: 'rename', uid: 'hotel', title: 'Reserved' });
  await c.flush();
  expect(store.icsOf('hotel')).toContain('Reserved');
  expect(c.getSnapshot().pending).toBe(0);
  const created = store.objects.get(c.serverEntry(uid)!.url)!;
  expect(parseTodo(created.ics)?.task).toMatchObject({ uid, title: 'Mine' });
  expect(store.icsOf(uid)).toContain('SUMMARY:Other');
});

it('preserves a remote recurrence edit alongside a concurrent rename', async () => {
  const { c, store } = await setup();
  const url = LIST_URL + 'milk.ics';
  store.tamper(url, s => s.replace('SUMMARY:', 'RRULE:FREQ=DAILY\r\nSUMMARY:'));
  await c.refresh();
  store.tamper(url, s => s.replace('DAILY', 'WEEKLY'));
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat' });
  await c.flush();
  expect(store.icsOf('milk')).toContain('SUMMARY:Oat');
  expect(c.getSnapshot().notice).toBeUndefined();
  expect(store.icsOf('milk')).toContain('RRULE:FREQ=WEEKLY');
});

async function loseUpdate(c: TaskListController, store: MemoryTodoStore & CalDavFaults) {
  store.failAfter = () => new TypeError('Network request failed');
  c.dispatch({ type: 'rename', uid: 'milk', title: 'First' });
  await c.flush();
}

it.each(['delete', 'remote edit'])('checks an uncertain create before %s', async mode => {
  const { c, store } = await setup();
  c.dispatch({ type: 'addAtEnd' });
  const uid = c.getSnapshot().ui.editingUid!;
  store.failAfter = () => new TypeError('Network request failed');
  c.dispatch({ type: 'blurEdit', uid, title: 'Mine' });
  await c.flush();
  if (mode === 'delete') {
    c.dispatch({ type: 'delete', uid });
    await c.flush();
    expect(store.calls.slice(-2)).toEqual(['GET', `DELETE ${uid}.ics`]);
    expect(store.icsOf(uid)).toBeUndefined();
  } else {
    store.tamper(LIST_URL + uid + '.ics', s => s.replace('Mine', 'Remote\r\nDESCRIPTION:Web'));
    c.dispatch({ type: 'setCompleted', uid, completed: true, nowIso: NOW.toISOString() });
    await c.flush();
    // Not the lost create: merged with it as the base (the completion is local, the rest remote).
    expect(parseTodo(store.icsOf(uid)!)?.task).toMatchObject({ title: 'Remote', notes: 'Web', completed: true });
    expect(c.getSnapshot().notice).toBeUndefined();
  }
  expect(c.getSnapshot().pending).toBe(0);
});

it.each([false, true])('protects concurrent changes during ETag readback (replacement %s)', async replace => {
  const { c, store } = await setup();
  await loseUpdate(c, store);
  store.returnEtags = false;
  const url = LIST_URL + 'milk.ics';
  store.failAfter = call => {
    if (call === 'PUT milk.ics') {
      store.failAfter = undefined;
      c.dispatch({ type: 'rename', uid: 'milk', title: 'Third' });
      store.failNext = request => {
        if (request === 'GET') store.tamper(url, s =>
          s.replace('SUMMARY:', 'DESCRIPTION:New\r\nSUMMARY:').replace('UID:milk', replace ? 'UID:other' : 'UID:milk'));
        return false;
      };
    }
    return false;
  };
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Second' });
  await c.flush();
  if (replace) {
    // Another task took the URL: the local one is gone from the server.
    expect(parseTodo(store.icsOf('milk')!)?.task).toMatchObject({ title: 'Second', notes: 'New' });
    expect(c.serverEntry('milk')).toBeUndefined();
    expect(c.getSnapshot().notice).toBeDefined();
  } else {
    // The remote note and the edit made during the readback are merged.
    expect(parseTodo(store.icsOf('milk')!)?.task).toMatchObject({ title: 'Third', notes: 'New' });
    expect(c.serverEntry('milk')?.task.uid).toBe('milk');
    expect(c.getSnapshot().notice).toBeUndefined();
    expect(c.getSnapshot().pending).toBe(0);
  }
});

it('keeps rich notes when plain text converges alongside a rename', async () => {
  const { c, store } = await setup();
  store.tamper(LIST_URL + 'milk.ics', s => s.replace('SUMMARY:',
    'DESCRIPTION:Web\r\nX-ALT-DESC;FMTTYPE=text/html:<b>Web</b>\r\nSUMMARY:'));
  const { tasks } = c.getSnapshot().ui;
  c.dispatch({ type: 'setTasks', tasks: { ...tasks, milk: { ...tasks.milk, notes: 'Web', title: 'Local' } } });
  await c.flush();
  expect(store.icsOf('milk')).toContain('X-ALT-DESC;FMTTYPE=text/html:<b>Web</b>');
  expect(store.icsOf('milk')).toContain('SUMMARY:Local');
  expect(c.getSnapshot().notice).toBeUndefined();
});

it('remembers the first commit through another transport failure', async () => {
  const { c, store } = await setup();
  await loseUpdate(c, store);
  store.failNext = () => new TypeError('Network request failed');
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Second' });
  await c.flush();
  await c.flush();
  expect(store.icsOf('milk')).toContain('SUMMARY:Second');
  expect(c.getSnapshot().notice).toBeUndefined();
});

it('keeps the server interval when start and due changed separately', async () => {
  const { c, store } = await setup();
  const url = LIST_URL + 'milk.ics';
  store.tamper(url, s => s.replace('SUMMARY:', 'DTSTART;VALUE=DATE:20261215\r\nDUE;VALUE=DATE:20261220\r\nSUMMARY:'));
  await c.refresh();
  store.tamper(url, s => s.replace('DTSTART;VALUE=DATE:20261215', 'DTSTART;VALUE=DATE:20261219'));
  const { tasks } = c.getSnapshot().ui;
  c.dispatch({ type: 'setTasks', tasks: { ...tasks, milk: { ...tasks.milk, due: '2026-12-17' } } });
  await c.flush();
  expect(store.icsOf('milk')).toContain('DTSTART;VALUE=DATE:20261219\r\nDUE;VALUE=DATE:20261220');
  expect(c.getSnapshot().notice).toMatch(/changed on the server/);
});

it('preserves the raw cycle edge on a same-depth screen drop', async () => {
  const { c, store } = await setup();
  store.seed('a', createTodoIcs(task('a', 'A', 1, { parentUid: 'b' }), NOW));
  store.seed('b', createTodoIcs(task('b', 'B', 1, { parentUid: 'a' }), NOW));
  await c.refresh();
  c.dispatch({ type: 'flatMove', sourceIndex: 0, destination: 6, mode: 'reparent' });
  await c.flush();
  expect(titles(c).slice(-2)).toEqual(['A', '  B']);
  expect(store.icsOf('a')).toContain('RELATED-TO;RELTYPE=PARENT:b');
});

it('does not treat a rejected PUT as uncertain when the web app writes identical fields', async () => {
  const { c, store } = await setup();
  store.failNext = () => new HttpError('Rejected', 403);
  const put = jest.spyOn(store, 'updateTodo');
  c.dispatch({ type: 'rename', uid: 'milk', title: 'First' });
  await c.flush();
  store.tamper(LIST_URL + 'milk.ics', () => put.mock.calls[0][1]);
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Second' });
  await c.flush();
  expect(c.getSnapshot().notice).toMatch(/changed on the server/);
  expect(store.icsOf('milk')).toContain('SUMMARY:First');
});

it('bounds repeated filename collisions and still drains unrelated edits', async () => {
  const { c, store } = await setup();
  c.dispatch({ type: 'addAtEnd' });
  const uid = c.getSnapshot().ui.editingUid!;
  const create = store.createTodo.bind(store);
  const spy = jest.spyOn(store, 'createTodo').mockImplementation((list, name, ics) => {
    store.seed(name, createTodoIcs(task('other', 'Other', 1), NOW));
    return create(list, name, ics);
  });
  c.dispatch({ type: 'blurEdit', uid, title: 'Mine' });
  c.dispatch({ type: 'rename', uid: 'hotel', title: 'Reserved' });
  await c.flush();
  expect(spy).toHaveBeenCalledTimes(2);
  expect(store.icsOf('hotel')).toContain('Reserved');
  expect(c.getSnapshot().pending).toBe(1);
  spy.mockRestore();
  await c.flush();
  expect(c.serverEntry(uid)?.task.title).toBe('Mine');
});

it('resolves an acknowledged update before saving the next rename', async () => {
  const { store, c } = await setup();
  store.returnEtags = false;
  store.failNext = call => call === 'GET';
  c.dispatch({ type: 'rename', uid: 'milk', title: 'First' });
  await c.flush();
  expect(c.isDirty('milk')).toBe(true);
  store.calls.length = 0;
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Second' });
  await c.flush();
  expect(store.icsOf('milk')).toContain('SUMMARY:Second');
  expect(store.calls).toEqual(['REPORT', 'GET', 'PUT milk.ics', 'GET']); // a write failed in transit: the list is read first
  expect(c.getSnapshot().notice).toBeUndefined();
});

it.each([false, true])('resolves an acknowledged create before delete (already gone %s)', async gone => {
  const { store, c } = await setup();
  store.returnEtags = false;
  store.failNext = call => call === 'GET';
  c.dispatch({ type: 'addAtEnd' });
  const uid = c.getSnapshot().ui.editingUid!;
  c.dispatch({ type: 'blurEdit', uid, title: 'Mine' });
  await c.flush();
  expect(store.icsOf(uid)).toContain('SUMMARY:Mine');
  if (gone) store.objects.delete(LIST_URL + uid + '.ics');
  store.calls.length = 0;
  c.dispatch({ type: 'delete', uid });
  await c.flush();
  expect(store.icsOf(uid)).toBeUndefined();
  expect(store.calls).toEqual(gone ? ['REPORT', 'GET'] : ['REPORT', 'GET', 'DELETE ' + uid + '.ics']); // a write failed in transit: the list is read first
  expect(c.getSnapshot().notice).toBeUndefined(); // deleted on both sides (#16)
  expect(c.getSnapshot().pending).toBe(0);
});

it.each([1, 3])('retains a draft through %i disappearing create collisions', async count => {
  const { c, store } = await setup();
  c.dispatch({ type: 'addAtEnd' });
  const uid = c.getSnapshot().ui.editingUid!;
  const url = LIST_URL + uid + '.ics';
  let attempts = 0;
  store.failWhen = call => {
    if (call === 'PUT-new ' + uid && ++attempts <= count) store.seed(uid, createTodoIcs(task('other', 'Other', 1), NOW));
    if (call === 'GET') store.objects.delete(url);
    return false;
  };
  c.dispatch({ type: 'blurEdit', uid, title: 'Mine' });
  await c.flush();
  expect(c.getSnapshot().ui.tasks[uid]?.title).toBe('Mine');
  expect(attempts).toBe(Math.min(count + 1, 3));
  if (count === 3) {
    await c.refresh();
    expect(c.getSnapshot().error).toMatch(/could not save/i);
    expect(c.isDirty(uid)).toBe(true);
    await c.flush();
  }
  expect(store.icsOf(uid)).toContain('SUMMARY:Mine');
  expect(c.getSnapshot().error).toBeUndefined();
});

it('accepts deletion between an uncertain create’s 412 and GET without recreating', async () => {
  const { c, store } = await setup();
  c.dispatch({ type: 'addAtEnd' });
  const uid = c.getSnapshot().ui.editingUid!;
  store.failAfter = call => call === 'PUT-new ' + uid;
  c.dispatch({ type: 'blurEdit', uid, title: 'Mine' });
  await c.flush();
  expect(store.icsOf(uid)).toContain('SUMMARY:Mine');
  store.calls.length = 0;
  store.failWhen = call => {
    if (call === 'GET') store.objects.delete(LIST_URL + uid + '.ics');
    return false;
  };
  await c.flush();
  await c.flush();
  expect(store.calls).toEqual(['REPORT', 'PUT-new ' + uid, 'GET']); // a write failed in transit: the list is read first
  expect(store.icsOf(uid)).toBeUndefined();
  expect(c.getSnapshot().ui.tasks[uid]).toBeUndefined();
  expect(c.getSnapshot().notice).toMatch(/Mine.*deleted on the server/);
  expect(c.getSnapshot().pending).toBe(0);
});

it('keeps existing trees and never writes an abandoned blank across repeated adds', async () => {
  const { c, store } = await setup();
  const original = c.getSnapshot().ui.tasks;
  c.dispatch({ type: 'blurEdit', uid: 'trip', title: '  ' });
  c.dispatch({ type: 'addAtEnd' });
  await c.flush();
  c.dispatch({ type: 'addAtEnd' });
  c.dispatch({ type: 'blurEdit', uid: c.getSnapshot().ui.editingUid!, title: '\t' });
  await c.flush();
  expect(store.calls).toEqual([]);
  expect(c.getSnapshot().ui.tasks).toEqual(original);
});
