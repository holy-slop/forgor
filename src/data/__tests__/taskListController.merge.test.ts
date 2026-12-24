import { createTodoIcs, parseTodo, type Task } from '../../model';
import { AccountStore } from '../accountStore';
import { OfflineError } from '../errors';
import { MemoryKeyValueStore } from '../local';
import { MemoryTodoStore } from '../memoryStore';
import { ConflictCenter, conflictId, ResolutionRefused, type Conflict } from '../sync/conflicts';
import { MemorySyncStore } from '../sync/store';
import { TaskListController } from '../taskListController';
import { taskKey, type TaskRecord } from '../taskRecords';
import { instrument, listEntry } from './helpers/caldav';

/**
 * C2: a 412 (or a vanished object) runs a three-way merge instead of taking the server version.
 * Overlaps are recorded in the ConflictCenter and hold the task until they are resolved
 * (docs/behaviour-rules.md, "Sync and conflicts", docs/conflicts.md #3, #14, #15, #24;
 * Review Focus 1–3).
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
    expect(todos.calls).toEqual(['REPORT', 'PUT m.ics', 'GET']); // restored: read first; the 412 matched the candidate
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
    expect(todos.calls).toEqual(['REPORT', 'DELETE m.ics', 'GET', 'DELETE m.ics']); // a write failed in transit: the list is read first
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
    const refused = s.center.resolve(id, { kind: 'fields', choices: { title: 'cloud' } });
    await expect(refused).rejects.toThrow('This list is read-only.');
    // A reason the conflict editor shows as it is.
    await expect(refused).rejects.toBeInstanceOf(ResolutionRefused);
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

    it('a dismissed banner stays hidden while the same failure repeats (E1: the scheduler flushes it again)', async () => {
      const { todos, records } = setup(t('m', { title: 'buy milk' }));
      const { center } = failingCenter();
      const c = new TaskListController(todos, LIST_URL, { records, conflicts: center, now: () => NOW });
      await c.refresh();
      retitle(todos, 'm', 'buy soy milk');
      c.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' });
      await c.flush();
      expect(c.getSnapshot().error).toBe("Changes couldn't be saved on this device.");
      c.dismissError();
      expect(c.getSnapshot().error).toBeUndefined();
      expect(c.stalled()).toBe(true); // the scheduler's backoff tries it again
      await c.flush(); // a scheduler pass: the same failure again
      expect(c.getSnapshot().pending).toBe(1);
      expect(c.getSnapshot().error).toBeUndefined();
      await c.retry(); // asked for: the outcome shows
      expect(c.getSnapshot().error).toBe("Changes couldn't be saved on this device.");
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

describe('TaskListController: structural checks after a refresh (C3)', () => {
  /** Writes fail (not offline: no uncertain candidates), so local changes stay pending. */
  const stopWrites = (todos: ReturnType<typeof setup>['todos']) => {
    todos.failWhen = (call) => /^(PUT|DELETE)/.test(call);
  };

  /** Refreshes with writes working again; the structural check runs with this read. */
  async function reread(s: ReturnType<typeof setup>) {
    s.c.dismissError();
    s.todos.failWhen = undefined;
    await s.c.refresh();
    await s.c.persisted();
  }

  describe('#17: created here under a parent the cloud deleted', () => {
    async function orphan() {
      const s = setup(t('p', { title: 'Parent' }));
      s.todos.tamper(url('p'), (ics) => ics.replace(/^SUMMARY:.*$/m, 'SUMMARY:Parent\r\nX-FOO:1'));
      await s.c.refresh();
      stopWrites(s.todos);
      const { tasks } = s.c.getSnapshot().ui;
      s.c.dispatch({
        type: 'setTasks',
        tasks: { ...tasks, c: t('c', { title: 'Child', parentUid: 'p' }), k: t('k', { title: 'Grandchild', parentUid: 'c' }) },
      });
      await s.c.flush();
      s.todos.objects.delete(url('p'));
      await reread(s);
      s.todos.calls.length = 0;
      return s;
    }
    const resolve = (center: ConflictCenter, option: string) =>
      center.resolve(conflictId(OWNER, 'c', 'orphan'), { kind: 'option', option });

    it('records an orphan conflict and holds the create; its subtask waits', async () => {
      const { todos, records, center, c } = await orphan();
      expect(conflictOf(center, 'c', 'orphan')).toMatchObject({
        owner: OWNER,
        kind: 'orphan',
        object: { type: 'task', key: 'c', title: 'Child', where: 'Groceries' },
        options: [
          { id: 'restoreParent', label: 'Restore Parent' },
          { id: 'topLevel', label: 'Make Top-Level' },
          { id: 'discard', label: 'Discard' },
        ],
      });
      expect(c.isHeld('c')).toBe(true);
      expect(c.getSnapshot().ui.tasks.p).toBeUndefined();
      expect(c.getSnapshot().waiting).toBe(2);
      expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'c')))?.held).toBe('conflict');

      await c.flush();
      expect(todos.calls).toEqual([]);
    });

    it('a later refresh does not record it again', async () => {
      const { center, c } = await orphan();
      const record = jest.spyOn(center, 'record');
      const update = jest.spyOn(center, 'update');
      await c.refresh();
      await c.persisted();
      expect(record).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(c.isHeld('c')).toBe(true);
    });

    it('Make Top-Level clears the parent and sends the create, then its subtask', async () => {
      const { todos, center, c } = await orphan();
      await resolve(center, 'topLevel');
      await c.flush();
      expect(todos.calls).toEqual(['PUT-new c', 'PUT-new k']);
      expect(serverTask(todos, 'c').parentUid).toBeUndefined();
      expect(serverTask(todos, 'k').parentUid).toBe('c');
      expect(c.isHeld('c')).toBe(false);
      expect(c.getSnapshot().pending).toBe(0);
    });

    it('Restore Parent re-creates the parent from its base text, then the tasks under it', async () => {
      const { todos, center, records, c } = await orphan();
      await resolve(center, 'restoreParent');
      await c.flush();
      await c.persisted();
      expect(todos.calls).toEqual(['PUT-new p', 'PUT-new c', 'PUT-new k']);
      expect(todos.objects.get(url('p'))!.ics).toMatch(/^X-FOO:1\r?$/m);
      expect(serverTask(todos, 'p').title).toBe('Parent');
      expect(serverTask(todos, 'c').parentUid).toBe('p');
      expect(c.getSnapshot().ui.tasks.p.title).toBe('Parent');
      expect(c.getSnapshot().pending).toBe(0);
      expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'p')))?.seed).toBeUndefined();
    });

    it('Discard drops the create; its subtask moves to the top level', async () => {
      const { todos, center, records, c } = await orphan();
      await resolve(center, 'discard');
      await c.flush();
      await c.persisted();
      expect(todos.calls).toEqual(['PUT-new k']);
      expect(c.getSnapshot().ui.tasks.c).toBeUndefined();
      expect(serverTask(todos, 'k').parentUid).toBeUndefined();
      expect(c.getSnapshot().pending).toBe(0);
      // The parent's text is no longer needed.
      expect(await records.get(taskKey(LIST_URL, 'p'))).toBeUndefined();
    });

    it('a restart keeps the parent restorable', async () => {
      const { todos, records } = await orphan();
      const center = new ConflictCenter(records, () => NOW);
      await center.hydrate();
      const second = new TaskListController(todos, LIST_URL, { records, conflicts: center, now: () => NOW });
      await second.hydrate();
      expect(second.releaseOrphanHolds()).toBe(0);
      expect(second.isHeld('c')).toBe(true);
      await resolve(center, 'restoreParent');
      await second.flush();
      // Restored from the device: the list is read (and checked) before anything is sent.
      expect(todos.calls).toEqual(['REPORT', 'PUT-new p', 'PUT-new c', 'PUT-new k']);
      expect(todos.objects.get(url('p'))!.ics).toMatch(/^X-FOO:1\r?$/m);
    });

    it('a parent back in the cloud drops its kept text; Restore Parent then only ends the hold', async () => {
      const { todos, center, records, c } = await orphan();
      todos.seed('p', createTodoIcs(t('p', { title: 'Parent' }), SEEDED));
      await c.refresh();
      await c.persisted();
      expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'p')))?.seed).toBeUndefined();
      todos.calls.length = 0;
      await resolve(center, 'restoreParent');
      await c.flush();
      expect(todos.calls).toEqual(['PUT-new c', 'PUT-new k']);
      expect(serverTask(todos, 'c').parentUid).toBe('p');
    });

    it('a task moved here under a deleted parent is an orphan too; Discard keeps the cloud version', async () => {
      const s = setup(t('p', { title: 'Parent' }), t('m', { title: 'Milk' }));
      await s.c.refresh();
      stopWrites(s.todos);
      const { tasks } = s.c.getSnapshot().ui;
      s.c.dispatch({ type: 'setTasks', tasks: { ...tasks, m: { ...tasks.m, parentUid: 'p' } } });
      await s.c.flush();
      s.todos.objects.delete(url('p'));
      await reread(s);
      expect(conflictOf(s.center, 'm', 'orphan')).toBeDefined();
      expect(s.c.isHeld('m')).toBe(true);

      s.todos.calls.length = 0;
      await s.center.resolve(conflictId(OWNER, 'm', 'orphan'), { kind: 'option', option: 'discard' });
      await s.c.flush();
      expect(s.todos.calls).toEqual([]);
      expect(s.c.getSnapshot().ui.tasks.m.parentUid).toBeUndefined();
      expect(s.c.getSnapshot().pending).toBe(0);
    });

    it('an orphan conflict that cannot be stored holds nothing; the parent text stays while the create is pending', async () => {
      const { todos, records } = setup(t('p', { title: 'Parent' }));
      const store = new MemorySyncStore();
      store.batch = () => Promise.reject(new Error('disk full'));
      const c = new TaskListController(todos, LIST_URL, { records, conflicts: new ConflictCenter(store, () => NOW), now: () => NOW });
      await c.refresh();
      stopWrites(todos);
      c.dispatch({ type: 'setTasks', tasks: { ...c.getSnapshot().ui.tasks, c: t('c', { title: 'Child', parentUid: 'p' }) } });
      await c.flush();
      todos.objects.delete(url('p'));
      c.dismissError();
      todos.failWhen = undefined;
      await c.refresh();
      await c.persisted();
      expect(c.isHeld('c')).toBe(false);
      expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'p')))?.base).toBeUndefined();
      expect((await records.get<TaskRecord>(taskKey(LIST_URL, 'c')))?.held).toBeUndefined();
    });
  });

  describe('#18: deleted here, the cloud added children', () => {
    async function deletedWithChild() {
      const s = setup(t('d', { title: 'Trip' }));
      await s.c.refresh();
      stopWrites(s.todos);
      s.c.dispatch({ type: 'delete', uid: 'd' });
      await s.c.flush();
      s.todos.seed('x', createTodoIcs(t('x', { title: 'Book hotel', parentUid: 'd' }), SEEDED));
      await reread(s);
      s.todos.calls.length = 0;
      return s;
    }
    const resolve = (center: ConflictCenter, option: string) =>
      center.resolve(conflictId(OWNER, 'd', 'deletedEdited'), { kind: 'option', option });

    it('records deletedEdited listing the new children and holds the delete', async () => {
      const { todos, center, c } = await deletedWithChild();
      expect(conflictOf(center, 'd', 'deletedEdited')).toMatchObject({
        object: { type: 'task', key: 'd', title: 'Trip', where: 'Groceries' },
        options: [
          { id: 'delete', label: 'Delete Anyway' },
          { id: 'keep', label: 'Keep Cloud Version' },
        ],
        detail: { affected: ['Book hotel'], keys: ['x'] },
      });
      expect(c.isHeld('d')).toBe(true);
      await c.flush();
      expect(todos.calls).toEqual([]);
      expect(todos.objects.has(url('d'))).toBe(true);
    });

    it('Delete Anyway deletes the task and its new children', async () => {
      const { todos, center, c } = await deletedWithChild();
      await resolve(center, 'delete');
      await c.flush();
      expect(todos.objects.has(url('d'))).toBe(false);
      expect(todos.objects.has(url('x'))).toBe(false);
      expect(c.getSnapshot().ui.tasks.x).toBeUndefined();
      expect(c.getSnapshot().pending).toBe(0);
    });

    it('Keep Cloud Version shows the task again with its new child', async () => {
      const { todos, center, c } = await deletedWithChild();
      await resolve(center, 'keep');
      await c.flush();
      expect(todos.calls).toEqual([]);
      expect(c.getSnapshot().ui.tasks.d.title).toBe('Trip');
      expect(c.getSnapshot().ui.tasks.x.parentUid).toBe('d');
      expect(c.getSnapshot().pending).toBe(0);
    });

    it('another new child later updates the listed children; an unchanged refresh writes nothing', async () => {
      const { todos, center, c } = await deletedWithChild();
      const record = jest.spyOn(center, 'record');
      const update = jest.spyOn(center, 'update');
      await c.refresh();
      await c.persisted();
      expect(record).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();

      todos.seed('y', createTodoIcs(t('y', { title: 'Pack', parentUid: 'd', sortOrder: 2 }), SEEDED));
      await c.refresh();
      await c.persisted();
      expect(record).not.toHaveBeenCalled();
      expect(conflictOf(center, 'd', 'deletedEdited')?.detail).toEqual({ affected: ['Book hotel', 'Pack'], keys: ['x', 'y'] });
    });
  });

  it('#19: a parent completed here and an open child added in the cloud need nothing', async () => {
    const s = setup(t('p', { title: 'Parent' }));
    await s.c.refresh();
    stopWrites(s.todos);
    s.c.dispatch({ type: 'setCompleted', uid: 'p', completed: true, nowIso: NOW.toISOString() });
    await s.c.flush();
    s.todos.seed('x', createTodoIcs(t('x', { title: 'Kid', parentUid: 'p' }), SEEDED));
    await reread(s);
    await s.c.flush();
    await s.c.persisted();
    expect(s.center.getSnapshot().conflicts).toEqual([]);
    expect(serverTask(s.todos, 'p').completed).toBe(true);
    expect(serverTask(s.todos, 'x').completed).toBe(false);
    expect(s.c.getSnapshot().ui.tasks.x).toMatchObject({ completed: false, parentUid: 'p' });
    expect(s.c.getSnapshot().pending).toBe(0);
  });

  describe('#20: each side made one of A and B the child of the other', () => {
    async function cycle() {
      const s = setup(t('a', { title: 'A' }), t('b', { title: 'B', sortOrder: 2 }));
      await s.c.refresh();
      stopWrites(s.todos);
      const { tasks } = s.c.getSnapshot().ui;
      s.c.dispatch({ type: 'setTasks', tasks: { ...tasks, a: { ...tasks.a, parentUid: 'b' } } });
      await s.c.flush();
      s.todos.seed('b', createTodoIcs(t('b', { title: 'B', sortOrder: 2, parentUid: 'a' }), SEEDED));
      await reread(s);
      s.todos.calls.length = 0;
      return s;
    }

    it("records a fields conflict on the local task's parent and holds it", async () => {
      const { todos, center, c } = await cycle();
      const conflict = conflictOf(center, 'a', 'fields');
      expect(conflict).toMatchObject({ object: { type: 'task', key: 'a', title: 'A', where: 'Groceries' } });
      expect(conflict!.fields).toEqual([
        expect.objectContaining({ field: 'parentUid', label: 'Parent', type: 'scalar', mine: 'b' }),
      ]);
      expect(conflict!.fields![0].cloud ?? '').toBe('');
      expect(conflictOf(center, 'b', 'fields')).toBeUndefined();
      expect(c.isHeld('a')).toBe(true);
      await c.flush();
      expect(todos.calls).toEqual([]);
    });

    it("choosing the cloud's parent ends the cycle", async () => {
      const { todos, center, c } = await cycle();
      await center.resolve(conflictId(OWNER, 'a', 'fields'), { kind: 'fields', choices: { parentUid: 'cloud' } });
      await c.flush();
      expect(todos.calls).toEqual([]); // a is as the server has it again
      expect(c.getSnapshot().ui.tasks.a.parentUid).toBeUndefined();
      expect(c.getSnapshot().ui.tasks.b.parentUid).toBe('a');
      expect(c.isHeld('a')).toBe(false);
      expect(c.getSnapshot().pending).toBe(0);
    });

    it("choosing the cloud's parent on a parent conflict keeps no parent link against cycles", async () => {
      const s = setup(t('a', { title: 'A' }), t('b', { title: 'B', sortOrder: 2 }), t('c', { title: 'C', sortOrder: 3 }));
      await s.c.refresh();
      stopWrites(s.todos);
      const { tasks } = s.c.getSnapshot().ui;
      s.c.dispatch({ type: 'setTasks', tasks: { ...tasks, a: { ...tasks.a, title: 'A mine', parentUid: 'b' } } });
      await s.c.flush();
      s.todos.tamper(url('a'), (ics) => ics.replace(/^SUMMARY:A$/m, 'SUMMARY:A cloud\r\nRELATED-TO;RELTYPE=PARENT:c'));
      await reread(s);
      await s.c.flush();
      await s.c.persisted();
      const conflict = conflictOf(s.center, 'a', 'fields');
      expect(conflict!.fields!.map((f) => f.field)).toEqual(['title', 'parentUid']);
      stopWrites(s.todos); // the resolved task waits to be sent: what it keeps shows in its record
      await s.center.resolve(conflict!.id, { kind: 'fields', choices: { title: 'mine', parentUid: 'cloud' } });
      await s.c.flush();
      await s.c.persisted();
      expect(s.c.getSnapshot().ui.tasks.a).toMatchObject({ title: 'A mine', parentUid: 'c' });
      expect((await s.records.get<TaskRecord>(taskKey(LIST_URL, 'a')))?.acceptedParent).toBeUndefined();
    });

    it('a task already held on a fields conflict gets the parent field added', async () => {
      const s = setup(t('a', { title: 'buy milk' }), t('b', { title: 'B', sortOrder: 2 }));
      await s.c.refresh();
      retitle(s.todos, 'a', 'buy soy milk');
      s.c.dispatch({ type: 'rename', uid: 'a', title: 'buy oat milk' });
      await s.c.flush();
      await s.c.persisted();
      expect(s.c.isHeld('a')).toBe(true);
      const { tasks } = s.c.getSnapshot().ui;
      s.c.dispatch({ type: 'setTasks', tasks: { ...tasks, a: { ...tasks.a, parentUid: 'b' } } });
      s.todos.seed('b', createTodoIcs(t('b', { title: 'B', sortOrder: 2, parentUid: 'a' }), SEEDED));
      await s.c.refresh();
      await s.c.persisted();
      expect(conflictOf(s.center, 'a', 'fields')!.fields!.map((f) => f.field)).toEqual(['title', 'parentUid']);
    });
  });
});

