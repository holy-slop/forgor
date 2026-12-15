import { createTodoIcs, flattenVisible, parseTodo, type Task } from '../../model';
import { changedNames } from '../../model/__tests__/icsDiff';
import { HttpError } from '../errors';
import { MemoryTodoStore } from '../memoryStore';
import { TaskListController } from '../taskListController';

/** The controller hooks the account store uses: error reporting, and release/adopt for moves. */

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');
const A = 'memory://test/a/';
const B = 'memory://test/b/';

function task(uid: string, title: string, sortOrder: number, extra: Partial<Task> = {}): Task {
  return { uid, title, tags: [], completed: false, sortOrder, ...extra };
}

async function setup() {
  const store = new MemoryTodoStore(A, [B]);
  store.seed('trip', createTodoIcs(task('trip', 'Plan trip', 1024), SEEDED));
  store.seed('hotel', createTodoIcs(task('hotel', 'Book hotel', 1024, { parentUid: 'trip' }), SEEDED));
  store.seed('milk', createTodoIcs(task('milk', 'Milk', 2048), SEEDED));
  store.seed('work', createTodoIcs(task('work', 'Report', 1024), SEEDED), B);
  store.seed('mail', createTodoIcs(task('mail', 'Mail', 4096), SEEDED), B);
  const errors: unknown[] = [];
  const a = new TaskListController(store, A, { now: () => NOW, onError: (e) => errors.push(e) });
  const b = new TaskListController(store, B, { now: () => NOW, onError: (e) => errors.push(e) });
  await a.refresh();
  await b.refresh();
  store.calls.length = 0;
  return { store, a, b, errors };
}

const titles = (c: TaskListController) =>
  flattenVisible(c.getSnapshot().ui.tasks, { collapsed: new Set(), showCompleted: true }).map(
    (r) => `${'  '.repeat(r.depth)}${r.task.title}`
  );

describe('TaskListController: onError', () => {
  it('receives refresh failures (and refresh still rejects)', async () => {
    const { store, a, errors } = await setup();
    const failure = new HttpError('Request failed (HTTP 401)', 401);
    store.failNext = (call) => (call === 'REPORT' ? failure : false);
    await expect(a.refresh()).rejects.toBe(failure);
    expect(errors).toEqual([failure]);
  });

  it('receives write failures; the task stays dirty', async () => {
    const { store, a, errors } = await setup();
    const offline = new TypeError('Network request failed');
    store.failNext = (call) => (call === 'PUT milk.ics' ? offline : false);
    a.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await a.flush();
    expect(errors).toEqual([offline]);
    expect(a.isDirty('milk')).toBe(true);
    await a.flush();
    expect(a.isDirty('milk')).toBe(false);
    expect(store.icsOf('milk')).toContain('SUMMARY:Oat milk');
  });
});

describe('TaskListController: release and adopt', () => {
  it('release forgets tasks locally without any request', async () => {
    const { store, a } = await setup();
    a.dispatch({ type: 'startEditing', uid: 'hotel' });
    a.release(['trip', 'hotel']);
    await a.flush();
    expect(store.calls).toEqual([]);
    expect(titles(a)).toEqual(['Milk']);
    expect(a.getSnapshot().ui.editingUid).toBeUndefined();
    expect(a.serverEntry('trip')).toBeUndefined();
  });

  it('adopt takes moved objects as they are; later edits write to the new URL', async () => {
    const { store, a, b } = await setup();
    const moved = [];
    for (const uid of ['trip', 'hotel']) {
      const entry = a.serverEntry(uid)!;
      const res = await store.moveTodo(entry, B);
      moved.push({ url: res.url, etag: res.etag!, ics: entry.ics });
    }
    a.release(['trip', 'hotel']);
    store.calls.length = 0;
    b.adopt(moved);
    await b.flush();
    expect(store.calls).toEqual([]);
    expect(titles(b)).toEqual(['Plan trip', '  Book hotel', 'Report', 'Mail']); // sort-order tie: by uid

    b.dispatch({ type: 'rename', uid: 'hotel', title: 'Book a hotel' });
    await b.flush();
    expect(store.calls).toEqual(['PUT hotel.ics']);
    expect(store.icsOf('hotel', B)).toContain('SUMMARY:Book a hotel');
  });

  it('adopt with placeAtEnd makes the task the last top-level task: one PUT (RELATED-TO, sort order)', async () => {
    const { store, a, b } = await setup();
    const entry = a.serverEntry('hotel')!;
    const res = await store.moveTodo(entry, B);
    a.release(['hotel']);
    store.calls.length = 0;
    b.adopt([{ url: res.url, etag: res.etag!, ics: entry.ics }], 'hotel');
    await b.flush();
    expect(store.calls).toEqual(['PUT hotel.ics']);
    expect(titles(b)).toEqual(['Report', 'Mail', 'Book hotel']);
    const written = store.icsOf('hotel', B)!;
    expect(changedNames(entry.ics, written)).toEqual(['DTSTAMP', 'LAST-MODIFIED', 'RELATED-TO', 'X-APPLE-SORT-ORDER']);
    const t = parseTodo(written)!.task;
    expect(t.parentUid).toBeUndefined();
    expect(t.sortOrder).toBe(4096 + 1024);
    expect(titles(a)).toEqual(['Plan trip', 'Milk']);
  });

  it('adopt into a read-only list never writes', async () => {
    const store = new MemoryTodoStore(A, [B]);
    const url = store.seed('x', createTodoIcs(task('x', 'X', 1024, { parentUid: 'gone' }), SEEDED));
    const ro = new TaskListController(store, A, { readOnly: true, now: () => NOW });
    await ro.refresh();
    const obj = (await store.listTodos(A))[0];
    store.calls.length = 0;
    ro.adopt([{ ...obj, url }], 'x');
    await ro.flush();
    expect(store.calls).toEqual([]);
  });
});
