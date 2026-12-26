import { parseTodo, type Task, type TaskRecord } from '../../../model';
import type { TaskListInfo } from '../../caldav/collections';
import { PreconditionFailedError } from '../../caldav';
import { HttpError } from '../../errors';
import { deleteTasks, updateTask } from '../../store/lists';
import type { Row } from '../../store/types';
import type { Conflict } from '../../sync/conflicts';
import { MERGE_ROUNDS } from '../../taskConflicts';
import { listEntry, todoIcs } from '../../__tests__/helpers/caldav';
import { taskDirty, type ListSync, type TaskSync } from '../types';
import { __taskScans } from '../rows';
import { BACKEND, harness, HOME, WORK, type Harness } from './harness';

const REPORT = `${WORK.url}work-report-0.ics`;
const SLIDES = `${WORK.url}work-slides-1.ics`;

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const listSync = (h: Harness, id: string) => h.store.getState().tables.lists.get(id)?.sync as ListSync | undefined;
const rowOf = (h: Harness, id: string): Row<TaskRecord> | undefined => h.store.getState().tables.tasks.get(id);
const syncOf = (h: Harness, id: string) => rowOf(h, id)?.sync as TaskSync | undefined;
const idOf = (h: Harness, listId: string, title: string) => h.task(listId, title).data.id;
const rowsOf = (h: Harness, listId: string) => [...h.store.getState().tables.tasks.values()].filter((r) => r.data.listId === listId);
const writes = (calls: string[]) => calls.filter((c) => /^(PUT|DELETE|MOVE)/.test(c));
const object = (h: Harness, url: string) => h.todos.objects.get(url);
const serverTask = (h: Harness, url: string) => parseTodo(object(h, url)!.ics)!.task;
const dirty = (h: Harness, id: string) => taskDirty(rowOf(h, id)!, WORK.url);

/** The calls a pass sent, and what it reported. */
async function passCalls(h: Harness, options?: { full?: boolean }): Promise<{ calls: string[]; failures: string[] }> {
  const from = h.todos.calls.length;
  const failures = await h.pass(options);
  return { calls: h.todos.calls.slice(from), failures };
}

/** Synced Work (and Personal) with the server's tasks pulled by a first pass. */
async function pulled(tasks: string[] = ['Report', 'Slides']) {
  const h = await harness({ tasks: { Work: tasks } });
  expect(await h.pass()).toEqual([]);
  return { h, id: h.listId('Work') };
}

/** A new task here (no sync yet: a create). */
function newTask(h: Harness, listId: string, uid: string, title: string, extra: Partial<Task> = {}): string {
  let id = '';
  h.edit((tx) => {
    id = tx.newId();
    tx.put('tasks', id, { id, listId, task: { uid, title, tags: [], completed: false, sortOrder: 99, ...extra } });
  });
  return id;
}

function rename(h: Harness, listId: string, uid: string, title: string): void {
  h.edit((tx) => void updateTask(tx, listId, uid, { title }));
}

/** The server's listing as `change` gives it (e.g. a list another client made read-only). */
function tweakListing(h: Harness, change: (info: TaskListInfo) => TaskListInfo): void {
  const original = h.lists.listTaskLists.bind(h.lists);
  h.lists.listTaskLists = async () => (await original()).map(change);
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 0));
  if (!condition()) throw new Error('Timed out');
}

/** The property names of the lines one ICS has and the other doesn't. */
function changedProps(before: string, after: string): { added: string[]; removed: string[] } {
  const a = before.split('\r\n').filter(Boolean);
  const b = after.split('\r\n').filter(Boolean);
  const name = (line: string) => line.split(/[:;]/)[0];
  return { added: b.filter((l) => !a.includes(l)).map(name).sort(), removed: a.filter((l) => !b.includes(l)).map(name).sort() };
}

describe('pull', () => {
  it('loads the server tasks as rows with base and origin; a second pass with unchanged tokens sends nothing', async () => {
    const h = await harness({ tasks: { Work: ['Report', 'Slides'], Personal: ['Gym'] } });
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT', 'REPORT'], failures: [] });
    const id = h.listId('Work');
    const report = h.task(id, 'Report');
    const obj = object(h, REPORT)!;
    const task = parseTodo(obj.ics)!.task;
    expect(report).toEqual({
      data: { id: report.data.id, listId: id, task },
      sync: { backend: BACKEND, remote: { list: WORK.url, href: REPORT, etag: obj.etag }, base: task },
      origin: { ics: obj.ics },
    });
    expect(rowsOf(h, id).map((r) => r.data.task.title).sort()).toEqual(['Report', 'Slides']);
    expect(rowsOf(h, h.listId('Personal')).map((r) => r.data.task.title)).toEqual(['Gym']);
    const token = h.todos.ctag(WORK.url);
    expect(listSync(h, id)?.remote).toEqual({ href: WORK.url, token, contentToken: token });

    await h.store.persisted();
    const batch = jest.spyOn(h.records, 'batch');
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND'], failures: [] });
    expect(batch).not.toHaveBeenCalled();
  });

  it('a clean row takes the cloud\'s edit; a row deleted in the cloud is purged', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    const slides = idOf(h, id, 'Slides');
    h.cloudEdit('Work', 'Report', (ics) => ics.replace('SUMMARY:Report', 'SUMMARY:Report (web)\r\nDESCRIPTION:From the web'));
    h.todos.tamperDelete(SLIDES);
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
    const cloud = object(h, REPORT)!;
    expect(rowOf(h, report)).toEqual({
      data: { id: report, listId: id, task: parseTodo(cloud.ics)!.task },
      sync: { backend: BACKEND, remote: { list: WORK.url, href: REPORT, etag: cloud.etag }, base: parseTodo(cloud.ics)!.task },
      origin: { ics: cloud.ics },
    });
    expect(rowOf(h, report)?.data.task).toEqual(expect.objectContaining({ title: 'Report (web)', notes: 'From the web' }));
    expect(rowOf(h, slides)).toBeUndefined();
    expect(h.notices).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('#16: deleted on both sides is done without a request', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    h.edit((tx) => void deleteTasks(tx, id, [rowOf(h, report)!.data.task.uid], 'user'));
    h.todos.tamperDelete(REPORT);
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
    expect(rowOf(h, report)).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a list whose read failed is read again even with an unchanged token', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    h.cloudEdit('Work', 'Report', (ics) => ics.replace('SUMMARY:Report', 'SUMMARY:Report (web)'));
    const before = listSync(h, id)?.remote;
    h.todos.failNext = (call) => call === 'REPORT';
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
    expect(h.engine.stalled()).toBe(true);
    expect(rowOf(h, report)?.data.task.title).toBe('Report');
    expect(listSync(h, id)?.remote).toEqual(before);

    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT'], failures: [] });
    expect(rowOf(h, report)?.data.task.title).toBe('Report (web)');
    expect(listSync(h, id)?.remote?.contentToken).toBe(h.todos.ctag(WORK.url));
    expect(h.engine.stalled()).toBe(false);
  });
});

