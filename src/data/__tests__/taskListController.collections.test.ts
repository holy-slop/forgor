import { createTodoIcs, type Task } from '../../model';
import { MemoryTodoStore } from '../memoryStore';
import { MemorySyncStore } from '../sync/store';
import { TaskListController } from '../taskListController';
import { keptKey, taskKey, taskPrefix } from '../taskRecords';
import { instrument } from './helpers/caldav';

/**
 * C4: what a list controller does for the CollectionController: it holds its writes (and reads)
 * while its list has no server copy, sends every task as a create when the list is made again,
 * gives up unreadable records on Discard, and stops for good when the list is forgotten.
 */

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');
const LIST_URL = 'memory://test/new/';
const rows = (records: MemorySyncStore) => (records as unknown as { rows: Map<string, string> }).rows;

function t(uid: string, extra: Partial<Task> = {}): Task {
  return { uid, title: uid, tags: [], completed: false, sortOrder: 1, ...extra };
}

function stores(...tasks: Task[]) {
  const todos = instrument(new MemoryTodoStore(LIST_URL));
  for (const task of tasks) todos.seed(task.uid, createTodoIcs(task, SEEDED));
  return { todos, records: new MemorySyncStore() };
}

it('holds reads and writes while the list has no server copy, then sends them', async () => {
  const { todos, records } = stores();
  let exists = false;
  const c = new TaskListController(todos, LIST_URL, { records, now: () => NOW, exists: () => exists });
  await c.hydrate();
  expect(await c.refresh()).toBe(true);
  expect(c.getSnapshot().loadedOnce).toBe(true);
  expect(c.unread()).toBe(false);
  c.dispatch({ type: 'setTasks', tasks: { a: t('a', { title: 'Bread' }) } });
  await c.flush();
  expect(todos.calls).toEqual([]);
  expect(c.getSnapshot().pending).toBe(1);
  expect(c.getSnapshot().waiting).toBe(0); // not the user's to act on

  exists = true;
  c.resumeWrites();
  await c.flush();
  expect(todos.calls).toEqual(['REPORT', 'PUT-new a']);
  expect(c.getSnapshot().pending).toBe(0);
});

it('recreateTasks: every local task is sent as a create; unsent deletes are dropped', async () => {
  const { todos, records } = stores(t('a', { title: 'A' }), t('b', { title: 'B' }), t('c', { title: 'C' }));
  let exists = true;
  const c = new TaskListController(todos, LIST_URL, { records, now: () => NOW, exists: () => exists });
  await c.refresh();
  todos.failWhen = (call) => !call.startsWith('REPORT') && new TypeError('Network request failed');
  c.dispatch({ type: 'rename', uid: 'a', title: 'A2' });
  c.deleteTasks(['c'], 'user');
  await c.flush();
  // The list was deleted in the cloud; the user chose Recreate List.
  for (const url of [...todos.objects.keys()]) todos.objects.delete(url);
  todos.failWhen = undefined;
  todos.calls.length = 0;
  exists = false;
  c.recreateTasks();
  expect(Object.keys(c.getSnapshot().ui.tasks).sort()).toEqual(['a', 'b']);
  expect(c.getSnapshot().pending).toBe(2);
  await c.flush();
  expect(todos.calls).toEqual([]);
  exists = true;
  c.resumeWrites();
  await c.flush();
  expect(todos.calls.filter((call) => call !== 'REPORT').sort()).toEqual(['PUT-new a', 'PUT-new b']);
  expect(c.getSnapshot().pending).toBe(0);
});

it('discardUnreadable deletes the unreadable records and sending resumes', async () => {
  const { todos, records } = stores(t('m'), t('n'));
  const first = new TaskListController(todos, LIST_URL, { records, now: () => NOW });
  await first.refresh();
  await first.persisted();
  rows(records).set(taskKey(LIST_URL, 'n'), '{nope');
  rows(records).set(keptKey(LIST_URL, 4), '{nope');

  const c = new TaskListController(todos, LIST_URL, { records, now: () => NOW });
  await c.hydrate();
  expect(c.unreadableRecords()).toBe(2);
  c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' });
  await c.flush();
  expect(todos.calls.filter((call) => call.startsWith('PUT'))).toEqual([]);

  await c.discardUnreadable();
  await c.flush();
  expect(c.unreadableRecords()).toBe(0);
  await c.persisted();
  // The next read took the server's copy of the task again: its record is readable now.
  expect(rows(records).get(taskKey(LIST_URL, 'n'))).not.toBe('{nope');
  expect(Object.keys(c.getSnapshot().ui.tasks).sort()).toEqual(['m', 'n']);
  expect(rows(records).has(keptKey(LIST_URL, 4))).toBe(false);
  expect(todos.calls.filter((call) => call.startsWith('PUT'))).toEqual(['PUT m.ics']);
  expect(c.getSnapshot().error).toBeUndefined();
  expect(c.getSnapshot().pending).toBe(0);
});

it('retire: nothing more is sent or stored', async () => {
  const { todos, records } = stores(t('m'));
  const c = new TaskListController(todos, LIST_URL, { records, now: () => NOW });
  await c.refresh();
  await c.persisted();
  todos.calls.length = 0;
  await c.retire();
  await records.batch([], [taskKey(LIST_URL, 'm')]);
  expect(c.dispatch({ type: 'rename', uid: 'm', title: 'Milk' })).toBe(false);
  await c.flush();
  await c.refresh().catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(todos.calls.filter((call) => call !== 'REPORT')).toEqual([]);
  expect(await records.scan(taskPrefix(LIST_URL))).toEqual([]);
});
