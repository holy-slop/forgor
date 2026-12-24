import { createTodoIcs, parseTodo, type Task } from '../../model';
import { AccountStore } from '../accountStore';
import { OfflineError } from '../errors';
import { MemoryKeyValueStore } from '../local';
import { MemoryTodoStore } from '../memoryStore';
import { ConflictCenter, conflictId, type Conflict } from '../sync/conflicts';
import { MemorySyncStore } from '../sync/store';
import { TaskListController } from '../taskListController';
import { taskKey, type TaskRecord } from '../taskRecords';
import { instrument, listEntry } from './helpers/caldav';

/**
 * C2: a 412 (or a vanished object) runs a three-way merge instead of taking the server version.
 * Overlaps are recorded in the ConflictCenter and hold the task until they are resolved
 * (spec "Tasks: state-based merge", catalogue #3, #14, #15, #24; Review Focus 1–3).
 */

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');
const LIST_URL = 'https://cloud.test/remote.php/dav/calendars/u/groceries/';
const OWNER = { kind: 'list', url: LIST_URL } as const;
const offline = () => new OfflineError();

function t(uid: string, extra: Partial<Task> = {}): Task {
  return { uid, title: uid, tags: [], completed: false, sortOrder: 1, ...extra };
}

function setup(...tasks: Task[]) {
  const todos = instrument(new MemoryTodoStore(LIST_URL));
  for (const task of tasks) todos.seed(task.uid, createTodoIcs(task, SEEDED));
  const records = new MemorySyncStore();
  const center = new ConflictCenter(records, () => NOW);
  const etags: string[] = [];
  const update = todos.updateTodo.bind(todos);
  todos.updateTodo = (obj, ics) => {
    etags.push(obj.etag);
    return update(obj, ics);
  };
  const make = (conflicts: ConflictCenter | null = center) =>
    new TaskListController(todos, LIST_URL, {
      records, conflicts: conflicts ?? undefined, now: () => NOW, listName: () => 'Groceries',
    });
  return { todos, records, center, etags, make, c: make() };
}

const url = (uid: string) => `${LIST_URL}${uid}.ics`;
const serverTask = (todos: MemoryTodoStore, uid: string) => parseTodo(todos.objects.get(url(uid))!.ics)!.task;
const etagOf = (todos: MemoryTodoStore, uid: string) => todos.objects.get(url(uid))!.etag;
const retitle = (todos: MemoryTodoStore, uid: string, title: string) =>
  todos.tamper(url(uid), (ics) => ics.replace(/^SUMMARY:.*$/m, `SUMMARY:${title}`));
const conflictOf = (center: ConflictCenter, uid: string, kind: Conflict['kind']) =>
  center.getSnapshot().conflicts.find((c) => c.id === conflictId(OWNER, uid, kind));