describe('push', () => {
  it('rename: one conditional PUT that changes only SUMMARY', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    const before = object(h, REPORT)!;
    const put = jest.spyOn(h.todos, 'updateTodo');
    rename(h, id, 'work-report-0', 'Report v2');
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT', 'PUT work-report-0.ics'], failures: [] });
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0]).toEqual({ url: REPORT, etag: before.etag });
    const after = object(h, REPORT)!;
    expect(after.ics).toBe(put.mock.calls[0][1]);
    const { added, removed } = changedProps(before.ics, after.ics);
    expect(added).toEqual(['DTSTAMP', 'LAST-MODIFIED', 'SUMMARY']);
    expect(removed).toEqual(['DTSTAMP', 'SUMMARY']);
    expect(after.ics).toContain('SUMMARY:Report v2');

    // The written task is the base, and (unchanged meanwhile) the local copy, server stamps included.
    const written = parseTodo(after.ics)!.task;
    expect(rowOf(h, report)).toEqual({
      data: { id: report, listId: id, task: written },
      sync: { backend: BACKEND, remote: { list: WORK.url, href: REPORT, etag: after.etag }, base: written },
      origin: { ics: after.ics },
    });
    // Our own write changed the token: one more read, then nothing.
    expect((await passCalls(h)).calls).toEqual(['PROPFIND', 'REPORT']);
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);
  });

  it('a PRIORITY set by another client survives an edit', async () => {
    const h = await harness();
    h.todos.seed('milk', todoIcs({ UID: 'milk', SUMMARY: 'Milk', PRIORITY: '1', DTSTAMP: '20261201T090000Z' }), WORK.url);
    await h.pass();
    const id = h.listId('Work');
    rename(h, id, 'milk', 'Oat milk');
    await h.pass();
    h.edit((tx) => void updateTask(tx, id, 'milk', { completed: true }, '2026-12-25T10:00:00.000Z'));
    await h.pass();
    expect(writes(h.todos.calls)).toEqual(['PUT milk.ics', 'PUT milk.ics']);
    const ics = object(h, `${WORK.url}milk.ics`)!.ics;
    expect(ics).toMatch(/^PRIORITY:1\r?$/m);
    expect(ics).toContain('SUMMARY:Oat milk');
    expect(ics).toContain('STATUS:COMPLETED');
    expect(h.task(id, 'Oat milk').data.task).not.toHaveProperty('priority');
  });

  it('preserves a remote recurrence edit alongside a concurrent rename', async () => {
    const h = await harness();
    h.todos.seed('milk', todoIcs({ UID: 'milk', SUMMARY: 'Milk', DUE: '20261228T090000Z', RRULE: 'FREQ=DAILY' }), WORK.url);
    await h.pass();
    const id = h.listId('Work');
    h.cloudEdit('Work', 'Milk', (ics) => ics.replace('FREQ=DAILY', 'FREQ=WEEKLY'));
    rename(h, id, 'milk', 'Oat');
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT', 'PUT milk.ics'], failures: [] });
    const ics = object(h, `${WORK.url}milk.ics`)!.ics;
    expect(ics).toContain('SUMMARY:Oat');
    expect(ics).toContain('RRULE:FREQ=WEEKLY');
    expect(h.task(id, 'Oat').data.task.recurrence).toEqual(expect.objectContaining({ frequency: 'weekly' }));
    expect(h.notices).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a blank new reminder is never written; once titled it is created once', async () => {
    const { h, id } = await pulled([]);
    const fresh = newTask(h, id, 'fresh', '');
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND'], failures: [] });
    h.edit((tx) => void updateTask(tx, id, 'fresh', { title: '   ' }));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    rename(h, id, 'fresh', 'Call mum');
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT-new fresh']);
    expect(object(h, `${WORK.url}fresh.ics`)?.ics).toContain('SUMMARY:Call mum');
    expect(syncOf(h, fresh)?.remote).toEqual({ list: WORK.url, href: `${WORK.url}fresh.ics`, etag: object(h, `${WORK.url}fresh.ics`)!.etag });
    expect(dirty(h, fresh)).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  /** Work with p > (c1 > g, c2) on the server, children listed before their parents. */
  async function tree() {
    const h = await harness();
    const parent = (uid: string) => ({ 'RELATED-TO;RELTYPE=PARENT': uid });
    h.todos.seed('g', todoIcs({ UID: 'g', SUMMARY: 'Grandchild', ...parent('c1') }), WORK.url);
    h.todos.seed('c2', todoIcs({ UID: 'c2', SUMMARY: 'Child 2', ...parent('p') }), WORK.url);
    h.todos.seed('c1', todoIcs({ UID: 'c1', SUMMARY: 'Child 1', ...parent('p') }), WORK.url);
    h.todos.seed('p', todoIcs({ UID: 'p', SUMMARY: 'Parent' }), WORK.url);
    await h.pass();
    return { h, id: h.listId('Work') };
  }

  it('completing a parent with subtasks sends one PUT each, parent first', async () => {
    const { h, id } = await tree();
    h.edit((tx) => {
      for (const uid of ['g', 'c2', 'c1', 'p']) updateTask(tx, id, uid, { completed: true }, '2026-12-25T10:00:00.000Z');
    });
    const sent = writes((await passCalls(h)).calls);
    expect(sent[0]).toBe('PUT p.ics');
    expect(sent.slice(1, 3).sort()).toEqual(['PUT c1.ics', 'PUT c2.ics']);
    expect(sent.slice(3)).toEqual(['PUT g.ics']);
    for (const uid of ['p', 'c1', 'c2', 'g']) expect(object(h, `${WORK.url}${uid}.ics`)?.ics).toContain('STATUS:COMPLETED');
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('deleting a parent sends one DELETE each, parent first', async () => {
    const { h, id } = await tree();
    h.edit((tx) => void deleteTasks(tx, id, ['p'], 'user'));
    const sent = writes((await passCalls(h)).calls);
    expect(sent[0]).toBe('DELETE p.ics');
    expect(sent.slice(1, 3).sort()).toEqual(['DELETE c1.ics', 'DELETE c2.ics']);
    expect(sent.slice(3)).toEqual(['DELETE g.ics']);
    expect(rowsOf(h, id)).toEqual([]);
    expect([...h.todos.objects.keys()].filter((url) => url.startsWith(WORK.url))).toEqual([]);
  });

  it('a refused parent delete holds the deletes of its subtree', async () => {
    const { h, id } = await tree();
    h.edit((tx) => void deleteTasks(tx, id, ['p'], 'user'));
    h.todos.failNext = (call) => (call === 'DELETE p.ics' ? new HttpError('Forbidden', 403) : false);
    expect(writes((await passCalls(h)).calls)).toEqual(['DELETE p.ics']);
    expect(rowsOf(h, id)).toHaveLength(4);
    expect(syncOf(h, h.task(id, 'Parent').data.id)?.refused).toEqual({ message: 'The server refused the request (HTTP 403).', attempts: 1 });
    expect(h.engine.stalled()).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a write goes out only once its candidate (and a create\'s claimed address) is stored', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    rename(h, id, 'work-report-0', 'Report v2');
    await h.store.persisted();
    // A slow device store: each request may only start once its candidate is on it.
    const batch = h.records.batch.bind(h.records);
    h.records.batch = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return batch(...args);
    };
    h.todos.gate.hold((call) => call === 'PUT work-report-0.ics');
    const running = h.pass();
    await waitFor(() => h.todos.calls.includes('PUT work-report-0.ics'));
    const stored = await h.records.get<Row<TaskRecord>>(`tasks/${report}`);
    expect((stored?.sync as TaskSync).uncertain).toEqual([expect.objectContaining({ title: 'Report v2' })]);
    h.todos.gate.release();
    expect(await running).toEqual([]);

    const fresh = newTask(h, id, 'fresh', 'Fresh');
    h.todos.gate.hold((call) => call === 'PUT-new fresh');
    const second = h.pass();
    await waitFor(() => h.todos.calls.includes('PUT-new fresh'));
    const created = await h.records.get<Row<TaskRecord>>(`tasks/${fresh}`);
    expect(created?.sync).toEqual({
      backend: BACKEND,
      remote: { list: WORK.url, href: `${WORK.url}fresh.ics` },
      uncertain: [expect.objectContaining({ title: 'Fresh' })],
    });
    h.todos.gate.release();
    expect(await second).toEqual([]);
    expect(syncOf(h, fresh)?.remote?.etag).toBeDefined();
  });

  it('a read-only list\'s rows are never pushed', async () => {
    const { h, id } = await pulled();
    rename(h, id, 'work-report-0', 'Report v2');
    h.edit((tx) => void deleteTasks(tx, id, ['work-slides-1'], 'user'));
    newTask(h, id, 'fresh', 'Fresh');
    tweakListing(h, (info) => (info.url === WORK.url ? { ...info, readOnly: true } : info));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
    expect(object(h, REPORT)?.ics).toContain('SUMMARY:Report\r\n');
    expect(object(h, SLIDES)).toBeDefined();
  });
});

describe('lost answers', () => {
  it('adopts a create whose answer was lost across a restart', async () => {
    const { h, id } = await pulled([]);
    const fresh = newTask(h, id, 'fresh', 'Call mum');
    h.todos.failAfter = (call) => call === 'PUT-new fresh';
    expect(await h.pass()).toEqual(['offline']);
    const href = `${WORK.url}fresh.ics`;
    expect(syncOf(h, fresh)).toEqual({ backend: BACKEND, remote: { list: WORK.url, href }, uncertain: [expect.objectContaining({ title: 'Call mum' })] });
    await h.restart();

    expect(await h.pass()).toEqual([]);
    expect(h.todos.calls.filter((c) => c.startsWith('PUT-new'))).toEqual(['PUT-new fresh']);
    const obj = object(h, href)!;
    const task = parseTodo(obj.ics)!.task;
    expect(rowOf(h, fresh)).toEqual({
      data: { id: fresh, listId: id, task },
      sync: { backend: BACKEND, remote: { list: WORK.url, href, etag: obj.etag }, base: task },
      origin: { ics: obj.ics },
    });
    expect(rowsOf(h, id)).toHaveLength(1);
    expect([...h.todos.objects.keys()].filter((url) => url.startsWith(WORK.url))).toEqual([href]);
    expect(conflicts(h)).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a crash after an unanswered update continues from the candidate (412 matches it)', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    // What a REPORT answered just before the PUT landed (the read and the PUT raced).
    const stale = await h.todos.listTodos(WORK.url);
    rename(h, id, 'work-report-0', 'First');
    h.todos.failAfter = (call) => call === 'PUT work-report-0.ics';
    expect(await h.pass()).toEqual(['offline']);
    expect(syncOf(h, report)?.uncertain).toEqual([expect.objectContaining({ title: 'First' })]);
    expect(object(h, REPORT)?.ics).toContain('SUMMARY:First');
    await h.restart();
    // Edited again: merged against the old base it would clash with First; on the candidate it doesn't.
    rename(h, id, 'work-report-0', 'Second');

    jest.spyOn(h.todos, 'listTodos').mockResolvedValueOnce(stale);
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(calls.slice(-3)).toEqual(['PUT work-report-0.ics', 'GET', 'PUT work-report-0.ics']);
    const obj = object(h, REPORT)!;
    expect(obj.ics).toContain('SUMMARY:Second');
    expect(syncOf(h, report)).toEqual({ backend: BACKEND, remote: { list: WORK.url, href: REPORT, etag: obj.etag }, base: parseTodo(obj.ics)!.task });
    expect(rowOf(h, report)?.data.task.title).toBe('Second');
    expect(dirty(h, report)).toBe(false);
    expect(conflicts(h)).toEqual([]);
    expect(h.notices).toEqual([]);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a 502 whose update landed keeps its candidate: the next edit of the field is sent, no conflict with my own edit', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    rename(h, id, 'work-report-0', 'First');
    h.todos.failAfter = (call) => (call === 'PUT work-report-0.ics' ? new HttpError('Bad Gateway', 502) : false);
    expect(await h.pass()).toEqual([]);
    expect(object(h, REPORT)?.ics).toContain('SUMMARY:First');
    expect(syncOf(h, report)?.uncertain).toEqual([expect.objectContaining({ title: 'First' })]);
    rename(h, id, 'work-report-0', 'Second');

    expect(await h.pass()).toEqual([]);
    const obj = object(h, REPORT)!;
    expect(obj.ics).toContain('SUMMARY:Second');
    expect(rowOf(h, report)?.data.task.title).toBe('Second');
    expect(dirty(h, report)).toBe(false);
    expect(rowsOf(h, id).map((r) => r.data.task.title).sort()).toEqual(['Second', 'Slides']);
    expect(conflicts(h)).toEqual([]);
    expect(h.notices).toEqual([]);
  });

  it('a delete after a lost update answer matches the candidate and deletes, no conflict', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    rename(h, id, 'work-report-0', 'First');
    h.todos.failAfter = (call) => call === 'PUT work-report-0.ics';
    expect(await h.pass()).toEqual(['offline']);
    h.edit((tx) => void deleteTasks(tx, id, ['work-report-0'], 'user'));
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT', 'DELETE work-report-0.ics'], failures: [] });
    expect(rowOf(h, report)).toBeUndefined();
    expect(object(h, REPORT)).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('checks an uncertain create before delete', async () => {
    const { h, id } = await pulled([]);
    // Landed, answer lost: found, then deleted.
    const landed = newTask(h, id, 'landed', 'Mine');
    h.todos.failAfter = (call) => call === 'PUT-new landed';
    expect(await h.pass()).toEqual(['offline']);
    h.edit((tx) => void deleteTasks(tx, id, ['landed'], 'user'));
    expect(syncOf(h, landed)?.deleted).toEqual({ reason: 'user' });
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT', 'DELETE landed.ics'], failures: [] });
    expect(rowOf(h, landed)).toBeUndefined();
    expect(object(h, `${WORK.url}landed.ics`)).toBeUndefined();

    // Never reached the server: purged without a request.
    const lost = newTask(h, id, 'lost', 'Mine too');
    h.todos.failNext = (call) => (call === 'PUT-new lost' ? new TypeError('Network request failed') : false);
    expect(await h.pass()).toEqual(['offline']);
    expect(syncOf(h, lost)?.uncertain).toHaveLength(1);
    h.edit((tx) => void deleteTasks(tx, id, ['lost'], 'user'));
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(rowOf(h, lost)).toBeUndefined();
    expect(conflicts(h)).toEqual([]);

    // Landed, but a read from before it landed misses it: its address is read before the delete.
    const missed = newTask(h, id, 'missed', 'Mine three');
    const before = await h.todos.listTodos(WORK.url);
    h.todos.failAfter = (call) => call === 'PUT-new missed';
    expect(await h.pass()).toEqual(['offline']);
    h.edit((tx) => void deleteTasks(tx, id, ['missed'], 'user'));
    const read = jest.spyOn(h.todos, 'listTodos').mockResolvedValueOnce(before); // (not in the call log)
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'GET', 'DELETE missed.ics'], failures: [] });
    expect(read).toHaveBeenCalledTimes(1);
    expect(rowOf(h, missed)).toBeUndefined();
    expect(object(h, `${WORK.url}missed.ics`)).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
  });

  it('does not treat a rejected PUT as a candidate', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    const put = jest.spyOn(h.todos, 'updateTodo');
    // (A URL: one clashing scalar field is held, so the merge is seen; decision 13.)
    const setUrl = (name: string) => h.edit((tx) => void updateTask(tx, id, 'work-report-0', { url: `https://${name}.test` }));
    setUrl('first');
    h.todos.failNext = (call) => (call === 'PUT work-report-0.ics' ? new HttpError('Rejected', 403) : false);
    expect(await h.pass()).toEqual([]);
    expect(syncOf(h, report)?.uncertain).toBeUndefined();
    expect(syncOf(h, report)?.refused).toEqual({ message: 'The server refused the request (HTTP 403).', attempts: 1 });

    // The web app then writes the same fields; a newer edit here is not taken for the lost write.
    h.todos.tamper(REPORT, () => put.mock.calls[0][1]);
    setUrl('second');
    h.store.transact((tx) => tx.setSync('tasks', report, { ...tx.raw('tasks', report)!.sync!, refused: undefined, attempts: undefined }), { source: 'sync' });
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(rowOf(h, report)?.data.task.url).toBe('https://second.test');
    expect(object(h, REPORT)?.ics).toContain('URL:https://first.test');
  });
});

