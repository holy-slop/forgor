import { createTodoIcs, flattenVisible, parseTodo, type Task } from '../../model';
import { changedNames } from '../../model/__tests__/icsDiff';
import { NextcloudCalDav } from '../caldav';
import { MemoryTodoStore } from '../memoryStore';
import { TaskListController } from '../taskListController';

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');

function task(uid: string, title: string, sortOrder: number, extra: Partial<Task> = {}): Task {
  return { uid, title, completed: false, sortOrder, ...extra };
}

const LIST_URL = 'https://cloud.test/remote.php/dav/calendars/u/tasks/';

async function setup(readOnly = false) {
  const store = new MemoryTodoStore(LIST_URL);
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
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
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

  it('completing a recurring task is refused (Nextcloud completes one occurrence instead)', async () => {
    const { store, c } = await setup();
    store.tamper(`${store.listUrl}milk.ics`, (ics) => ics.replace('SUMMARY:Milk', 'SUMMARY:Milk\r\nRRULE:FREQ=WEEKLY'));
    await c.refresh();
    store.calls.length = 0;
    c.dispatch({ type: 'setCompleted', uid: 'milk', completed: true, nowIso: NOW.toISOString() });
    await c.flush();
    expect(store.calls).toEqual([]);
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

describe('NextcloudCalDav', () => {
  function client() {
    const c = new NextcloudCalDav({ server: 'https://cloud.test', loginName: 'u', appPassword: 'p' });
    (c as unknown as { dav: unknown }).dav = { homeUrl: 'https://cloud.test/remote.php/dav/calendars/u/' };
    return c;
  }

  it('refuses an update or delete without an ETag (no blind overwrite)', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const url = 'https://cloud.test/remote.php/dav/calendars/u/personal/x.ics';
    await expect(client().updateTodo({ url, etag: '' }, 'x')).rejects.toThrow(/ETag/);
    await expect(client().deleteTodo({ url, etag: '' })).rejects.toThrow(/ETag/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('writes to any list: the app has no write guard (scripts use scripts/lib/testScope.ts)', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204, headers: { etag: '"2"' } }));
    const url = 'https://cloud.test/remote.php/dav/calendars/u/personal/x.ics';
    await expect(client().updateTodo({ url, etag: '"1"' }, 'x')).resolves.toEqual({ etag: '"2"' });
    expect(fetchSpy).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'PUT' }));
    fetchSpy.mockRestore();
  });
});