describe('TaskListController: structural checks, fix round 1 (C3)', () => {
  const stopWrites = (todos: ReturnType<typeof setup>['todos']) => {
    todos.failWhen = (call) => /^(PUT|DELETE)/.test(call);
  };
  const option = (center: ConflictCenter, uid: string, kind: Conflict['kind'], id: string) =>
    center.resolve(conflictId(OWNER, uid, kind), { kind: 'option', option: id });

  /** p on the server; c created under it while writes fail; then p is deleted in the cloud. */
  async function offlineOrphan() {
    const s = setup(t('p', { title: 'Parent' }));
    await s.c.refresh();
    stopWrites(s.todos);
    s.c.dispatch({ type: 'setTasks', tasks: { ...s.c.getSnapshot().ui.tasks, c: t('c', { title: 'Child', parentUid: 'p' }) } });
    await s.c.flush();
    s.todos.objects.delete(url('p'));
    s.todos.failWhen = undefined;
    s.c.dismissError();
    s.todos.calls.length = 0;
    return s;
  }

  describe('reads come before writes (Important 1)', () => {
    it('sync() reads first: the orphan is held and never sent', async () => {
      const { todos, center, c } = await offlineOrphan();
      await c.sync();
      await c.persisted();
      expect(todos.calls).toEqual(['REPORT']);
      expect(conflictOf(center, 'c', 'orphan')).toBeDefined();
      expect(c.isHeld('c')).toBe(true);
    });

    it('sync() reads first: a delete whose task got a new child in the cloud is held', async () => {
      const s = setup(t('d', { title: 'Trip' }));
      await s.c.refresh();
      stopWrites(s.todos);
      s.c.dispatch({ type: 'delete', uid: 'd' });
      await s.c.flush();
      s.todos.seed('y', createTodoIcs(t('y', { title: 'Pack', parentUid: 'd' }), SEEDED));
      s.todos.failWhen = undefined;
      s.todos.calls.length = 0;
      await s.c.sync();
      await s.c.persisted();
      expect(s.todos.calls).toEqual(['REPORT']);
      expect(s.c.isHeld('d')).toBe(true);
      expect(s.todos.objects.has(url('d'))).toBe(true);
    });

    it('after a failed write the worker reads once before its next send', async () => {
      const { todos, center, c } = await offlineOrphan();
      await c.flush();
      await c.persisted();
      expect(todos.calls).toEqual(['REPORT']);
      expect(conflictOf(center, 'c', 'orphan')).toBeDefined();
    });

    it('a read that fails offline sends nothing and leaves the read pending', async () => {
      const { todos, c } = await offlineOrphan();
      todos.failWhen = (call) => call === 'REPORT' && offline();
      await c.flush();
      expect(todos.calls).toEqual(['REPORT']);
      expect(c.isDirty('c')).toBe(true);
      todos.failWhen = undefined;
      todos.calls.length = 0;
      await c.flush();
      expect(todos.calls).toEqual(['REPORT']);
      expect(c.isHeld('c')).toBe(true);
    });

    it('a successful read clears it: the next write goes straight out', async () => {
      const { todos, c } = setup(t('m', { title: 'Milk' }));
      await c.refresh();
      stopWrites(todos);
      c.dispatch({ type: 'rename', uid: 'm', title: 'Oat milk' });
      await c.flush();
      todos.failWhen = undefined;
      todos.calls.length = 0;
      await c.flush();
      expect(todos.calls).toEqual(['REPORT', 'PUT m.ics']);
      todos.calls.length = 0;
      c.dispatch({ type: 'rename', uid: 'm', title: 'Soy milk' });
      await c.flush();
      expect(todos.calls).toEqual(['PUT m.ics']);
    });

    it('AccountStore.sync reads before it sends', async () => {
      const todos = instrument(new MemoryTodoStore(LIST_URL));
      todos.seed('p', createTodoIcs(t('p', { title: 'Parent' }), SEEDED));
      const records = new MemorySyncStore();
      const conflicts = new ConflictCenter(records, () => NOW);
      const lists = { listTaskLists: async () => [listEntry(LIST_URL, 'Groceries')] };
      const store = new AccountStore({ todos, lists, local: new MemoryKeyValueStore(), conflicts, now: () => NOW });
      await store.refresh();
      const c = store.controllerFor(LIST_URL);
      todos.failWhen = (call) => /^PUT/.test(call);
      store.dispatch(LIST_URL, { type: 'setTasks', tasks: { ...c.getSnapshot().ui.tasks, c: t('c', { title: 'Child', parentUid: 'p' }) } });
      await store.flush();
      todos.objects.delete(url('p'));
      todos.failWhen = undefined;
      todos.calls.length = 0;
      await store.sync();
      await c.persisted();
      expect(todos.calls.filter((call) => call.startsWith('PUT'))).toEqual([]);
      expect(c.isHeld('c')).toBe(true);
      store.dispose();
    });
  });

  describe('an orphan is found from the current state (Important 2)', () => {
    it('after a write that was in flight at the refresh fails', async () => {
      const { todos, center, c } = setup(t('p', { title: 'Parent' }));
      await c.refresh();
      todos.gate.hold((call) => call === 'PUT-new c');
      todos.gate.fail((call) => call === 'PUT-new c', new Error('lost'));
      c.dispatch({ type: 'setTasks', tasks: { ...c.getSnapshot().ui.tasks, c: t('c', { title: 'Child', parentUid: 'p' }) } });
      const writing = c.flush();
      while (!todos.calls.includes('PUT-new c')) await Promise.resolve();
      todos.objects.delete(url('p'));
      await c.refresh();
      expect(c.isHeld('c')).toBe(false); // being written: it can't be held now
      todos.gate.release();
      await writing;
      c.dismissError();
      todos.calls.length = 0;
      await c.flush();
      await c.persisted();
      expect(todos.calls).toEqual(['REPORT']);
      expect(conflictOf(center, 'c', 'orphan')?.options?.map((o) => o.id)).toEqual(['restoreParent', 'topLevel', 'discard']);
    });

    it('when a hold of another kind is released', async () => {
      const s = setup(t('p', { title: 'Parent' }), t('m', { title: 'buy milk' }));
      await s.c.refresh();
      retitle(s.todos, 'm', 'buy soy milk');
      const { tasks } = s.c.getSnapshot().ui;
      s.c.dispatch({ type: 'setTasks', tasks: { ...tasks, m: { ...tasks.m, title: 'buy oat milk', parentUid: 'p' } } });
      await s.c.flush();
      await s.c.persisted();
      expect(s.c.isHeld('m')).toBe(true); // a fields conflict on the title
      s.todos.objects.delete(url('p'));
      await s.c.refresh();
      await s.c.persisted();
      expect(conflictOf(s.center, 'm', 'orphan')).toBeUndefined(); // held on another kind

      s.todos.calls.length = 0;
      await s.center.resolve(conflictId(OWNER, 'm', 'fields'), { kind: 'fields', choices: { title: 'cloud' } });
      await s.c.flush();
      await s.c.persisted();
      expect(conflictOf(s.center, 'm', 'orphan')?.options?.map((o) => o.id)).toEqual(['restoreParent', 'topLevel', 'discard']);
      expect(s.c.isHeld('m')).toBe(true);
      expect(s.todos.calls).toEqual([]);
    });

    it('Accept Deletion of a parent edited here orphans its local subtask create', async () => {
      const { todos, center, c } = setup(t('p', { title: 'Parent' }));
      await c.refresh();
      todos.objects.delete(url('p'));
      const { tasks } = c.getSnapshot().ui;
      c.dispatch({ type: 'setTasks', tasks: { ...tasks, p: { ...tasks.p, title: 'Parent!' }, k: t('k', { title: 'Kid', parentUid: 'p' }) } });
      await c.flush();
      await c.persisted();
      expect(c.isHeld('p')).toBe(true);

      todos.calls.length = 0;
      await option(center, 'p', 'editedDeleted', 'accept');
      await c.flush();
      await c.persisted();
      expect(todos.calls).toEqual([]);
      expect(c.isHeld('k')).toBe(true);
      // Its parent's text was never kept: it can't be restored.
      expect(conflictOf(center, 'k', 'orphan')?.options?.map((o) => o.id)).toEqual(['topLevel', 'discard']);
    });

    it('two orphans under one parent: both held, the parent restored once', async () => {
      const s = setup(t('p', { title: 'Parent' }));
      await s.c.refresh();
      stopWrites(s.todos);
      const { tasks } = s.c.getSnapshot().ui;
      s.c.dispatch({
        type: 'setTasks',
        tasks: { ...tasks, c1: t('c1', { title: 'One', parentUid: 'p' }), c2: t('c2', { title: 'Two', parentUid: 'p', sortOrder: 2 }) },
      });
      await s.c.flush();
      s.todos.objects.delete(url('p'));
      s.todos.failWhen = undefined;
      s.c.dismissError();
      await s.c.refresh();
      await s.c.persisted();
      expect(s.c.isHeld('c1') && s.c.isHeld('c2')).toBe(true);
      expect((await s.records.get<TaskRecord>(taskKey(LIST_URL, 'p')))?.seed).toBeDefined();

      s.todos.calls.length = 0;
      await option(s.center, 'c1', 'orphan', 'restoreParent');
      await option(s.center, 'c2', 'orphan', 'restoreParent');
      await s.c.flush();
      expect(s.todos.calls[0]).toBe('PUT-new p');
      expect(s.todos.calls.slice(1).sort()).toEqual(['PUT-new c1', 'PUT-new c2']);
      expect(serverTask(s.todos, 'c2').parentUid).toBe('p');
      expect(s.c.getSnapshot().pending).toBe(0);
    });

    it('Discard returns a server task moved under the create to its old parent', async () => {
      const s = setup(t('p', { title: 'Parent' }), t('q', { title: 'Q', sortOrder: 2 }), t('m', { title: 'Milk', parentUid: 'q' }));
      await s.c.refresh();
      stopWrites(s.todos);
      const { tasks } = s.c.getSnapshot().ui;
      s.c.dispatch({
        type: 'setTasks',
        tasks: { ...tasks, c: t('c', { title: 'Child', parentUid: 'p' }), m: { ...tasks.m, parentUid: 'c' } },
      });
      await s.c.flush();
      s.todos.objects.delete(url('p'));
      s.todos.failWhen = undefined;
      s.c.dismissError();
      await s.c.refresh();
      await s.c.persisted();
      s.todos.calls.length = 0;
      await option(s.center, 'c', 'orphan', 'discard');
      await s.c.flush();
      expect(s.todos.calls).toEqual([]);
      expect(s.c.getSnapshot().ui.tasks.m.parentUid).toBe('q');
      expect(s.c.getSnapshot().pending).toBe(0);
    });
  });

  describe('subtasks deleted with a held delete wait with it (Important 3)', () => {
    /** d with a known subtask x; deleted here (cascading), then the cloud changes d or adds y. */
    async function cascade(cloud: 'edit' | 'child') {
      const s = setup(t('d', { title: 'Trip' }), t('x', { title: 'Tickets', parentUid: 'd' }));
      await s.c.refresh();
      stopWrites(s.todos);
      s.c.dispatch({ type: 'delete', uid: 'd' });
      await s.c.flush();
      expect(s.c.getSnapshot().ui.tasks.x).toBeUndefined();
      if (cloud === 'edit') retitle(s.todos, 'd', 'Trip (web)');
      else s.todos.seed('y', createTodoIcs(t('y', { title: 'Pack', parentUid: 'd' }), SEEDED));
      s.todos.failWhen = undefined;
      s.c.dismissError();
      s.todos.calls.length = 0;
      await s.c.flush();
      await s.c.persisted();
      expect(s.c.isHeld('d')).toBe(true);
      expect(s.todos.objects.has(url('x'))).toBe(true);
      expect(s.c.getSnapshot().waiting).toBe(2);
      return s;
    }

    for (const cloud of ['edit', 'child'] as const) {
      const name = cloud === 'edit' ? '#15' : '#18';

      it(`${name}: Keep Cloud Version brings the subtask back`, async () => {
        const { todos, center, c } = await cascade(cloud);
        await option(center, 'd', 'deletedEdited', 'keep');
        await c.flush();
        expect(todos.objects.has(url('x'))).toBe(true);
        expect(c.getSnapshot().ui.tasks.x).toMatchObject({ title: 'Tickets', parentUid: 'd' });
        expect(c.getSnapshot().ui.tasks.d).toBeDefined();
        expect(c.getSnapshot().pending).toBe(0);
      });

      it(`${name}: Delete Anyway deletes the subtask too`, async () => {
        const { todos, center, c } = await cascade(cloud);
        await option(center, 'd', 'deletedEdited', 'delete');
        await c.flush();
        expect(todos.objects.has(url('d'))).toBe(false);
        expect(todos.objects.has(url('x'))).toBe(false);
        expect(todos.objects.has(url('y'))).toBe(false);
        expect(c.getSnapshot().pending).toBe(0);
      });
    }

    it('#18 for a delete without a server base (a create whose answer was lost) names the cloud version', async () => {
      const { todos, center, c } = setup();
      await c.refresh();
      todos.failAfter = (call) => call === 'PUT-new d'; // lands; the answer is lost
      c.dispatch({ type: 'setTasks', tasks: { d: t('d', { title: 'Trip' }) } });
      await c.flush();
      todos.failWhen = (call) => /^(PUT|DELETE|GET)/.test(call);
      c.dispatch({ type: 'delete', uid: 'd' });
      await c.flush();
      expect(c.serverEntry('d')).toBeUndefined();
      todos.seed('y', createTodoIcs(t('y', { title: 'Pack', parentUid: 'd' }), SEEDED));
      todos.failWhen = undefined;
      await expect(c.refresh()).resolves.toEqual(expect.any(Boolean));
      await c.persisted();
      expect(conflictOf(center, 'd', 'deletedEdited')?.object.title).toBe('Trip');
      expect(c.isHeld('d')).toBe(true);
    });

    it('#18 lists only the new child; Delete Anyway keeps a known subtask that was not deleted here', async () => {
      const s = setup(t('d', { title: 'Trip' }), t('k', { title: 'Visa', parentUid: 'd' }));
      await s.c.refresh();
      stopWrites(s.todos);
      s.c.deleteTasks(['d'], 'user'); // no cascade: k stays
      await s.c.flush();
      s.todos.seed('y', createTodoIcs(t('y', { title: 'Pack', parentUid: 'd' }), SEEDED));
      s.todos.failWhen = undefined;
      s.c.dismissError();
      await s.c.refresh();
      await s.c.persisted();
      expect(conflictOf(s.center, 'd', 'deletedEdited')?.detail).toEqual({ affected: ['Pack'], keys: ['y'] });
      await option(s.center, 'd', 'deletedEdited', 'delete');
      await s.c.flush();
      expect(s.todos.objects.has(url('d'))).toBe(false);
      expect(s.todos.objects.has(url('y'))).toBe(false);
      expect(s.todos.objects.has(url('k'))).toBe(true);
    });
  });
});

