import { createTodoIcs, parseTodo, type Task } from '../../model';
import { AccountStore } from '../accountStore';
import { OfflineError } from '../errors';
import { MemoryKeyValueStore } from '../local';
import { MemoryTodoStore } from '../memoryStore';
import { MemorySyncStore } from '../sync/store';
import type { Timers } from '../sync/writeBehind';
import { TaskListController } from '../taskListController';
import { fromRecords, keptKey, keptSeqKey, taskKey, taskPrefix, toRecord, type TaskRecord } from '../taskRecords';
import { instrument, listEntry } from './helpers/caldav';

/**
 * C1: a list controller persists its per-task records (docs/architecture.md, "Local storage") and a new
 * controller on the same stores hydrates them, so edits survive a restart and the list shows offline.
 */

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');
const LIST_URL = 'https://cloud.test/remote.php/dav/calendars/u/tasks/';
const offline = () => new OfflineError();

function t(uid: string, extra: Partial<Task> = {}): Task {
  return { uid, title: uid, tags: [], completed: false, sortOrder: 1, ...extra };
}

function stores(...tasks: Task[]) {
  const todos = instrument(new MemoryTodoStore(LIST_URL));
  for (const task of tasks) todos.seed(task.uid, createTodoIcs(task, SEEDED));
  return { todos, records: new MemorySyncStore() };
}

function controller(todos: MemoryTodoStore, records: MemorySyncStore, readOnly = false, timers?: Timers) {
  return new TaskListController(todos, LIST_URL, { records, readOnly, now: () => NOW, timers });
}

/** Retry timers run by hand. */
function manualTimers() {
  const pending: { fn: () => void; ms: number }[] = [];
  const timers: Timers = {
    set(fn, ms) {
      const entry = { fn, ms };
      pending.push(entry);
      return () => {
        const i = pending.indexOf(entry);
        if (i >= 0) pending.splice(i, 1);
      };
    },
  };
  return { timers, due: () => pending.map((p) => p.ms), fire: () => pending.shift()?.fn() };
}

const UNREADABLE = "Saved changes for this list couldn't be read.";
const rows = (records: MemorySyncStore) => (records as unknown as { rows: Map<string, string> }).rows;

/** Lets queued promise callbacks (the store's async calls, the write-behind batch) run. */
const settle = async (turns = 20) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

const serverTitle = (todos: MemoryTodoStore, uid: string) =>
  parseTodo(todos.objects.get(`${LIST_URL}${uid}.ics`)!.ics)!.task.title;