describe('edits during a pass', () => {
  it('an edit made while its PUT is out is sent next pass', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    rename(h, id, 'work-report-0', 'v1');
    h.todos.gate.hold((call) => call === 'PUT work-report-0.ics');
    const running = h.pass();
    await waitFor(() => h.todos.calls.includes('PUT work-report-0.ics'));
    rename(h, id, 'work-report-0', 'v2');
    h.todos.gate.release();
    expect(await running).toEqual([]);

    const first = object(h, REPORT)!;
    expect(first.ics).toContain('SUMMARY:v1');
    expect(rowOf(h, report)?.data.task.title).toBe('v2');
    expect(syncOf(h, report)?.base?.title).toBe('v1');
    expect(syncOf(h, report)?.remote?.etag).toBe(first.etag);
    expect(syncOf(h, report)?.uncertain).toBeUndefined();
    expect(dirty(h, report)).toBe(true);

    const put = jest.spyOn(h.todos, 'updateTodo');
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT work-report-0.ics']);
    expect(put.mock.calls[0][0]).toEqual({ url: REPORT, etag: first.etag });
    expect(object(h, REPORT)?.ics).toContain('SUMMARY:v2');
    expect(dirty(h, report)).toBe(false);
  });

  it('an edit made between the pull and the push is not reverted by the pull\'s data', async () => {
    const h = await harness({ tasks: { Work: ['Report'], Personal: ['Gym'] } });
    await h.pass();
    const id = h.listId('Work');
    const report = idOf(h, id, 'Report');

    // Work is pulled (the cloud's rename taken), then edited while Personal is read.
    h.cloudEdit('Work', 'Report', (ics) => ics.replace('SUMMARY:Report', 'SUMMARY:Report (web)'));
    let reports = 0;
    h.todos.gate.hold((call) => call === 'REPORT' && ++reports === 2);
    const running = h.pass({ full: true });
    await waitFor(() => reports === 2);
    expect(rowOf(h, report)?.data.task.title).toBe('Report (web)');
    h.edit((tx) => void updateTask(tx, id, 'work-report-0', { notes: 'Mine' }));
    h.todos.gate.release();
    expect(await running).toEqual([]);
    expect(serverTask(h, REPORT)).toEqual(expect.objectContaining({ title: 'Report (web)', notes: 'Mine' }));
    expect(rowOf(h, report)?.data.task).toEqual(expect.objectContaining({ title: 'Report (web)', notes: 'Mine' }));
    expect(dirty(h, report)).toBe(false);

    // Edited while its own list is read: merged with the cloud's change, not replaced by it.
    h.cloudEdit('Work', 'Report (web)', (ics) => ics.replace('SUMMARY:Report (web)', 'SUMMARY:Report (web 2)'));
    const reads = () => h.todos.calls.filter((c) => c === 'REPORT').length;
    const readsBefore = reads();
    h.todos.gate.hold((call) => call === 'REPORT');
    const second = h.pass();
    await waitFor(() => reads() === readsBefore + 1);
    h.edit((tx) => void updateTask(tx, id, 'work-report-0', { notes: 'Mine 2' }));
    h.todos.gate.release();
    expect(await second).toEqual([]);
    expect(serverTask(h, REPORT)).toEqual(expect.objectContaining({ title: 'Report (web 2)', notes: 'Mine 2' }));
    expect(rowOf(h, report)?.data.task).toEqual(expect.objectContaining({ title: 'Report (web 2)', notes: 'Mine 2' }));
    expect(conflicts(h)).toEqual([]);
  });
});