describe('TaskListController: three-way merge on a 412', () => {
  it('#3: non-overlapping title edits merge and are written with the cloud ETag, without a conflict or notice', async () => {
    const { todos, center, etags, c } = setup(t('m', { title: 'buy milk' }));
    await c.refresh();
    retitle(todos, 'm', 'buy milk today');
    const cloudEtag = etagOf(todos, 'm');
    todos.calls.length = 0;

    c.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
    await c.flush();
    await c.persisted();

    expect(todos.calls).toEqual(['PUT m.ics', 'GET', 'PUT m.ics']);
    expect(etags.at(-1)).toBe(cloudEtag);
    expect(serverTask(todos, 'm').title).toBe('buy oat milk today');
    expect(c.getSnapshot().ui.tasks.m.title).toBe('buy oat milk today');
    expect(c.getSnapshot().notice).toBeUndefined();
    expect(c.getSnapshot().pending).toBe(0);
    expect(center.getSnapshot().conflicts).toEqual([]);
    expect(c.isHeld('m')).toBe(false);
  });

  it('unknown properties the cloud added survive an auto-merged write (Review Focus 3)', async () => {
    const { todos, c } = setup(t('m', { title: 'buy milk' }));
    await c.refresh();
    todos.tamper(url('m'), (ics) =>
      ics.replace(/^SUMMARY:.*$/m, 'SUMMARY:buy milk today\r\nPRIORITY:3\r\nX-FOO:1'));

    c.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
    await c.flush();

    const ics = todos.objects.get(url('m'))!.ics;
    expect(parseTodo(ics)!.task.title).toBe('buy oat milk today');
    expect(ics).toMatch(/^PRIORITY:3\r?$/m);
    expect(ics).toMatch(/^X-FOO:1\r?$/m);
  });

  it('a field changed on one side only is taken from that side', async () => {
    const { todos, c } = setup(t('m', { title: 'buy milk' }));
    await c.refresh();
    todos.tamper(url('m'), (ics) => ics.replace(/^SUMMARY:.*$/m, 'SUMMARY:buy milk\r\nDESCRIPTION:2 litres'));

    c.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
    await c.flush();

    expect(serverTask(todos, 'm')).toMatchObject({ title: 'buy oat milk', notes: '2 litres' });
    expect(c.getSnapshot().ui.tasks.m).toMatchObject({ title: 'buy oat milk', notes: '2 litres' });
    expect(c.getSnapshot().notice).toBeUndefined();
  });

  describe('an overlap is a held conflict (Review Focus 2)', () => {
    async function overlap() {
      const s = setup(t('m', { title: 'buy milk' }));
      await s.c.refresh();
      retitle(s.todos, 'm', 'buy soy milk');
      s.c.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
      await s.c.flush();
      await s.c.persisted();
      return s;
    }

    it('records a fields conflict, holds the task and shows the local title', async () => {
      const { todos, center, c } = await overlap();
      const conflict = conflictOf(center, 'm', 'fields');
      expect(conflict).toMatchObject({
        owner: OWNER,
        kind: 'fields',
        object: { type: 'task', key: 'm', title: 'buy oat milk', where: 'Groceries' },
      });
      expect(conflict!.fields).toEqual([
        expect.objectContaining({ field: 'title', type: 'text', base: 'buy milk', mine: 'buy oat milk', cloud: 'buy soy milk' }),
      ]);
      expect(c.isHeld('m')).toBe(true);
      expect(c.getSnapshot().ui.tasks.m.title).toBe('buy oat milk');
      expect(c.getSnapshot().pending).toBe(1);
      expect(c.getSnapshot().waiting).toBe(1);
      expect(c.getSnapshot().notice).toBeUndefined();
      expect(serverTask(todos, 'm').title).toBe('buy soy milk');

      todos.calls.length = 0;
      await c.flush();
      await c.sync();
      expect(todos.calls).toEqual(['REPORT']); // held: never sent
      expect(c.getSnapshot().ui.tasks.m.title).toBe('buy oat milk');
    });

    it('a later local edit is the mine side, read live; the conflict stays', async () => {
      const { todos, center, c } = await overlap();
      todos.calls.length = 0;
      c.dispatch({ type: 'rename', uid: 'm', title: 'buy almond milk' });
      await c.flush();
      await c.persisted();
      expect(todos.calls).toEqual([]);
      expect(c.isHeld('m')).toBe(true);
      const conflict = conflictOf(center, 'm', 'fields')!;
      expect(conflict.fields![0]).toMatchObject({ mine: 'buy almond milk', cloud: 'buy soy milk', base: 'buy milk' });
      expect(conflict.detectedAt).toBe(NOW.toISOString());

      // Keep Mine sends the newest local value.
      await center.resolve(conflict.id, { kind: 'fields', choices: { title: 'mine' } });
      await c.flush();
      expect(serverTask(todos, 'm').title).toBe('buy almond milk');
    });

    it("resolving with the cloud's title writes it and ends the hold", async () => {
      const { todos, center, c } = await overlap();
      const id = conflictId(OWNER, 'm', 'fields');
      todos.calls.length = 0;
      await center.resolve(id, { kind: 'fields', choices: { title: 'cloud' } });
      await c.flush();
      await c.persisted();
      expect(c.isHeld('m')).toBe(false);
      expect(center.has(id)).toBe(false);
      expect(serverTask(todos, 'm').title).toBe('buy soy milk');
      expect(c.getSnapshot().ui.tasks.m.title).toBe('buy soy milk');
      expect(c.getSnapshot().pending).toBe(0);
      expect(todos.calls).toEqual([]); // the local copy now equals the cloud copy (the base): nothing to send
    });

    it('resolving with a text writes that text', async () => {
      const { todos, center, etags, c } = await overlap();
      const cloudEtag = etagOf(todos, 'm');
      await center.resolve(conflictId(OWNER, 'm', 'fields'), {
        kind: 'fields',
        choices: { title: { text: 'buy soy and oat milk' } },
      });
      await c.flush();
      expect(serverTask(todos, 'm').title).toBe('buy soy and oat milk');
      expect(etags.at(-1)).toBe(cloudEtag);
      expect(c.isHeld('m')).toBe(false);
      expect(c.getSnapshot().pending).toBe(0);
    });

    it('a restart keeps the task held; the new controller resolves it', async () => {
      const { todos, records, c } = await overlap();
      await c.persisted();
      const stored = await records.get<TaskRecord>(taskKey(LIST_URL, 'm'));
      expect(stored?.held).toBe('conflict');

      const center = new ConflictCenter(records, () => NOW);
      await center.hydrate();
      const second = new TaskListController(todos, LIST_URL, { records, conflicts: center, now: () => NOW });
      await second.hydrate();
      expect(second.isHeld('m')).toBe(true);
      expect(second.getSnapshot().ui.tasks.m.title).toBe('buy oat milk');
      todos.calls.length = 0;
      await second.flush();
      expect(todos.calls).toEqual([]);

      await center.resolve(conflictId(OWNER, 'm', 'fields'), { kind: 'fields', choices: { title: 'mine' } });
      await second.flush();
      expect(serverTask(todos, 'm').title).toBe('buy oat milk');
      expect(second.isHeld('m')).toBe(false);
    });
  });

  describe('#14: edited here, deleted in the cloud', () => {
    async function editedDeleted() {
      const s = setup(t('m', { title: 'Milk' }));
      await s.c.refresh();
      s.todos.objects.delete(url('m'));
      s.c.dispatch({ type: 'rename', uid: 'm', title: 'Oat milk' });
      await s.c.flush();
      await s.c.persisted();
      return s;
    }

    it('records editedDeleted (restore / accept) and holds the edit', async () => {
      const { center, c } = await editedDeleted();
      const conflict = conflictOf(center, 'm', 'editedDeleted');
      expect(conflict?.options?.map((o) => o.id)).toEqual(['restore', 'accept']);
      expect(c.isHeld('m')).toBe(true);
      expect(c.getSnapshot().ui.tasks.m.title).toBe('Oat milk');
      expect(c.getSnapshot().waiting).toBe(1);
    });

    it('restore re-creates the task with the local fields (If-None-Match)', async () => {
      const { todos, center, c } = await editedDeleted();
      todos.calls.length = 0;
      await center.resolve(conflictId(OWNER, 'm', 'editedDeleted'), { kind: 'option', option: 'restore' });
      await c.flush();
      expect(todos.calls).toEqual(['PUT-new m']);
      expect(serverTask(todos, 'm').title).toBe('Oat milk');
      expect(c.isHeld('m')).toBe(false);
      expect(c.getSnapshot().pending).toBe(0);
    });

    it('accept removes it locally', async () => {
      const { todos, center, c } = await editedDeleted();
      todos.calls.length = 0;
      await center.resolve(conflictId(OWNER, 'm', 'editedDeleted'), { kind: 'option', option: 'accept' });
      await c.flush();
      expect(todos.calls).toEqual([]);
      expect(c.getSnapshot().ui.tasks.m).toBeUndefined();
      expect(c.getSnapshot().pending).toBe(0);
      expect(c.isHeld('m')).toBe(false);
    });
  });

  describe('#15: deleted here, edited in the cloud', () => {
    async function deletedEdited() {
      const s = setup(t('m', { title: 'Milk' }));
      await s.c.refresh();
      retitle(s.todos, 'm', 'Milk (web)');
      s.c.dispatch({ type: 'delete', uid: 'm' });
      await s.c.flush();
      await s.c.persisted();
      return s;
    }

    it('records deletedEdited (delete / keep) and holds the delete', async () => {
      const { todos, center, c } = await deletedEdited();
      const conflict = conflictOf(center, 'm', 'deletedEdited');
      expect(conflict?.options?.map((o) => o.id)).toEqual(['delete', 'keep']);
      expect(c.isHeld('m')).toBe(true);
      expect(todos.objects.has(url('m'))).toBe(true);
      expect(c.getSnapshot().pending).toBe(1);
      expect(c.getSnapshot().waiting).toBe(1);
    });

    it('delete anyway deletes the cloud version', async () => {
      const { todos, center, c } = await deletedEdited();
      await center.resolve(conflictId(OWNER, 'm', 'deletedEdited'), { kind: 'option', option: 'delete' });
      await c.flush();
      expect(todos.objects.has(url('m'))).toBe(false);
      expect(c.getSnapshot().pending).toBe(0);
    });

    it('keep shows the cloud version again', async () => {
      const { todos, center, c } = await deletedEdited();
      todos.calls.length = 0;
      await center.resolve(conflictId(OWNER, 'm', 'deletedEdited'), { kind: 'option', option: 'keep' });
      await c.flush();
      expect(todos.calls).toEqual([]);
      expect(c.getSnapshot().ui.tasks.m.title).toBe('Milk (web)');
      expect(c.getSnapshot().pending).toBe(0);
      expect(c.isHeld('m')).toBe(false);
    });

    it('a cloud change of the sort order only lets the delete go through', async () => {
      const { todos, center, c } = setup(t('m', { title: 'Milk' }));
      await c.refresh();
      todos.tamper(url('m'), (ics) => ics.replace(/^X-APPLE-SORT-ORDER:.*$/m, 'X-APPLE-SORT-ORDER:99'));
      c.dispatch({ type: 'delete', uid: 'm' });
      await c.flush();
      await c.persisted();
      expect(todos.objects.has(url('m'))).toBe(false);
      expect(center.getSnapshot().conflicts).toEqual([]);
      expect(c.getSnapshot().notice).toBeUndefined();
      expect(c.getSnapshot().pending).toBe(0);
    });

    it('#16: deleted on both sides is done', async () => {
      const { todos, center, c } = setup(t('m', { title: 'Milk' }));
      await c.refresh();
      todos.objects.delete(url('m'));
      c.dispatch({ type: 'delete', uid: 'm' });
      await c.flush();
      await c.persisted();
      expect(center.getSnapshot().conflicts).toEqual([]);
      expect(c.getSnapshot().pending).toBe(0);
      expect(c.getSnapshot().notice).toBeUndefined();
    });
  });

  describe('#24: Clear skips a task the cloud reopened', () => {
    it('deleteTasks(..., "clear") does not delete a reopened task: a notice, the task shown open', async () => {
      const { todos, center, records, c } = setup(t('m', { title: 'Milk', completed: true, completedAt: '2026-12-14T10:00:00Z' }));
      await c.refresh();
      todos.tamper(url('m'), (ics) =>
        ics.replace(/^COMPLETED:.*\r\n/m, '').replace(/^PERCENT-COMPLETE:.*\r\n/m, '').replace(/^STATUS:.*$/m, 'STATUS:NEEDS-ACTION'));
      expect(serverTask(todos, 'm').completed).toBe(false);

      todos.failWhen = (call) => call.startsWith('DELETE') && offline();
      expect(c.deleteTasks(['m'], 'clear')).toBe(true);
      await c.flush();
      await c.persisted();
      expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'm')))?.deleted).toEqual({ reason: 'clear' });
      todos.failWhen = undefined;
      await c.flush();
      await c.persisted();

      expect(todos.objects.has(url('m'))).toBe(true);
      expect(c.getSnapshot().ui.tasks.m).toMatchObject({ title: 'Milk', completed: false });
      expect(c.getSnapshot().notice).toBe(`"Milk" was reopened on the server, so it wasn't deleted.`);
      expect(c.getSnapshot().pending).toBe(0);
      expect(center.getSnapshot().conflicts).toEqual([]);
    });

    it('a user delete of a task the cloud reopened is a deletedEdited conflict instead', async () => {
      const { todos, center, c } = setup(t('m', { title: 'Milk', completed: true, completedAt: '2026-12-14T10:00:00Z' }));
      await c.refresh();
      todos.tamper(url('m'), (ics) =>
        ics.replace(/^COMPLETED:.*\r\n/m, '').replace(/^PERCENT-COMPLETE:.*\r\n/m, '').replace(/^STATUS:.*$/m, 'STATUS:NEEDS-ACTION'));
      c.deleteTasks(['m'], 'user');
      await c.flush();
      await c.persisted();
      expect(conflictOf(center, 'm', 'deletedEdited')).toBeDefined();
    });

    it('a cleared task that got a new open subtask in the cloud is not deleted', async () => {
      const { todos, center, c } = setup(t('p', { title: 'Parent', completed: true, completedAt: '2026-12-14T10:00:00Z' }));
      await c.refresh();
      todos.failWhen = (call) => call.startsWith('DELETE') && offline();
      c.deleteTasks(['p'], 'clear');
      await c.flush();
      todos.seed('k', createTodoIcs(t('k', { title: 'Kid', parentUid: 'p' }), SEEDED));
      todos.failWhen = undefined;
      todos.calls.length = 0;
      await c.refresh();
      await c.flush();
      await c.persisted();
      expect(todos.calls).not.toContain('DELETE p.ics');
      expect(todos.objects.has(url('p'))).toBe(true);
      expect(c.getSnapshot().ui.tasks.p?.title).toBe('Parent');
      expect(c.getSnapshot().notice).toBe(`"Parent" has a new open subtask on the server, so it wasn't deleted.`);
      expect(c.getSnapshot().pending).toBe(0);
      expect(center.getSnapshot().conflicts).toEqual([]);
    });

    it('deleteTasks deletes exactly the given tasks, and is refused on a read-only list', async () => {
      const { todos, c } = setup(t('a'), t('b'), t('k', { parentUid: 'a' }));
      await c.refresh();
      expect(c.deleteTasks(['a', 'b'], 'user')).toBe(true);
      await c.flush();
      expect(todos.objects.has(url('a'))).toBe(false);
      expect(todos.objects.has(url('b'))).toBe(false);
      expect(todos.objects.has(url('k'))).toBe(true);

      c.setReadOnly(true);
      expect(c.deleteTasks(['k'], 'clear')).toBe(false);
      expect(c.getSnapshot().ui.tasks.k).toBeDefined();
    });
  });

  it('Review Focus 1: a PUT that landed before a crash matches its uncertain candidate on restart, no conflict', async () => {
    const { todos, records, center, c } = setup(t('m', { title: 'Milk' }));
    await c.refresh();
    // The PUT takes effect on the server, but the app dies before its answer arrives.
    todos.afterRequest = (call) => (call === 'PUT m.ics' ? new Promise<void>(() => {}) : undefined);
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat milk' });
    void c.flush();
    while (!todos.calls.includes('PUT m.ics')) await Promise.resolve();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(serverTask(todos, 'm').title).toBe('Oat milk');
    todos.afterRequest = undefined;

    const second = new TaskListController(todos, LIST_URL, { records, conflicts: center, now: () => NOW });
    await second.hydrate();
    expect(second.isDirty('m')).toBe(true);
    todos.calls.length = 0;
    await second.flush();
    await second.persisted();
    expect(todos.calls).toEqual(['PUT m.ics', 'GET']); // the 412 matched the candidate
    expect(center.getSnapshot().conflicts).toEqual([]);
    expect(second.getSnapshot().notice).toBeUndefined();
    expect(second.isHeld('m')).toBe(false);
    expect(second.getSnapshot().pending).toBe(0);
  });

  it('a refresh under a dirty task keeps the base; the write merges at its 412', async () => {
    const { todos, c } = setup(t('m', { title: 'buy milk' }));
    await c.refresh();
    const baseEtag = c.serverEntry('m')!.etag;
    todos.failWhen = (call) => call.startsWith('PUT') && offline();
    c.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
    await c.flush();
    retitle(todos, 'm', 'buy milk today');
    await c.refresh();
    expect(c.serverEntry('m')!.etag).toBe(baseEtag);
    expect(c.getSnapshot().ui.tasks.m.title).toBe('buy oat milk');

    todos.failWhen = undefined;
    todos.calls.length = 0;
    await c.flush();
    expect(todos.calls).toEqual(['PUT m.ics', 'GET', 'PUT m.ics']);
    expect(serverTask(todos, 'm').title).toBe('buy oat milk today');
  });

  it('a delete after a lost update answer matches the uncertain candidate and deletes, no conflict', async () => {
    const { todos, center, c } = setup(t('m', { title: 'Milk' }));
    await c.refresh();
    todos.failAfter = (call) => call === 'PUT m.ics'; // the rename lands, its answer is lost
    c.dispatch({ type: 'rename', uid: 'm', title: 'Oat milk' });
    await c.flush();
    expect(serverTask(todos, 'm').title).toBe('Oat milk');
    c.dismissError();

    todos.calls.length = 0;
    c.dispatch({ type: 'delete', uid: 'm' });
    await c.flush();
    await c.persisted();
    expect(todos.calls).toEqual(['DELETE m.ics', 'GET', 'DELETE m.ics']);
    expect(todos.objects.has(url('m'))).toBe(false);
    expect(center.getSnapshot().conflicts).toEqual([]);
    expect(c.isHeld('m')).toBe(false);
    expect(c.getSnapshot().pending).toBe(0);
  });

  it('a live "mine" update racing a resolution leaves no stale conflict', async () => {
    const s = setup(t('m', { title: 'buy milk' }));
    await s.c.refresh();
    retitle(s.todos, 'm', 'buy soy milk');
    s.c.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
    await s.c.flush();
    await s.c.persisted();
    const id = conflictId(OWNER, 'm', 'fields');

    s.c.dispatch({ type: 'rename', uid: 'm', title: 'buy almond milk' });
    await s.center.resolve(id, { kind: 'fields', choices: { title: 'mine' } });
    await s.c.flush();
    await s.c.persisted();
    expect(s.center.has(id)).toBe(false);
    expect(s.c.isHeld('m')).toBe(false);
    expect(serverTask(s.todos, 'm').title).toBe('buy almond milk');
  });

  it('a subtask created under a held task that is gone from the server waits for the resolution', async () => {
    const { todos, center, c } = setup(t('p', { title: 'Parent' }));
    await c.refresh();
    todos.objects.delete(url('p'));
    const { tasks } = c.getSnapshot().ui;
    c.dispatch({ type: 'setTasks', tasks: { ...tasks, p: { ...tasks.p, title: 'Parent!' }, k: t('k', { title: 'Kid', parentUid: 'p' }) } });
    await c.flush();
    await c.persisted();
    expect(c.isHeld('p')).toBe(true);
    expect(todos.calls).not.toContain('PUT-new k');
    expect(c.getSnapshot().waiting).toBe(2);

    todos.calls.length = 0;
    await center.resolve(conflictId(OWNER, 'p', 'editedDeleted'), { kind: 'option', option: 'restore' });
    await c.flush();
    expect(todos.calls).toEqual(['PUT-new p', 'PUT-new k']);
    expect(c.getSnapshot().pending).toBe(0);
  });

  it('a resolution on a read-only list is refused and the conflict stays', async () => {
    const s = setup(t('m', { title: 'buy milk' }));
    await s.c.refresh();
    retitle(s.todos, 'm', 'buy soy milk');
    s.c.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
    await s.c.flush();
    await s.c.persisted();
    s.c.setReadOnly(true, { preservePending: true });
    const id = conflictId(OWNER, 'm', 'fields');
    await expect(s.center.resolve(id, { kind: 'fields', choices: { title: 'cloud' } })).rejects.toThrow('This list is read-only.');
    expect(s.center.has(id)).toBe(true);
    expect(s.c.isHeld('m')).toBe(true);
    expect(s.c.getSnapshot().ui.tasks.m.title).toBe('buy oat milk');
  });

  describe('a conflict that cannot be stored', () => {
    function failingCenter() {
      const store = new MemorySyncStore();
      const batch = store.batch.bind(store);
      const control = { fail: true };
      store.batch = (puts, deletes) => (control.fail ? Promise.reject(new Error('disk full')) : batch(puts, deletes));
      return { center: new ConflictCenter(store, () => NOW), control };
    }

    it('does not hold the task: the edit stays pending with an error and is merged again on retry', async () => {
      const { todos, records } = setup(t('m', { title: 'buy milk' }));
      const { center, control } = failingCenter();
      const c = new TaskListController(todos, LIST_URL, { records, conflicts: center, now: () => NOW });
      await c.refresh();
      const baseEtag = c.serverEntry('m')!.etag;
      retitle(todos, 'm', 'buy soy milk');
      c.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
      await c.flush();
      await c.persisted();
      expect(c.isHeld('m')).toBe(false);
      expect(center.getSnapshot().conflicts).toEqual([]);
      expect(c.getSnapshot().pending).toBe(1);
      expect(c.getSnapshot().error).toBe("Changes couldn't be saved on this device.");
      expect(c.serverEntry('m')!.etag).toBe(baseEtag); // the next write meets the 412 again
      expect(serverTask(todos, 'm').title).toBe('buy soy milk');
      expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'm')))?.held).toBeUndefined();

      control.fail = false;
      await c.retry();
      await c.persisted();
      expect(c.isHeld('m')).toBe(true);
      expect(center.has(conflictId(OWNER, 'm', 'fields'))).toBe(true);
      expect(serverTask(todos, 'm').title).toBe('buy soy milk');
    });

    it('releaseOrphanHolds unholds a restored task whose conflict is missing, and keeps the others', async () => {
      const { todos, records } = setup(t('m', { title: 'buy milk' }), t('n', { title: 'buy bread' }));
      const first = new ConflictCenter(records, () => NOW);
      const c = new TaskListController(todos, LIST_URL, { records, conflicts: first, now: () => NOW });
      await c.refresh();
      retitle(todos, 'm', 'buy soy milk');
      retitle(todos, 'n', 'buy rye bread');
      c.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
      c.dispatch({ type: 'rename', uid: 'n', title: 'buy white bread' });
      await c.flush();
      await c.persisted();
      expect(c.isHeld('m') && c.isHeld('n')).toBe(true);
      // The conflict of m is lost (e.g. a crash before its record was stored).
      await records.batch([], [`conflict/${conflictId(OWNER, 'm', 'fields')}`]);

      const center = new ConflictCenter(records, () => NOW);
      await center.hydrate();
      const second = new TaskListController(todos, LIST_URL, { records, conflicts: center, now: () => NOW });
      await second.hydrate();
      expect(second.isHeld('m')).toBe(true);
      expect(second.releaseOrphanHolds()).toBe(1);
      expect(second.isHeld('m')).toBe(false);
      expect(second.isHeld('n')).toBe(true);
      await second.flush();
      await second.persisted();
      expect(serverTask(todos, 'm').title).toBe('buy oat milk');
      expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'm')))?.held).toBeUndefined();
    });
  });

  it('without a ConflictCenter an overlap still takes the server version with a notice', async () => {
    const { todos, make } = setup(t('m', { title: 'buy milk' }));
    const c = make(null);
    await c.refresh();
    retitle(todos, 'm', 'buy soy milk');
    c.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
    await c.flush();
    expect(c.getSnapshot().ui.tasks.m.title).toBe('buy soy milk');
    expect(c.getSnapshot().notice).toBe('"buy milk" was changed on the server. Showing the latest version.');
    expect(c.isHeld('m')).toBe(false);
    expect(c.getSnapshot().pending).toBe(0);
  });

  it('AccountStore passes its ConflictCenter and the list name to each controller', async () => {
    const todos = instrument(new MemoryTodoStore(LIST_URL));
    todos.seed('m', createTodoIcs(t('m', { title: 'buy milk' }), SEEDED));
    const records = new MemorySyncStore();
    const conflicts = new ConflictCenter(records, () => NOW);
    const lists = { listTaskLists: async () => [listEntry(LIST_URL, 'Groceries')] };
    const store = new AccountStore({ todos, lists, local: new MemoryKeyValueStore(), conflicts, now: () => NOW });
    await store.refresh();
    retitle(todos, 'm', 'buy soy milk');
    store.dispatch(LIST_URL, { type: 'rename', uid: 'm', title: 'buy oat milk' });
    await store.flush();
    await store.controllerFor(LIST_URL).persisted();
    expect(conflicts.getSnapshot().conflicts.map((c) => c.object.where)).toEqual(['Groceries']);
    store.dispose();
  });
});