describe('TaskListController persistence', () => {
  it('an edit survives a restart: the new controller is dirty with it and flush writes it', async () => {
    const { todos, records } = stores(t('m'));
    const first = controller(todos, records);
    await first.refresh();
    todos.failWhen = (call) => call.startsWith('PUT') && offline();
    first.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await first.flush();
    await first.persisted();
    expect(first.getSnapshot().pending).toBe(1);

    // Restart: a new controller on the same stores, still offline.
    const second = controller(todos, records);
    await second.hydrate();
    expect(second.getSnapshot().ui.tasks.m.title).toBe('Milk');
    expect(second.isDirty('m')).toBe(true);
    expect(second.getSnapshot().pending).toBe(1);
    expect(second.getSnapshot().loadedOnce).toBe(true);

    todos.failWhen = undefined;
    await second.flush();
    expect(serverTitle(todos, 'm')).toBe('Milk');
    expect(second.getSnapshot().pending).toBe(0);
    await second.persisted();
    const record = await records.get<TaskRecord>(taskKey(LIST_URL, 'm'));
    expect(record?.dirty).toBe(false);
    expect(record?.local).toBeUndefined();
    expect(record?.uncertain).toBeUndefined();
    expect(parseTodo(record!.base!.ics)!.task.title).toBe('Milk');
  });

  it('a write in flight is recorded as uncertain before the PUT is answered', async () => {
    const { todos, records } = stores(t('m'));
    const c = controller(todos, records);
    await c.refresh();
    todos.gate.hold((call) => call === 'PUT m.ics');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    const done = c.flush();
    while (!todos.calls.includes('PUT m.ics')) await Promise.resolve();

    const inFlight = await records.get<TaskRecord>(taskKey(LIST_URL, 'm'));
    expect(inFlight?.dirty).toBe(true);
    expect(inFlight?.local?.title).toBe('Milk');
    expect(inFlight?.uncertain?.map((u) => u.title)).toEqual(['Milk']);

    todos.gate.release();
    await done;
    await c.persisted();
    const after = await records.get<TaskRecord>(taskKey(LIST_URL, 'm'));
    expect(after?.uncertain).toBeUndefined();
    expect(after?.dirty).toBe(false);
    expect(after?.base?.etag).toBe(todos.objects.get(`${LIST_URL}m.ics`)!.etag);
  });

  it('a crash after an unanswered PUT continues from the recorded candidate (412 matches it)', async () => {
    const { todos, records } = stores(t('m'));
    const first = controller(todos, records);
    await first.refresh();
    // The PUT takes effect on the server, but the app dies before its answer arrives.
    todos.afterRequest = (call) => (call === 'PUT m.ics' ? new Promise<void>(() => {}) : undefined);
    first.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    void first.flush();
    while (!todos.calls.includes('PUT m.ics')) await Promise.resolve();
    await settle();
    expect(serverTitle(todos, 'm')).toBe('Milk');
    todos.afterRequest = undefined;

    const second = controller(todos, records);
    await second.hydrate();
    expect(second.isDirty('m')).toBe(true);
    await second.flush();
    expect(second.getSnapshot().notice).toBeUndefined(); // no "changed on the server" conflict
    expect(second.getSnapshot().ui.tasks.m.title).toBe('Milk');
    expect(second.getSnapshot().pending).toBe(0);
  });

  it('a refresh persists the bases; hydrating offline shows the tasks and loadedOnce', async () => {
    const { todos, records } = stores(t('m'), t('n', { parentUid: 'm' }));
    const first = controller(todos, records);
    await first.refresh();
    await first.persisted();

    todos.failWhen = offline;
    const second = controller(todos, records);
    expect(second.getSnapshot().loadedOnce).toBe(false);
    await second.hydrate();
    expect(Object.keys(second.getSnapshot().ui.tasks).sort()).toEqual(['m', 'n']);
    expect(second.getSnapshot().ui.tasks.n.parentUid).toBe('m');
    expect(second.getSnapshot().loadedOnce).toBe(true);
    expect(second.getSnapshot().pending).toBe(0);
    expect(second.serverEntry('m')?.etag).toBe(todos.objects.get(`${LIST_URL}m.ics`)!.etag);
    // The cache may be out of date until a read succeeds.
    expect(second.unread()).toBe(true);
    await expect(second.refresh()).rejects.toThrow();
    expect(Object.keys(second.getSnapshot().ui.tasks).sort()).toEqual(['m', 'n']);

    todos.failWhen = undefined;
    await second.refresh();
    expect(second.unread()).toBe(false);
  });

  it('a list never cached stays unloaded after hydrate', async () => {
    const { todos, records } = stores(t('m'));
    const c = controller(todos, records);
    await c.hydrate();
    expect(c.getSnapshot().loadedOnce).toBe(false);
    expect(c.getSnapshot().ui.tasks).toEqual({});
  });

  it('records of a clean task store only the base', async () => {
    const { todos, records } = stores(t('m'));
    const c = controller(todos, records);
    await c.refresh();
    await c.persisted();
    const obj = todos.objects.get(`${LIST_URL}m.ics`)!;
    expect(await records.get(taskKey(LIST_URL, 'm'))).toEqual({
      base: { url: `${LIST_URL}m.ics`, etag: obj.etag, ics: obj.ics },
      dirty: false,
      rev: 0,
    });
  });

  it('a task deleted on the server loses its record on refresh; a local delete is recorded until sent', async () => {
    const { todos, records } = stores(t('m'), t('n'));
    const c = controller(todos, records);
    await c.refresh();
    todos.failWhen = (call) => call.startsWith('DELETE') && offline();
    c.dispatch({ type: 'delete', uid: 'm' });
    await c.flush();
    await c.persisted();
    expect(await records.get<TaskRecord>(taskKey(LIST_URL, 'm'))).toMatchObject({ dirty: true, deleted: { reason: 'user' } });

    const second = controller(todos, records);
    await second.hydrate();
    expect(second.getSnapshot().ui.tasks.m).toBeUndefined();
    expect(second.isDirty('m')).toBe(true);
    todos.failWhen = undefined;
    await second.flush();
    await second.persisted();
    expect(await records.get(taskKey(LIST_URL, 'm'))).toBeUndefined();
    expect(todos.objects.has(`${LIST_URL}m.ics`)).toBe(false);

    todos.objects.delete(`${LIST_URL}n.ics`);
    await second.refresh();
    await second.persisted();
    expect(await records.get(taskKey(LIST_URL, 'n'))).toBeUndefined();
  });

  it('a new task survives a restart and is created afterwards; a blank draft is not persisted', async () => {
    const { todos, records } = stores();
    const first = controller(todos, records);
    await first.refresh();
    todos.failWhen = (call) => call.startsWith('PUT') && offline();
    first.dispatch({ type: 'setTasks', tasks: { new: t('new', { title: 'Bread' }), blank: t('blank', { title: '' }) } });
    await first.flush();
    await first.persisted();
    expect(await records.get(taskKey(LIST_URL, 'blank'))).toBeUndefined();

    const second = controller(todos, records);
    await second.hydrate();
    expect(Object.keys(second.getSnapshot().ui.tasks)).toEqual(['new']);
    todos.failWhen = undefined;
    await second.flush();
    expect(serverTitle(todos, 'new')).toBe('Bread');
  });

  it('kept titles survive a restart, take ids from a persisted counter, and Discard removes them', async () => {
    const { todos, records } = stores(t('m'), t('n'));
    const first = controller(todos, records, true);
    await first.refresh();
    first.watchInput(() => ({ m: 'Typed once' }));
    expect(first.stageInput()).toBe(1);
    await first.persisted();
    const [kept] = first.getSnapshot().kept;
    expect(await records.get(keptKey(LIST_URL, kept.id))).toEqual(kept);

    const second = controller(todos, records, true);
    await second.hydrate();
    expect(second.getSnapshot().kept).toEqual([kept]);
    expect(second.getSnapshot().pending).toBe(1);
    second.discardKept(kept.id);
    await second.persisted();
    expect(await records.get(keptKey(LIST_URL, kept.id))).toBeUndefined();
    expect(await records.get(keptSeqKey(LIST_URL))).toBe(kept.id);

    // The counter is not reset by an empty list of kept titles.
    const third = controller(todos, records, true);
    await third.hydrate();
    expect(third.getSnapshot().kept).toEqual([]);
    third.watchInput(() => ({ n: 'Typed twice' }));
    third.stageInput();
    expect(third.getSnapshot().kept[0].id).toBeGreaterThan(kept.id);
  });

  it('changes of one turn are written in one batch', async () => {
    const { todos, records } = stores(t('m'), t('n'));
    const c = controller(todos, records);
    await c.refresh();
    await c.persisted();
    todos.gate.hold();
    const batch = jest.spyOn(records, 'batch');
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    c.dispatch({ type: 'rename', uid: 'n', title: 'Nuts' });
    await settle();
    expect(batch).toHaveBeenCalled();
    const keys = batch.mock.calls[0][0].map((p) => p.key).sort();
    expect(keys).toEqual([taskKey(LIST_URL, 'm'), taskKey(LIST_URL, 'n')]);
    todos.gate.release();
    await c.flush();
  });

  it('the worker sends nothing before the change is persisted', async () => {
    const { todos, records } = stores(t('m'));
    const c = controller(todos, records);
    await c.refresh();
    await c.persisted();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const original = records.batch.bind(records);
    jest.spyOn(records, 'batch').mockImplementation(async (puts, deletes) => {
      await held;
      return original(puts, deletes);
    });
    todos.calls.length = 0;
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    const done = c.flush();
    await settle();
    expect(todos.calls).toEqual([]);
    release();
    await done;
    expect(todos.calls).toContain('PUT m.ics');
  });

  it('scans of one list never read another list whose URL extends it', async () => {
    const { todos, records } = stores(t('m'));
    const c = controller(todos, records);
    await c.refresh();
    await c.persisted();
    const other = `${LIST_URL}nested/`;
    expect(taskKey(other, 'x').startsWith(taskPrefix(LIST_URL))).toBe(false);
    await records.batch([{ key: taskKey(other, 'x'), value: toRecord({ dirty: true, rev: 1, local: t('x') }) }]);
    const second = controller(todos, records);
    await second.hydrate();
    expect(Object.keys(second.getSnapshot().ui.tasks)).toEqual(['m']);
  });

  it('a corrupt or malformed record blocks sending for the list and stays out of the view', async () => {
    const { todos, records } = stores(t('m'), t('n'), t('o'));
    const first = controller(todos, records);
    await first.refresh();
    await first.persisted();
    (records as unknown as { rows: Map<string, string> }).rows.set(taskKey(LIST_URL, 'n'), '{nope');
    await records.batch([{ key: taskKey(LIST_URL, 'o'), value: { dirty: 'yes', rev: 1 } }]);

    const second = controller(todos, records);
    await second.hydrate();
    const snap = second.getSnapshot();
    expect(snap.error).toBe("Saved changes for this list couldn't be read.");
    expect(Object.keys(snap.ui.tasks)).toEqual(['m']);
    await second.refresh();
    expect(Object.keys(second.getSnapshot().ui.tasks)).toEqual(['m']);
    expect(second.getSnapshot().error).toBe("Saved changes for this list couldn't be read.");

    todos.calls.length = 0;
    second.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await second.flush();
    await second.persisted();
    expect(todos.calls.filter((c) => !c.startsWith('REPORT'))).toEqual([]);
    expect(second.getSnapshot().pending).toBe(3); // the edit and both unreadable records
    expect(second.getSnapshot().waiting).toBe(3);
    // The unreadable records are left as they are.
    expect((records as unknown as { rows: Map<string, string> }).rows.get(taskKey(LIST_URL, 'n'))).toBe('{nope');
    expect(await records.get(taskKey(LIST_URL, 'o'))).toEqual({ dirty: 'yes', rev: 1 });
  });

  it('a record that fails to load (store error) blocks sending without overwriting records', async () => {
    const { todos, records } = stores(t('m'));
    const first = controller(todos, records);
    await first.refresh();
    await first.persisted();
    const before = await records.scan('');
    jest.spyOn(records, 'scan').mockRejectedValue(new Error('disk'));
    const second = controller(todos, records);
    await second.hydrate();
    expect(second.getSnapshot().error).toBe("Saved changes for this list couldn't be read.");
    await second.refresh();
    second.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await second.flush();
    await second.persisted();
    expect(todos.calls.filter((c) => c.startsWith('PUT'))).toEqual([]);
    jest.restoreAllMocks();
    expect(await records.scan('')).toEqual(before);
  });
});

