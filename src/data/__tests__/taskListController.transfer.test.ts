import { createTodoIcs, flattenVisible, parseTodo, type Task } from '../../model';
import { changedNames } from '../../model/__tests__/icsDiff';
import { HttpError } from '../errors';
import { MemoryTodoStore } from '../memoryStore';
import { TaskListController } from '../taskListController';

/**
 * The controller hooks the account store uses: error reporting, permissions, and the transfer
 * lease (a reserved list refuses edits; only the lease releases/adopts/places tasks).
 */

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');
const A = 'memory://test/a/';
const B = 'memory://test/b/';

function task(uid: string, title: string, sortOrder: number, extra: Partial<Task> = {}): Task {
  return { uid, title, tags: [], completed: false, sortOrder, ...extra };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/** Lets a test hold a PUT before it reaches the store. */
class SlowStore extends MemoryTodoStore {
  putGate?: Promise<void>;
  override async updateTodo(obj: { url: string; etag: string }, ics: string) {
    await this.putGate;
    return super.updateTodo(obj, ics);
  }
}

async function setup() {
  const store = new SlowStore(A, [B]);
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
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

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

  it('logs a write failure by category only (never the raw message)', async () => {
    const store = new MemoryTodoStore(A);
    store.seed('milk', createTodoIcs(task('milk', 'Milk', 1024), SEEDED));
    const logs: string[] = [];
    const c = new TaskListController(store, A, { now: () => NOW, log: (m) => logs.push(m) });
    await c.refresh();
    store.failNext = (call) => (call === 'PUT milk.ics' ? new Error('https://host.example/SENSITIVE-MARKER') : false);
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await c.flush();
    expect(logs.join('\n')).not.toContain('SENSITIVE-MARKER');
    expect(logs).toContain('write failed: error');
    // The list screen shows `error`: safe text only, for writes and reads alike.
    expect(c.getSnapshot().error).toBe('Something went wrong.');
    store.failNext = (call) => (call === 'REPORT' ? new Error('https://host.example/SENSITIVE-MARKER') : false);
    await expect(c.refresh()).rejects.toThrow();
    expect(c.getSnapshot().error).toBe('Something went wrong.');
  });
});

describe('TaskListController: permissions', () => {
  it('becomes read-only and writable again without changing identity', async () => {
    const { store, a } = await setup();
    a.setReadOnly(true);
    expect(a.getSnapshot().readOnly).toBe(true);
    a.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await a.flush();
    expect(store.calls).toEqual([]);
    expect(a.getSnapshot().ui.tasks.milk.title).toBe('Milk');

    a.setReadOnly(false);
    a.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await a.flush();
    expect(store.calls).toEqual(['PUT milk.ics']);
  });
});