describe('TaskListController: structural checks, fix round 2 (C3)', () => {
  const stopWrites = (todos: ReturnType<typeof setup>['todos']) => {
    todos.failWhen = (call) => /^(PUT|DELETE)/.test(call);
  };

  it('a structural hold that cannot be stored is not sent; a later read holds it', async () => {
    const { todos, records } = setup(t('p', { title: 'Parent' }));
    const store = new MemorySyncStore();
    const batch = store.batch.bind(store);
    const control = { fail: true };
    store.batch = (puts, deletes) => (control.fail ? Promise.reject(new Error('disk full')) : batch(puts, deletes));
    const center = new ConflictCenter(store, () => NOW);
    const c = new TaskListController(todos, LIST_URL, { records, conflicts: center, now: () => NOW });
    await c.refresh();
    stopWrites(todos);
    c.dispatch({ type: 'setTasks', tasks: { ...c.getSnapshot().ui.tasks, c: t('c', { title: 'Child', parentUid: 'p' }) } });
    await c.flush();
    todos.objects.delete(url('p'));
    todos.failWhen = undefined;
    c.dismissError();
    todos.calls.length = 0;

    await c.flush(); // the stale read finds the orphan; its conflict can't be stored
    await c.persisted();
    expect(todos.calls).toEqual(['REPORT']);
    expect(c.isHeld('c')).toBe(false);
    expect(c.getSnapshot().error).toBe("Changes couldn't be saved on this device.");
    await c.flush(); // nor in a later run without a read
    expect(todos.calls).toEqual(['REPORT']);

    control.fail = false;
    await c.sync();
    await c.persisted();
    expect(c.isHeld('c')).toBe(true);
    expect(todos.calls).not.toContain('PUT-new c');
  });

  it('a cycle resolved as "mine" after a restart is sent as it is, not asked again', async () => {
    const { todos, records, c } = setup(t('a', { title: 'A' }), t('b', { title: 'B', sortOrder: 2 }));
    await c.refresh();
    stopWrites(todos);
    const { tasks } = c.getSnapshot().ui;
    c.dispatch({ type: 'setTasks', tasks: { ...tasks, a: { ...tasks.a, parentUid: 'b' } } });
    await c.flush();
    todos.seed('b', createTodoIcs(t('b', { title: 'B', sortOrder: 2, parentUid: 'a' }), SEEDED));
    todos.failWhen = undefined;
    c.dismissError();
    await c.refresh();
    await c.persisted();
    expect(c.isHeld('a')).toBe(true);

    const center = new ConflictCenter(records, () => NOW);
    await center.hydrate();
    const second = new TaskListController(todos, LIST_URL, { records, conflicts: center, now: () => NOW });
    await second.hydrate();
    todos.calls.length = 0;
    await center.resolve(conflictId(OWNER, 'a', 'fields'), { kind: 'fields', choices: { parentUid: 'mine' } });
    await second.flush();
    await second.persisted();
    expect(todos.calls).toEqual(['REPORT', 'PUT a.ics']);
    expect(serverTask(todos, 'a').parentUid).toBe('b');
    expect(conflictOf(center, 'a', 'fields')).toBeUndefined();
    expect(second.isHeld('a')).toBe(false);
    expect(second.getSnapshot().pending).toBe(0);
  });

  it('Delete Anyway leaves a listed new child the user moved away since', async () => {
    const s = setup(t('d', { title: 'Trip' }), t('q', { title: 'Q', sortOrder: 2 }));
    await s.c.refresh();
    stopWrites(s.todos);
    s.c.dispatch({ type: 'delete', uid: 'd' });
    await s.c.flush();
    s.todos.seed('y', createTodoIcs(t('y', { title: 'Pack', parentUid: 'd' }), SEEDED));
    s.todos.failWhen = undefined;
    s.c.dismissError();
    await s.c.refresh();
    await s.c.persisted();
    expect(conflictOf(s.center, 'd', 'deletedEdited')?.detail?.keys).toEqual(['y']);

    const { tasks } = s.c.getSnapshot().ui;
    s.c.dispatch({ type: 'setTasks', tasks: { ...tasks, y: { ...tasks.y, parentUid: 'q' } } });
    await s.c.flush();
    await s.center.resolve(conflictId(OWNER, 'd', 'deletedEdited'), { kind: 'option', option: 'delete' });
    await s.c.flush();
    expect(s.todos.objects.has(url('d'))).toBe(false);
    expect(serverTask(s.todos, 'y').parentUid).toBe('q');
    expect(s.c.getSnapshot().ui.tasks.y).toBeDefined();
    expect(s.c.getSnapshot().pending).toBe(0);
  });
});