describe('TaskListController persistence: robustness (review round 1)', () => {
  it('a refresh without server changes writes no records', async () => {
    const { todos, records } = stores(t('m'), t('n'));
    const c = controller(todos, records);
    await c.refresh();
    await c.persisted();
    const batch = jest.spyOn(records, 'batch');
    await c.refresh();
    await settle();
    await c.persisted();
    expect(batch).not.toHaveBeenCalled();
  });

  it('no PUT is sent until the batch carrying its uncertain payload is stored', async () => {
    const { todos, records } = stores(t('m'));
    const c = controller(todos, records);
    await c.refresh();
    await c.persisted();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const original = records.batch.bind(records);
    jest.spyOn(records, 'batch').mockImplementation(async (puts, deletes) => {
      if (puts.some((p) => (p.value as TaskRecord).uncertain)) await held;
      return original(puts, deletes);
    });
    todos.calls.length = 0;
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    const done = c.flush();
    await settle(50);
    expect(todos.calls).toEqual([]);
    expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'm')))?.local?.title).toBe('Milk'); // earlier batch went through
    release();
    await done;
    expect(todos.calls).toEqual(['PUT m.ics']);
  });

  it('a failed persist is retried with backoff; the PUT waits for it (flush settles) and the error is shown meanwhile', async () => {
    const { todos, records } = stores(t('m'));
    const clock = manualTimers();
    const c = controller(todos, records, false, clock.timers);
    await c.refresh();
    await c.persisted();
    const batch = jest.spyOn(records, 'batch').mockRejectedValue(new Error('disk'));
    todos.calls.length = 0;
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    expect(todos.calls).toEqual([]);
    expect(c.getSnapshot().error).toBe("Changes couldn't be saved on this device.");
    expect(clock.due()).toEqual([1000]);
    clock.fire();
    await settle(50);
    expect(todos.calls).toEqual([]);
    expect(clock.due()).toEqual([2000]);
    batch.mockRestore();
    clock.fire(); // nothing else is called: the recovery resumes the write
    await settle(200);
    expect(todos.calls).toEqual(['PUT m.ics']);
    expect(c.getSnapshot().error).toBeUndefined();
    await c.persisted();
    expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'm')))?.dirty).toBe(false);
  });

  it('while the device store keeps failing, flush settles, nothing is sent and the error is shown', async () => {
    const { todos, records } = stores(t('m'), t('n'));
    const clock = manualTimers();
    const c = controller(todos, records, false, clock.timers);
    await c.refresh();
    await c.persisted();
    jest.spyOn(records, 'batch').mockRejectedValue(new Error('disk'));
    todos.calls.length = 0;
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    c.dispatch({ type: 'delete', uid: 'n' });
    await c.flush();
    expect(todos.calls).toEqual([]);
    expect(c.getSnapshot().error).toBe("Changes couldn't be saved on this device.");
    expect(c.getSnapshot().pending).toBe(2);
    expect(c.isDirty('m') && c.isDirty('n')).toBe(true);
    // Retry/Refresh settles too: the read works, incomplete because of the waiting edits.
    await expect(c.sync()).resolves.toBe(false);
    expect(todos.calls.filter((call) => !call.startsWith('REPORT'))).toEqual([]);
  });

  it('a move can reserve the list while the device store fails', async () => {
    const { todos, records } = stores(t('m'));
    const clock = manualTimers();
    const c = controller(todos, records, false, clock.timers);
    await c.refresh();
    await c.persisted();
    jest.spyOn(records, 'batch').mockRejectedValue(new Error('disk'));
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    const lease = await c.reserve();
    expect(c.getSnapshot().reserved).toBe(true);
    await lease.refresh();
    lease.end();
    expect(c.getSnapshot().reserved).toBe(false);
    expect(todos.calls.filter((call) => call.startsWith('PUT'))).toEqual([]);
  });

  it('when the device store recovers, the retry sends the waiting writes by itself', async () => {
    const { todos, records } = stores(t('m'), t('n'));
    const clock = manualTimers();
    const c = controller(todos, records, false, clock.timers);
    await c.refresh();
    await c.persisted();
    const batch = jest.spyOn(records, 'batch').mockRejectedValue(new Error('disk'));
    todos.calls.length = 0;
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    c.dispatch({ type: 'delete', uid: 'n' });
    await c.flush();
    expect(todos.calls).toEqual([]);
    batch.mockRestore();
    clock.fire(); // nothing else is called: the recovery resumes the writes
    await settle(200);
    expect(todos.calls.sort()).toEqual(['DELETE n.ics', 'PUT m.ics']);
    expect(serverTitle(todos, 'm')).toBe('Milk');
    expect(c.getSnapshot().error).toBeUndefined();
    expect(c.getSnapshot().pending).toBe(0);
    await c.persisted();
    expect(await records.get(taskKey(LIST_URL, 'n'))).toBeUndefined();
    expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'm')))?.dirty).toBe(false);
  });

  it('a recovery while the stopping worker still runs is not lost (one failed persist, then an edit)', async () => {
    const { todos, records } = stores(t('m'));
    const clock = manualTimers();
    const c = controller(todos, records, false, clock.timers);
    await c.refresh();
    await c.persisted();
    jest.spyOn(records, 'batch').mockRejectedValueOnce(new Error('disk'));
    todos.calls.length = 0;
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await settle(100);
    expect(todos.calls).toEqual(['PUT m.ics']);
    expect(c.getSnapshot().pending).toBe(0);
    expect(c.getSnapshot().error).toBeUndefined();
  });

  it('hydrate never rejects: a restored record that throws while applied blocks the list', async () => {
    const { todos, records } = stores(t('m'));
    const local = t('x', { title: 'X' });
    Object.defineProperty(local, 'parentUid', { get: () => { throw new Error('bad'); }, enumerable: false });
    jest.spyOn(records, 'scan').mockImplementation(async (prefix) =>
      prefix.startsWith('task/') ? [{ key: taskKey(LIST_URL, 'x'), value: { dirty: true, rev: 1, local } as never }] : []);
    const c = controller(todos, records);
    await expect(c.hydrate()).resolves.toBeUndefined();
    expect(c.getSnapshot().error).toBe(UNREADABLE);
    const batch = jest.spyOn(records, 'batch');
    await c.refresh();
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    expect(todos.calls.filter((call) => call.startsWith('PUT'))).toEqual([]);
    expect(batch).not.toHaveBeenCalled();
  });

  it('a corrupt kept-title counter does not block sending, is not overwritten, and ids are not reused', async () => {
    const { todos, records } = stores(t('m'));
    const first = controller(todos, records, true);
    await first.refresh();
    first.watchInput(() => ({ m: 'Typed' }));
    first.stageInput();
    await first.persisted();
    const [kept] = first.getSnapshot().kept;
    first.discardKept(kept.id);
    await first.persisted();
    rows(records).set(keptSeqKey(LIST_URL), '{nope');

    const second = controller(todos, records, true);
    await second.hydrate();
    expect(second.getSnapshot().error).toBeUndefined();
    expect(second.getSnapshot().pending).toBe(0);
    second.watchInput(() => ({ m: 'Typed again' }));
    second.stageInput();
    await second.persisted();
    const [next] = second.getSnapshot().kept;
    expect(next.id).toBeGreaterThan(kept.id);
    expect(await records.get(keptKey(LIST_URL, next.id))).toEqual(next);
    expect(rows(records).get(keptSeqKey(LIST_URL))).toBe('{nope');

    // Sending is not blocked: a writable controller on the same records sends an edit.
    const third = controller(todos, records);
    await third.refresh();
    third.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await third.flush();
    expect(serverTitle(todos, 'm')).toBe('Milk');
    expect(rows(records).get(keptSeqKey(LIST_URL))).toBe('{nope');
  });

  it('a restored delete keeps its stored reason', async () => {
    const { todos, records } = stores(t('m'));
    const obj = todos.objects.get(`${LIST_URL}m.ics`)!;
    const base = { url: `${LIST_URL}m.ics`, etag: obj.etag, ics: obj.ics };
    await records.batch([{ key: taskKey(LIST_URL, 'm'), value: { base, dirty: true, rev: 2, deleted: { reason: 'clear' } } }]);
    const c = controller(todos, records);
    await c.hydrate();
    todos.failWhen = (call) => call.startsWith('DELETE') && offline();
    await c.flush();
    await c.persisted();
    expect(await records.get(taskKey(LIST_URL, 'm'))).toEqual({ base, dirty: true, rev: 2, deleted: { reason: 'clear' } });
  });
});