describe('a list that leaves the backend during a pass', () => {
  it('Keep on This iPhone chosen while a pass runs: nothing more of the list is sent, and its rows are not linked again', async () => {
    const h = await harness({ tasks: { Work: ['R'], Personal: ['A', 'B'] } });
    expect(await h.pass()).toEqual([]);
    const work = h.listId('Work');
    const personal = h.listId('Personal');
    // A refused change gives Personal a readOnly conflict.
    rename(h, personal, 'personal-a-0', 'A2');
    h.todos.failNext = (call) => (call === 'PUT personal-a-0.ics' ? new HttpError('Forbidden', 403) : false);
    await h.pass();
    const cid = conflicts(h).find((c) => c.kind === 'readOnly')!.id;

    // Keep on This iPhone is chosen while Work's PUT is out, before Personal's changes go.
    rename(h, work, 'work-r-0', 'R2');
    rename(h, personal, 'personal-b-1', 'B2');
    let resolved: Promise<void> | undefined;
    h.todos.beforeRequest = (call) => {
      if (call === 'PUT work-r-0.ics' && !resolved) resolved = h.center.resolve(cid, { kind: 'option', option: 'device' });
    };
    const { calls } = await passCalls(h);
    await resolved;
    expect(writes(calls)).toEqual(['PUT work-r-0.ics']);
    const kept = rowsOf(h, personal);
    expect(kept.map((r) => r.data.task.title).sort()).toEqual(['A2', 'B2']);
    expect(kept.every((r) => r.sync === undefined)).toBe(true);
    h.todos.beforeRequest = undefined;
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
    expect(rowsOf(h, personal).every((r) => r.sync === undefined)).toBe(true);
  });

  it('a write in flight when its list is kept on the device does not link the row again', async () => {
    const h = await harness({ tasks: { Personal: ['A', 'B'] } });
    expect(await h.pass()).toEqual([]);
    const personal = h.listId('Personal');
    rename(h, personal, 'personal-a-0', 'A2');
    h.todos.failNext = (call) => (call === 'PUT personal-a-0.ics' ? new HttpError('Forbidden', 403) : false);
    await h.pass();
    const cid = conflicts(h).find((c) => c.kind === 'readOnly')!.id;

    rename(h, personal, 'personal-b-1', 'B2');
    // The PUT is on its way when Keep on This iPhone is chosen; its answer comes after.
    h.todos.beforeRequest = async (call) => {
      if (call === 'PUT personal-b-1.ics') await h.center.resolve(cid, { kind: 'option', option: 'device' });
    };
    const { calls } = await passCalls(h);
    expect(writes(calls)).toEqual(['PUT personal-b-1.ics']);
    expect(rowsOf(h, personal).map((r) => [r.data.task.title, r.sync])).toEqual(expect.arrayContaining([['A2', undefined], ['B2', undefined]]));
  });
});

