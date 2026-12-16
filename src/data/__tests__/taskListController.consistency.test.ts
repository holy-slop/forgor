import { createTodoIcs, type Task } from '../../model';
import { MemoryTodoStore } from '../memoryStore';
import { TaskListController } from '../taskListController';

/**
 * Reads and writes overlap: a REPORT must never swap the server base (ETag) under a pending or
 * in-flight local write, and an older REPORT must never win over a newer one.
 */

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');
const A = 'memory://test/a/';

function task(uid: string, title: string, sortOrder: number, extra: Partial<Task> = {}): Task {
  return { uid, title, tags: [], completed: false, sortOrder, ...extra };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/**
 * A REPORT takes its data when it is sent and can be held before it is answered (a slow
 * response); a PUT can be held before it reaches the store.
 */
class SlowStore extends MemoryTodoStore {
  reportGates: Promise<void>[] = [];
  putGate?: Promise<void>;
  reportsSent = 0;
  override async listTodos(listUrl: string) {
    const data = await super.listTodos(listUrl);
    const held = this.reportGates[this.reportsSent++];
    await held;
    return data;
  }
  override async updateTodo(obj: { url: string; etag: string }, ics: string) {
    await this.putGate;
    return super.updateTodo(obj, ics);
  }
}

async function setup() {
  const store = new SlowStore(A);
  store.seed('milk', createTodoIcs(task('milk', 'Milk', 1024), SEEDED));
  store.seed('eggs', createTodoIcs(task('eggs', 'Eggs', 2048), SEEDED));
  const c = new TaskListController(store, A, { now: () => NOW });
  await c.refresh();
  store.calls.length = 0;
  store.reportsSent = 0;
  return { store, c };
}

const remoteRename = (store: MemoryTodoStore, uid: string, title: string) =>
  store.tamper(`${A}${uid}.ics`, (ics) => ics.replace(/SUMMARY:.*/, `SUMMARY:${title}`));
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('TaskListController: refresh keeps the base of pending writes', () => {
  it('a failed edit, then a remote edit, then refresh: the next write gets a 412, the server version wins', async () => {
    const { store, c } = await setup();
    store.failNext = (call) => (call === 'PUT milk.ics' ? new TypeError('Network request failed') : false);
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await c.flush();
    expect(c.isDirty('milk')).toBe(true);

    remoteRename(store, 'milk', 'Milk (web)');
    await c.refresh();
    expect(c.getSnapshot().ui.tasks.milk.title).toBe('Oat milk'); // the unsynced edit is still shown

    store.calls.length = 0;
    await c.flush();
    expect(store.calls).toEqual(['PUT milk.ics', 'GET']); // 412, then the server version
    expect(store.icsOf('milk')).toContain('SUMMARY:Milk (web)');
    expect(c.getSnapshot().ui.tasks.milk.title).toBe('Milk (web)');
    expect(c.getSnapshot().notice).toMatch(/changed on the server/);
  });

  it('a REPORT answered while a PUT is in flight does not replace that task', async () => {
    const { store, c } = await setup();
    const put = gate();
    store.putGate = put.promise;
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await c.refresh(); // sent and answered before the PUT reaches the server
    expect(c.getSnapshot().ui.tasks.milk.title).toBe('Oat milk');
    put.open();
    await c.flush();
    store.calls.length = 0;
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Soy milk' });
    await c.flush();
    expect(store.calls).toEqual(['PUT milk.ics']); // no 412: the base is the one our PUT produced
    expect(store.icsOf('milk')).toContain('SUMMARY:Soy milk');
  });

  it('a REPORT sent before a PUT and answered after it does not revert the edit or its ETag', async () => {
    const { store, c } = await setup();
    const slow = gate();
    store.reportGates = [slow.promise];
    const refreshing = c.refresh(); // takes the old data now, answers later
    await tick();
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat milk' });
    await c.flush();
    slow.open();
    await refreshing;
    expect(c.getSnapshot().ui.tasks.milk.title).toBe('Oat milk');
    store.calls.length = 0;
    c.dispatch({ type: 'rename', uid: 'milk', title: 'Soy milk' });
    await c.flush();
    expect(store.calls).toEqual(['PUT milk.ics']);
  });

  it('tasks created or deleted while a REPORT was out are neither dropped nor resurrected', async () => {
    const { store, c } = await setup();
    const slow = gate();
    store.reportGates = [slow.promise];
    const refreshing = c.refresh();
    await tick();
    c.dispatch({ type: 'addAtEnd' });
    const uid = c.getSnapshot().ui.editingUid!;
    c.dispatch({ type: 'blurEdit', uid, title: 'Bread' });
    c.dispatch({ type: 'delete', uid: 'eggs' });
    await c.flush();
    slow.open();
    await refreshing;
    expect(Object.values(c.getSnapshot().ui.tasks).map((t) => t.title).sort()).toEqual(['Bread', 'Milk']);
  });
});

describe('TaskListController: reads are serialized', () => {
  it('a second refresh is sent only after the first was applied, so an older answer never wins', async () => {
    const { store, c } = await setup();
    const first = gate();
    store.reportGates = [first.promise];
    const screen = c.refresh(); // e.g. pull to refresh: old data, slow answer
    await tick();
    remoteRename(store, 'milk', 'Milk (web)');
    const account = c.refresh(); // e.g. the account store after a ctag change
    await tick();
    expect(store.calls).toEqual(['REPORT']); // the second REPORT waits
    first.open();
    await Promise.all([screen, account]);
    expect(store.calls).toEqual(['REPORT', 'REPORT']);
    expect(c.getSnapshot().ui.tasks.milk.title).toBe('Milk (web)');
  });
});

it('does not requeue an in-flight failure or send later edits after losing write access', async () => {
  const { c, store } = await setup();
  const put = gate();
  store.putGate = put.promise;
  store.failNext = () => true;
  c.dispatch({ type: 'rename', uid: 'milk', title: 'Oat' });
  c.dispatch({ type: 'delete', uid: 'eggs' });
  c.setReadOnly(true);
  put.open();
  await c.flush();
  expect(c.getSnapshot().pending).toBe(0);
  expect(c.getSnapshot().ui.tasks.eggs.title).toBe('Eggs');
  expect(c.getSnapshot().ui.tasks.milk.title).toBe('Milk');
  expect(store.calls).toEqual(['PUT milk.ics']);
});