describe('task records', () => {
  const base = { url: `${LIST_URL}m.ics`, etag: '"1"', ics: createTodoIcs(t('m'), SEEDED) };

  it('a clean task is its base; a dirty one adds local; a missing local is a user delete', () => {
    expect(toRecord({ base, dirty: false, rev: 2, local: t('m') })).toEqual({ base, dirty: false, rev: 2 });
    expect(toRecord({ base, dirty: true, rev: 3, local: t('m', { title: 'M' }) })).toEqual({
      base, dirty: true, rev: 3, local: t('m', { title: 'M' }),
    });
    expect(toRecord({ base, dirty: true, rev: 3 })).toEqual({ base, dirty: true, rev: 3, deleted: { reason: 'user' } });
  });

  it('nothing worth keeping is no record', () => {
    expect(toRecord({ dirty: false, rev: 1 })).toBeUndefined();
    expect(toRecord({ dirty: true, rev: 1 })).toBeUndefined();
    expect(toRecord({ dirty: true, rev: 1, local: t('m', { title: ' ' }) })).toBeUndefined();
    expect(toRecord({ dirty: true, rev: 1, local: t('m', { title: '' }), uncertain: [t('m')] })).toBeDefined();
  });

  it('round-trips through fromRecords, re-parsing the base task from its text', () => {
    const record = toRecord({
      base, dirty: true, rev: 4, local: t('m', { title: 'M' }), uncertain: [t('m', { title: 'M' })],
      acknowledged: { url: base.url, task: t('m', { title: 'M' }) }, filename: 'f', held: 'conflict',
    })!;
    const { tasks, corrupt } = fromRecords(LIST_URL, [{ key: taskKey(LIST_URL, 'm'), value: record }]);
    expect(corrupt).toEqual([]);
    expect(tasks).toEqual([{
      uid: 'm', base: { ...base, task: parseTodo(base.ics)!.task }, local: t('m', { title: 'M' }), dirty: true,
      rev: 4, uncertain: [t('m', { title: 'M' })], acknowledged: { url: base.url, task: t('m', { title: 'M' }) },
      filename: 'f', held: 'conflict',
    }]);
  });

  it('malformed records are reported, not guessed', () => {
    const key = (uid: string) => taskKey(LIST_URL, uid);
    const { tasks, corrupt } = fromRecords(LIST_URL, [
      { key: key('a'), value: null },
      { key: key('b'), value: { dirty: true, rev: 1 } }, // dirty without local or deleted
      { key: key('c'), value: { dirty: false, rev: 1, base: { ...base, ics: 'junk' } } },
      { key: key('m'), value: { dirty: false, rev: 1, base: { ...base, etag: 1 } } },
      { key: key('d'), value: { dirty: true, rev: 1, local: t('x') } }, // uid differs from the key
      { key: key('e'), value: { dirty: true, rev: 1, local: t('e'), deleted: { reason: 'user' } } },
      { key: key('f'), value: { dirty: false, rev: 0, base: { ...base } } }, // base of another uid
      { key: key('g'), value: { dirty: true, rev: 1, deleted: { reason: 'later' } } },
    ]);
    expect(tasks).toEqual([]);
    expect(corrupt).toEqual(['a', 'b', 'c', 'm', 'd', 'e', 'f', 'g']);
  });

  it('an accepted parent link (a cycle kept as "mine", C3) round-trips; a malformed one is reported', () => {
    const record = toRecord({ base, dirty: true, rev: 2, local: t('m', { parentUid: 'b' }), acceptedParent: 'b' })!;
    expect(record.acceptedParent).toBe('b');
    const { tasks } = fromRecords(LIST_URL, [{ key: taskKey(LIST_URL, 'm'), value: record }]);
    expect(tasks[0].acceptedParent).toBe('b');
    const bad = fromRecords(LIST_URL, [{ key: taskKey(LIST_URL, 'm'), value: { ...record, acceptedParent: 1 } }]);
    expect(bad.corrupt).toEqual(['m']);
  });

  it('a seed (the text a deleted parent is restored from, C3) is kept alone and round-trips', () => {
    const seed = createTodoIcs(t('p'), SEEDED);
    const record = toRecord({ dirty: false, rev: 0, seed });
    expect(record).toEqual({ dirty: false, rev: 0, seed });
    const { tasks, corrupt } = fromRecords(LIST_URL, [{ key: taskKey(LIST_URL, 'p'), value: record }]);
    expect(corrupt).toEqual([]);
    expect(tasks).toEqual([{ uid: 'p', dirty: false, rev: 0, seed }]);

    const bad = fromRecords(LIST_URL, [
      { key: taskKey(LIST_URL, 'a'), value: { dirty: false, rev: 0, seed: 'junk' } },
      { key: taskKey(LIST_URL, 'b'), value: { dirty: false, rev: 0, seed } }, // the seed of another uid
    ]);
    expect(bad.corrupt).toEqual(['a', 'b']);
  });
});