describe('412 merges', () => {
  it('merges remote notes with a concurrent rename (#1) and writes onto the fresh ICS with the fresh ETag', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    rename(h, id, 'work-report-0', 'Report v2');
    let raced = false;
    h.todos.failNext = (call) => {
      if (call === 'PUT work-report-0.ics' && !raced) {
        raced = true;
        h.cloudEdit('Work', 'Report', (ics) => ics.replace('SUMMARY:Report', 'SUMMARY:Report\r\nDESCRIPTION:Web\r\nX-WEB-ONLY:kept'));
      }
      return false;
    };
    const put = jest.spyOn(h.todos, 'updateTodo');
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT', 'PUT work-report-0.ics', 'GET', 'PUT work-report-0.ics'], failures: [] });
    h.todos.failNext = undefined;
    const fresh = put.mock.calls[1][0];
    expect(fresh.etag).not.toBe(put.mock.calls[0][0].etag);
    const body = put.mock.calls[1][1];
    expect(body).toContain('X-WEB-ONLY:kept');
    expect(body).toContain('DESCRIPTION:Web');
    expect(body).toContain('SUMMARY:Report v2');
    expect(rowOf(h, report)?.data.task).toEqual(expect.objectContaining({ title: 'Report v2', notes: 'Web' }));
    expect(dirty(h, report)).toBe(false);
    expect(syncOf(h, report)?.remote?.etag).toBe(object(h, REPORT)!.etag);
    expect(h.notices).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('limits consecutive update 412s to MERGE_ROUNDS and keeps the edit', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    rename(h, id, 'work-report-0', 'Oat');
    h.todos.failWhen = (call) => (call === 'PUT work-report-0.ics' ? new PreconditionFailedError(REPORT) : false);
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(calls.filter((c) => c === 'PUT work-report-0.ics')).toHaveLength(MERGE_ROUNDS + 1);
    expect(calls.filter((c) => c === 'GET')).toHaveLength(MERGE_ROUNDS);
    expect(rowOf(h, report)?.data.task.title).toBe('Oat');
    expect(syncOf(h, report)?.attempts).toBeUndefined();
    expect(syncOf(h, report)?.refused).toBeUndefined();
    expect(dirty(h, report)).toBe(true);
    h.todos.failWhen = undefined;
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT work-report-0.ics']);
    expect(object(h, REPORT)?.ics).toContain('SUMMARY:Oat');
  });
});