describe('TaskListController: transfer lease', () => {
  it('a reserved list refuses edits from dispatch (UI-only actions still work) until the lease ends', async () => {
    const { store, a } = await setup();
    const lease = await a.reserve();
    expect(a.getSnapshot().reserved).toBe(true);
    a.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    a.dispatch({ type: 'addAtEnd' });
    a.dispatch({ type: 'delete', uid: 'trip' });
    a.dispatch({ type: 'startEditing', uid: 'milk' });
    a.dispatch({ type: 'toggleCollapsed', uid: 'trip' });
    await a.flush();
    expect(store.calls).toEqual([]);
    expect(titles(a)).toEqual(['Plan trip', '  Book hotel', 'Milk']);
    expect(a.getSnapshot().ui.editingUid).toBeUndefined();
    expect(a.getSnapshot().ui.collapsed.has('trip')).toBe(true);
    expect(a.getSnapshot().notice).toMatch(/being moved/);

    lease.end();
    expect(a.getSnapshot().reserved).toBe(false);
    a.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await a.flush();
    expect(store.calls).toEqual(['PUT milk.ics']);
  });

  it('reserve waits for writes in flight (the worker is drained before the snapshot)', async () => {
    const { store, a } = await setup();
    const put = gate();
    store.putGate = put.promise;
    a.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    let reserved = false;
    const leasing = a.reserve().then((l) => {
      reserved = true;
      return l;
    });
    await tick();
    expect(reserved).toBe(false);
    put.open();
    const lease = await leasing;
    expect(a.isDirty('milk')).toBe(false);
    expect(a.serverEntry('milk')!.ics).toContain('SUMMARY:Oat milk');
    lease.end();
  });

  it('refreshes requested while reserved run after the lease ends', async () => {
    const { store, a } = await setup();
    const lease = await a.reserve();
    const refreshed = a.refresh();
    await tick();
    expect(store.calls).toEqual([]);
    lease.release(['milk']);
    store.objects.delete(`${A}milk.ics`); // what a MOVE does on the server
    lease.end();
    await refreshed;
    expect(store.calls).toEqual(['REPORT']);
    expect(titles(a)).toEqual(['Plan trip', '  Book hotel']);
  });

  it('release forgets tasks locally without any request', async () => {
    const { store, a } = await setup();
    a.dispatch({ type: 'startEditing', uid: 'hotel' });
    const lease = await a.reserve();
    lease.release(['trip', 'hotel']);
    lease.end();
    await a.flush();
    expect(store.calls).toEqual([]);
    expect(titles(a)).toEqual(['Milk']);
    expect(a.getSnapshot().ui.editingUid).toBeUndefined();
    expect(a.serverEntry('trip')).toBeUndefined();
  });

  it('adopt takes moved objects as they are; later edits write to the new URL', async () => {
    const { store, a, b } = await setup();
    const la = await a.reserve();
    const lb = await b.reserve();
    const moved = [];
    for (const uid of ['trip', 'hotel']) {
      const entry = a.serverEntry(uid)!;
      const res = await store.moveTodo(entry, B);
      moved.push({ url: res.url, etag: res.etag!, ics: entry.ics });
    }
    la.release(['trip', 'hotel']);
    store.calls.length = 0;
    lb.adopt(moved);
    la.end();
    lb.end();
    await b.flush();
    expect(store.calls).toEqual([]);
    expect(titles(b)).toEqual(['Plan trip', '  Book hotel', 'Report', 'Mail']); // sort-order tie: by uid

    b.dispatch({ type: 'rename', uid: 'hotel', title: 'Book a hotel' });
    await b.flush();
    expect(store.calls).toEqual(['PUT hotel.ics']);
    expect(store.icsOf('hotel', B)).toContain('SUMMARY:Book a hotel');
  });

  it('placeAtEnd makes the task the last top-level task: one PUT (RELATED-TO, sort order)', async () => {
    const { store, a, b } = await setup();
    const entry = a.serverEntry('hotel')!;
    const lb = await b.reserve();
    const res = await store.moveTodo(entry, B);
    store.calls.length = 0;
    lb.adopt([{ url: res.url, etag: res.etag!, ics: entry.ics }]);
    expect(lb.placeAtEnd('hotel')).toEqual({ sortOrder: 4096 + 1024 });
    await lb.flush();
    lb.end();
    expect(store.calls).toEqual(['PUT hotel.ics']);
    expect(titles(b)).toEqual(['Report', 'Mail', 'Book hotel']);
    const written = store.icsOf('hotel', B)!;
    expect(changedNames(entry.ics, written)).toEqual(['DTSTAMP', 'LAST-MODIFIED', 'RELATED-TO', 'X-APPLE-SORT-ORDER']);
    const t = parseTodo(written)!.task;
    expect(t.parentUid).toBeUndefined();
    expect(t.sortOrder).toBe(4096 + 1024);
  });

  it('placeAtEnd in a read-only list never writes', async () => {
    const store = new MemoryTodoStore(A);
    store.seed('x', createTodoIcs(task('x', 'X', 1024, { parentUid: 'gone' }), SEEDED));
    const ro = new TaskListController(store, A, { readOnly: true, now: () => NOW });
    await ro.refresh();
    store.calls.length = 0;
    const lease = await ro.reserve();
    expect(lease.placeAtEnd('x')).toBeUndefined();
    await lease.flush();
    lease.end();
    expect(store.calls).toEqual([]);
  });

  it('a lease cannot be used after it ended', async () => {
    const { a } = await setup();
    const lease = await a.reserve();
    lease.end();
    expect(() => lease.release(['milk'])).toThrow(/ended/);
  });
});