describe('AccountStore with a SyncStore', () => {
  it('hydrates each list before its first refresh and sends restored edits after it', async () => {
    const todos = instrument(new MemoryTodoStore(LIST_URL));
    todos.seed('m', createTodoIcs(t('m'), SEEDED));
    const records = new MemorySyncStore();
    const lists = { listTaskLists: async () => [listEntry(LIST_URL, 'Tasks')] };
    const make = () => new AccountStore({ todos, lists, local: new MemoryKeyValueStore(), records, now: () => NOW });

    const first = make();
    await first.refresh();
    todos.failWhen = (call) => call.startsWith('PUT') && offline();
    first.dispatch(LIST_URL, { type: 'rename', uid: 'm', title: 'Milk' });
    await first.flush();
    await first.controllerFor(LIST_URL).persisted();
    first.dispose();

    todos.failWhen = undefined;
    const second = make();
    await second.refresh();
    await second.flush();
    expect(serverTitle(todos, 'm')).toBe('Milk');
    expect(second.getSnapshot().pending).toBe(0);
  });
});

describe('TaskListController: device storage state and dispose (C7)', () => {
  const PERSIST = "Changes couldn't be saved on this device.";

  it('a dismissed storage error stays in `storage` while sending waits: unreadable records', async () => {
    const { todos, records } = stores(t('m'), t('n'));
    const first = controller(todos, records);
    await first.refresh();
    await first.persisted();
    rows(records).set(taskKey(LIST_URL, 'n'), '{nope');
    const c = controller(todos, records);
    await c.hydrate();
    expect(c.getSnapshot()).toMatchObject({ error: UNREADABLE, storage: UNREADABLE });
    c.dismissError();
    expect(c.getSnapshot().error).toBeUndefined();
    expect(c.getSnapshot().storage).toBe(UNREADABLE); // sending stays blocked: the status line says why
    await c.discardUnreadable();
    expect(c.getSnapshot().storage).toBeUndefined();
  });

  it('a failing device store is dismissed like the other storage error and shows again after recovery', async () => {
    const { todos, records } = stores(t('m'));
    const clock = manualTimers();
    const c = controller(todos, records, false, clock.timers);
    await c.refresh();
    await c.persisted();
    const batch = jest.spyOn(records, 'batch').mockRejectedValue(new Error('disk'));
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    expect(c.getSnapshot()).toMatchObject({ error: PERSIST, storage: PERSIST });
    c.dismissError();
    expect(c.getSnapshot().error).toBeUndefined();
    expect(c.getSnapshot().storage).toBe(PERSIST);
    clock.fire(); // still failing: stays dismissed
    await settle(50);
    expect(c.getSnapshot().error).toBeUndefined();
    batch.mockRestore();
    clock.fire();
    await settle(200);
    expect(c.getSnapshot().storage).toBeUndefined();
    jest.spyOn(records, 'batch').mockRejectedValue(new Error('disk'));
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat milk' });
    await c.flush();
    expect(c.getSnapshot()).toMatchObject({ error: PERSIST, storage: PERSIST }); // a new failure shows
  });

  it('after dispose nothing is stored: the waiting retry stops and later changes are not written', async () => {
    const { todos, records } = stores(t('m'));
    const clock = manualTimers();
    const c = controller(todos, records, false, clock.timers);
    await c.refresh();
    await c.persisted();
    const batch = jest.spyOn(records, 'batch').mockRejectedValue(new Error('disk'));
    c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
    await c.flush();
    expect(clock.due()).toEqual([1000]);
    const attempts = batch.mock.calls.length;
    c.dispose();
    expect(clock.due()).toEqual([]);
    batch.mockRestore(); // the store works again: still nothing is written, nor sent
    const write = jest.spyOn(records, 'batch');
    todos.calls.length = 0;
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat milk' });
    await c.flush();
    await settle(50);
    expect(attempts).toBeGreaterThan(0);
    expect(write).not.toHaveBeenCalled();
    expect(todos.calls).toEqual([]);
    expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'm')))?.dirty).toBe(false);
  });

  it('markLoaded: a list read before shows as loaded (empty) after a restart', async () => {
    const { todos, records } = stores();
    const c = controller(todos, records);
    await c.hydrate();
    expect(c.getSnapshot().loadedOnce).toBe(false);
    c.markLoaded();
    expect(c.getSnapshot()).toMatchObject({ loadedOnce: true, ui: { tasks: {} } });
  });
});