describe('creates', () => {
  it('a create colliding with another UID\'s file name gets a fresh name once, then waits', async () => {
    const { h, id } = await pulled(['Report']);
    h.todos.seed('mine', todoIcs({ UID: 'other', SUMMARY: 'Other' }), WORK.url);
    await h.pass();
    const mine = newTask(h, id, 'mine', 'Mine');
    const { calls } = await passCalls(h);
    expect(writes(calls)).toEqual(['PUT-new mine', expect.stringMatching(/^PUT-new /)]);
    const href = syncOf(h, mine)?.remote?.href;
    expect(href).not.toBe(`${WORK.url}mine.ics`);
    expect(syncOf(h, mine)?.remote?.etag).toBe(object(h, href!)!.etag);
    expect(serverTask(h, href!)).toEqual(expect.objectContaining({ uid: 'mine', title: 'Mine' }));
    expect(serverTask(h, `${WORK.url}mine.ics`)).toEqual(expect.objectContaining({ uid: 'other', title: 'Other' }));

    // Every name taken: one fresh name this pass, then it waits; other rows still go out.
    const create = h.todos.createTodo.bind(h.todos);
    let n = 0;
    const spy = jest.spyOn(h.todos, 'createTodo').mockImplementation((list, name, ics) => {
      h.todos.seed(name, todoIcs({ UID: `squatter-${++n}`, SUMMARY: 'Squatter' }), list);
      return create(list, name, ics);
    });
    const waits = newTask(h, id, 'waits', 'Waits');
    rename(h, id, 'work-report-0', 'Report v2');
    const second = await passCalls(h);
    expect(writes(second.calls).filter((c) => c.startsWith('PUT-new'))).toHaveLength(2);
    expect(writes(second.calls)).toContain('PUT work-report-0.ics');
    expect(syncOf(h, waits)?.remote?.etag).toBeUndefined();
    expect(h.engine.stalled()).toBe(false);
    spy.mockRestore();
    await h.pass();
    expect(syncOf(h, waits)?.remote?.etag).toBeDefined();
    expect(serverTask(h, syncOf(h, waits)!.remote!.href)).toEqual(expect.objectContaining({ uid: 'waits', title: 'Waits' }));
  });
});

describe('failures', () => {
  it('transient failures count; the fifth refuses the row; offline and 401 never count', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    const slides = idOf(h, id, 'Slides');
    rename(h, id, 'work-report-0', 'Report v2');
    h.todos.failWhen = (call) => (call === 'PUT work-report-0.ics' ? new HttpError('Unavailable', 503) : false);
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await h.pass()).toEqual([]);
      expect(syncOf(h, report)?.attempts).toBe(attempt);
      expect(syncOf(h, report)?.refused).toBeUndefined();
      // A 5xx may have landed: each try's payload stays a candidate a later read can adopt.
      expect(syncOf(h, report)?.uncertain).toHaveLength(attempt);
      expect(h.engine.stalled()).toBe(true);
    }
    expect(await h.pass()).toEqual([]);
    expect(syncOf(h, report)?.refused).toEqual({ message: 'The server refused the request (HTTP 503).', attempts: 5 });
    expect(h.engine.stalled()).toBe(false);
    h.todos.failWhen = undefined;
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(rowOf(h, report)?.data.task.title).toBe('Report v2');

    rename(h, id, 'work-slides-1', 'Slides v2');
    h.todos.failNext = (call) => (call === 'PUT work-slides-1.ics' ? new TypeError('Network request failed') : false);
    expect(await h.pass()).toEqual(['offline']);
    expect(syncOf(h, slides)?.attempts).toBeUndefined();
    expect(syncOf(h, slides)?.uncertain).toEqual([expect.objectContaining({ title: 'Slides v2' })]);
    h.todos.failNext = (call) => (call === 'PUT work-slides-1.ics' ? new HttpError('Unauthorized', 401) : false);
    expect(await h.pass()).toEqual(['auth']);
    expect(syncOf(h, slides)?.attempts).toBeUndefined();
    expect(syncOf(h, slides)?.uncertain).toHaveLength(2);
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT work-slides-1.ics']);
    expect(syncOf(h, slides)?.uncertain).toBeUndefined();
    expect(dirty(h, slides)).toBe(false);
  });

  it('a failed read after a 412 counts an attempt; offline does not', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    rename(h, id, 'work-report-0', 'Report v2');
    h.todos.failWhen = (call) =>
      call === 'PUT work-report-0.ics' ? new PreconditionFailedError(REPORT) : call === 'GET' ? new HttpError('Unavailable', 503) : false;
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT', 'PUT work-report-0.ics', 'GET'], failures: [] });
    expect(syncOf(h, report)?.attempts).toBe(1);
    expect(h.engine.stalled()).toBe(true);
    for (let attempt = 2; attempt <= 5; attempt++) await h.pass();
    expect(syncOf(h, report)?.refused).toEqual({ message: 'The server refused the request (HTTP 503).', attempts: 5 });
    expect(h.engine.stalled()).toBe(false);

    const slides = idOf(h, id, 'Slides');
    rename(h, id, 'work-slides-1', 'Slides v2');
    h.todos.failWhen = (call) =>
      call === 'PUT work-slides-1.ics' ? new PreconditionFailedError(SLIDES) : call === 'GET' ? new TypeError('Network request failed') : false;
    expect(await h.pass()).toEqual(['offline']);
    expect(syncOf(h, slides)?.attempts).toBeUndefined();
  });

  it('a refused update leaves the edit and lets other rows go out', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    rename(h, id, 'work-report-0', 'Report v2');
    rename(h, id, 'work-slides-1', 'Slides v2');
    h.todos.failNext = (call) => (call === 'PUT work-report-0.ics' ? new HttpError('Forbidden', 403) : false);
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    expect(writes(calls).sort()).toEqual(['PUT work-report-0.ics', 'PUT work-slides-1.ics']);
    expect(object(h, SLIDES)?.ics).toContain('SUMMARY:Slides v2');
    expect(rowOf(h, report)?.data.task.title).toBe('Report v2');
    expect(syncOf(h, report)?.refused).toEqual({ message: 'The server refused the request (HTTP 403).', attempts: 1 });
    expect(h.engine.stalled()).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('a refused edit keeps the typed value; Try Again sends it', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    rename(h, id, 'work-report-0', 'Report v2');
    h.todos.failNext = (call) => (call === 'PUT work-report-0.ics' ? new HttpError('Forbidden', 403) : false);
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT work-report-0.ics']);
    expect(rowOf(h, report)?.data.task.title).toBe('Report v2');
    expect(syncOf(h, report)?.base?.title).toBe('Report');
    const readOnly = conflicts(h).find((c) => c.kind === 'readOnly');
    expect(readOnly).toEqual(expect.objectContaining({
      options: [{ id: 'device', label: 'Keep on This iPhone' }, { id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard My Change' }],
      detail: expect.objectContaining({ reason: 'refused', texts: ['Work', 'Report v2'] }),
    }));
    // A full pass reads the list again: the typed title stays, and nothing is sent on its own.
    expect(writes((await passCalls(h, { full: true })).calls)).toEqual([]);
    expect(rowOf(h, report)?.data.task.title).toBe('Report v2');

    await h.center.resolve(readOnly!.id, { kind: 'option', option: 'retry' });
    expect(writes((await passCalls(h)).calls)).toEqual(['PUT work-report-0.ics']);
    expect(serverTask(h, REPORT).title).toBe('Report v2');
    expect(dirty(h, report)).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('Discard My Change rolls a refused edit back', async () => {
    const { h, id } = await pulled();
    const report = idOf(h, id, 'Report');
    rename(h, id, 'work-report-0', 'Report v2');
    h.todos.failNext = (call) => (call === 'PUT work-report-0.ics' ? new HttpError('Forbidden', 403) : false);
    await passCalls(h);
    const readOnly = conflicts(h).find((c) => c.kind === 'readOnly');
    await h.center.resolve(readOnly!.id, { kind: 'option', option: 'discard' });
    expect(rowOf(h, report)?.data.task.title).toBe('Report');
    expect(syncOf(h, report)?.refused).toBeUndefined();
    expect(dirty(h, report)).toBe(false);
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect(serverTask(h, REPORT).title).toBe('Report');
    expect(conflicts(h)).toEqual([]);
  });

  it('children of a refused create wait; children of a refused update do not', async () => {
    const h = await harness();
    h.todos.seed('c', todoIcs({ UID: 'c', SUMMARY: 'Child', 'RELATED-TO;RELTYPE=PARENT': 'p' }), WORK.url);
    h.todos.seed('p', todoIcs({ UID: 'p', SUMMARY: 'Parent' }), WORK.url);
    await h.pass();
    const id = h.listId('Work');
    newTask(h, id, 'np', 'New parent', { sortOrder: 1 });
    const child = newTask(h, id, 'nc', 'New child', { parentUid: 'np' });
    rename(h, id, 'p', 'Parent v2');
    rename(h, id, 'c', 'Child v2');
    h.todos.failWhen = (call) => (call === 'PUT-new np' || call === 'PUT p.ics' ? new HttpError('Forbidden', 403) : false);
    const sent = writes((await passCalls(h)).calls);
    expect(sent.slice(0, 2).sort()).toEqual(['PUT p.ics', 'PUT-new np']);
    expect(sent.slice(2)).toEqual(['PUT c.ics']);
    expect(syncOf(h, child)?.remote).toBeUndefined();
    expect(object(h, `${WORK.url}c.ics`)?.ics).toContain('SUMMARY:Child v2');
    h.todos.failWhen = undefined;
    expect(writes((await passCalls(h)).calls)).toEqual([]);
  });

  it('sends an offline backlog once, parents first', async () => {
    const titles = Array.from({ length: 10 }, (_, i) => `T${i}`);
    const { h, id } = await pulled(titles);
    const uid = (i: number) => `work-t${i}-${i}`;
    h.goOffline();
    // 20 edits: renames (some twice), a completion, two deletes, a new parent with children and a
    // grandchild, and an existing task moved under the new parent.
    for (let i = 0; i < 6; i++) rename(h, id, uid(i), `T${i} edited`);
    rename(h, id, uid(0), 'T0 edited twice');
    rename(h, id, uid(1), 'T1 edited twice');
    h.edit((tx) => void updateTask(tx, id, uid(6), { completed: true }, '2026-12-25T10:00:00.000Z'));
    h.edit((tx) => void deleteTasks(tx, id, [uid(7)], 'user'));
    h.edit((tx) => void deleteTasks(tx, id, [uid(8)], 'user'));
    newTask(h, id, 'nc1', 'New child 1', { parentUid: 'np' });
    newTask(h, id, 'ng', 'New grandchild', { parentUid: 'nc1' });
    newTask(h, id, 'nc2', 'New child 2', { parentUid: 'np' });
    newTask(h, id, 'np', 'New parent');
    newTask(h, id, 'nc3', 'New child 3', { parentUid: 'np' });
    rename(h, id, 'np', 'New parent, renamed');
    h.edit((tx) => {
      const rid = tx.state().index.taskIdByUid.get(id)!.get(uid(9))!;
      const row = tx.get('tasks', rid)!;
      tx.put('tasks', rid, { ...row.data, task: { ...row.data.task, parentUid: 'np' } });
    });
    rename(h, id, 'nc3', 'New child 3, renamed');
    expect(await h.pass()).toEqual(['offline']);
    expect(await h.pass()).toEqual(['offline']);

    h.goOnline();
    const { calls, failures } = await passCalls(h);
    expect(failures).toEqual([]);
    const sent = writes(calls);
    expect(new Set(sent).size).toBe(sent.length);
    expect(sent.slice().sort()).toEqual([
      'DELETE work-t7-7.ics', 'DELETE work-t8-8.ics',
      'PUT work-t0-0.ics', 'PUT work-t1-1.ics', 'PUT work-t2-2.ics', 'PUT work-t3-3.ics', 'PUT work-t4-4.ics',
      'PUT work-t5-5.ics', 'PUT work-t6-6.ics', 'PUT work-t9-9.ics',
      'PUT-new nc1', 'PUT-new nc2', 'PUT-new nc3', 'PUT-new ng', 'PUT-new np',
    ]);
    const at = (call: string) => sent.indexOf(call);
    for (const child of ['PUT-new nc1', 'PUT-new nc2', 'PUT-new nc3', 'PUT work-t9-9.ics']) expect(at(child)).toBeGreaterThan(at('PUT-new np'));
    expect(at('PUT-new ng')).toBeGreaterThan(at('PUT-new nc1'));
    expect(Math.min(at('DELETE work-t7-7.ics'), at('DELETE work-t8-8.ics'))).toBeGreaterThan(Math.max(...sent.filter((c) => c.startsWith('PUT')).map(at)));

    // The server has every local change, and nothing is left to send.
    for (const row of rowsOf(h, id)) {
      expect(dirty(h, row.data.id)).toBe(false);
      const server = serverTask(h, (row.sync as TaskSync).remote!.href);
      expect([server.title, server.parentUid]).toEqual([row.data.task.title, row.data.task.parentUid]);
    }
    expect(rowsOf(h, id)).toHaveLength(13);
    expect(h.task(id, 'New parent, renamed')).toBeDefined();
    expect(writes((await passCalls(h)).calls)).toEqual([]);
    expect((await passCalls(h)).calls).toEqual(['PROPFIND']);
    expect(conflicts(h)).toEqual([]);
  });
});

describe('the step', () => {
  it('runs after the lists step, only for the lists this pass listed', async () => {
    const h = await harness({ tasks: { Work: ['Report'], Personal: ['Gym'] } });
    h.todos.failNext = (call) => call === 'PROPFIND';
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND'], failures: ['error'] });
    expect(h.store.getState().tables.tasks.size).toBe(0);
    expect(await passCalls(h)).toEqual({ calls: ['PROPFIND', 'REPORT', 'REPORT'], failures: [] });
  });

  it('a pass over 20 lists of 50 tasks goes through the task table a bounded number of times, not once per list', async () => {
    const lists = Array.from({ length: 20 }, (_, i) => listEntry(`${HOME}list-${i}/`, `List ${i}`, { color: '#007AFF', order: i }));
    const tasks = Object.fromEntries(lists.map((list) => [list.displayName, Array.from({ length: 50 }, (_, j) => `Task ${j}`)]));
    const h = await harness({ lists, tasks });
    expect(await h.pass()).toEqual([]);
    const rows = h.store.getState().tables.tasks.size;
    expect(rows).toBe(1000);
    const scans = async (full: boolean) => {
      __taskScans.count = 0;
      expect(await h.pass({ full })).toEqual([]);
      return __taskScans.count;
    };
    // An idle pass (nothing to send) and a full one: a few looks at the whole table, none per list.
    expect(await scans(false)).toBeLessThanOrEqual(6 * rows);
    expect(await scans(true)).toBeLessThanOrEqual(6 * rows);
    // One edit in one list: the same bound.
    rename(h, h.listId('List 7'), 'list-7-task-3-3', 'Edited');
    expect(await scans(false)).toBeLessThanOrEqual(8 * rows);
  });
});
