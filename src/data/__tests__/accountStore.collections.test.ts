import { createTodoIcs, type Task } from '../../model';
import { AccountStore } from '../accountStore';
import { MemoryListCollections } from '../demo/collections';
import { HttpError } from '../errors';
import { LocalMeta, MemoryKeyValueStore } from '../local';
import { slugOf } from '../caldav/collections';
import { MemoryTodoStore } from '../memoryStore';
import { ConflictCenter, conflictId, type Conflict } from '../sync/conflicts';
import { MemorySyncStore } from '../sync/store';
import { keptKey, taskKey, taskPrefix } from '../taskRecords';
import { instrument } from './helpers/caldav';

/**
 * C4: the account store keeps its task lists through the CollectionController: lists created
 * offline hold their tasks until they exist, a taken slug moves the list's tasks to its new URL,
 * and a list that is deleted or discarded leaves no records or conflicts behind.
 */

const SEEDED = new Date('2026-12-15T11:00:00Z');
const NOW = new Date('2026-12-15T12:00:00Z');
const WORK = 'memory://demo/work/';
const HOME = 'memory://demo/home/';
const COLLECTIONS = { kind: 'collections' } as const;
const OFFLINE = () => new TypeError('Network request failed');
const rows = (records: MemorySyncStore) => (records as unknown as { rows: Map<string, string> }).rows;

function t(uid: string, extra: Partial<Task> = {}): Task {
  return { uid, title: uid, tags: [], completed: false, sortOrder: 1, ...extra };
}

/** A demo calendar home whose requests can fail like a lost network; listings carry the tasks' ctags. */
class Lists extends MemoryListCollections {
  offline = false;
  refuseCreate?: number;
  ctags?: (url: string) => string | undefined;
  private gate() {
    if (this.offline) throw OFFLINE();
  }
  override async listTaskLists() {
    this.gate();
    return (await super.listTaskLists()).map((l) => ({ ...l, ctag: this.ctags?.(l.url) }));
  }
  override async createList(...args: Parameters<MemoryListCollections['createList']>) {
    this.gate();
    if (this.refuseCreate) {
      const status = this.refuseCreate;
      this.refuseCreate = undefined;
      throw new HttpError('taken', status);
    }
    return super.createList(...args);
  }
  override async updateList(...args: Parameters<MemoryListCollections['updateList']>) {
    this.gate();
    return super.updateList(...args);
  }
  override async deleteList(url: string) {
    this.gate();
    return super.deleteList(url);
  }
}

const seedLists = () => [
  { url: WORK, displayName: 'Work', readOnly: false, order: 1 }, { url: HOME, displayName: 'Home', readOnly: false, order: 2 },
];

function setup() {
  const todos = instrument(new MemoryTodoStore(WORK, [HOME]));
  todos.seed('report', createTodoIcs(t('report', { title: 'Report' }), SEEDED), WORK);
  todos.seed('milk', createTodoIcs(t('milk', { title: 'Milk' }), SEEDED), HOME);
  const lists = new Lists(seedLists(), (url) => todos.addList(url));
  lists.ctags = (url) => todos.ctag(url);
  const records = new MemorySyncStore();
  const conflicts = new ConflictCenter(new MemorySyncStore());
  const local = new MemoryKeyValueStore();
  const store = new AccountStore({ todos, lists, local, records, conflicts, now: () => NOW });
  const conflict = async (url: string, kind: Conflict['kind']) => {
    await store.collections.settled();
    return conflicts.getSnapshot().conflicts.find((c) => c.id === conflictId(COLLECTIONS, url, kind));
  };
  return { todos, lists, records, conflicts, local, store, conflict };
}

it('a list created offline holds its tasks until it exists, then sends them', async () => {
  const { todos, lists, store } = setup();
  await store.refresh();
  lists.offline = true;
  const url = store.collections.create({ displayName: 'Trip', color: '#34C759' });
  todos.addList(url); // the task store would take writes: only the gate holds them
  expect(store.isBrowseable(url)).toBe(true);
  const trip = store.controllerFor(url);
  trip.dispatch({ type: 'setTasks', tasks: { pass: t('pass', { title: 'Passport' }) } });
  await store.flush();
  await store.refresh();
  expect(todos.calls.filter((c) => c.startsWith('PUT'))).toEqual([]);
  expect(store.getSnapshot().pending).toBe(2); // the list and its task
  expect(store.getSnapshot().tasks.map((x) => x.task.title)).toContain('Passport');

  lists.offline = false;
  await store.sync();
  expect(todos.calls.filter((c) => c.startsWith('PUT'))).toEqual(['PUT-new pass']);
  expect(todos.icsOf('pass', url)).toContain('SUMMARY:Passport');
  expect(store.getSnapshot().pending).toBe(0);
});

it('a taken slug moves the new list, its task records and its local data to the URL it got', async () => {
  const { todos, lists, records, local, store } = setup();
  await store.refresh();
  lists.offline = true;
  const url = store.collections.create({ displayName: 'Trip', color: '#34C759' });
  const meta = new LocalMeta(local);
  await meta.setIcon(url, 'airplane');
  await meta.setGroups([{ id: 'g', name: 'Travel', listUrls: [url] }]);
  store.controllerFor(url).dispatch({ type: 'setTasks', tasks: { pass: t('pass', { title: 'Passport' }) } });
  await store.flush();
  await store.controllerFor(url).persisted();
  expect(rows(records).has(taskKey(url, 'pass'))).toBe(true);
  // An open editor's typed title is kept for Copy (the editor at the old URL ends).
  const retired = jest.fn();
  store.controllerFor(url).watchInput(() => ({ pass: 'Passport and visa' }), retired);

  lists.offline = false;
  lists.refuseCreate = 409;
  await store.sync();
  const moved = store.getSnapshot().lists.find((l) => l.displayName === 'Trip')!.url;
  expect(moved).not.toBe(url);
  expect(store.controllerFor(url)).toBe(store.controllerFor(moved)); // the old URL leads there
  expect(todos.icsOf('pass', moved)).toContain('SUMMARY:Passport');
  expect(await records.scan(taskPrefix(url))).toEqual([]);
  expect(await meta.getIcon(moved)).toBe('airplane');
  expect(await meta.getGroups()).toEqual([{ id: 'g', name: 'Travel', listUrls: [moved] }]);
  expect(retired).toHaveBeenCalled();
  expect(store.controllerFor(moved).getSnapshot().kept).toMatchObject([{ uid: 'pass', listUrl: moved, title: 'Passport and visa' }]);
  expect(store.getSnapshot().pending).toBe(1); // the kept title
});

it('a remap makes Home re-read its groups; the other client\'s list at the taken URL is that URL\'s list', async () => {
  const { lists, store, todos } = setup();
  await store.refresh();
  lists.offline = true;
  const url = store.collections.create({ displayName: 'Trip', color: '#34C759' });
  store.controllerFor(url).dispatch({ type: 'setTasks', tasks: { pass: t('pass', { title: 'Passport' }) } });
  await store.flush();
  const revision = store.getSnapshot().groupsRevision;
  lists.offline = false;
  lists.refuseCreate = 409;
  await store.sync();
  const moved = store.collections.current(url);
  expect(moved).not.toBe(url);
  expect(store.getSnapshot().groupsRevision).toBeGreaterThan(revision);

  // Another client made the list at the taken URL.
  await lists.createList({ displayName: 'Someone else', color: '#FF9500' }, slugOf(url));
  todos.seed('theirs', createTodoIcs(t('theirs', { title: 'Their task' }), SEEDED), url);
  await store.refresh();
  expect(store.controllerFor(url)).not.toBe(store.controllerFor(moved));
  expect(store.task(url, 'theirs')?.title).toBe('Their task');
  expect(store.task(moved, 'pass')?.title).toBe('Passport');
  store.collections.update(url, { displayName: 'Theirs, renamed' });
  await store.flush();
  const names = Object.fromEntries((await lists.listTaskLists()).map((l) => [l.url, l.displayName]));
  expect(names[url]).toBe('Theirs, renamed');
  expect(names[moved]).toBe('Trip');
});

it('while its tasks move to the URL it got, the old URL leads to the retiring controller (no new one)', async () => {
  const { lists, store } = setup();
  await store.refresh();
  lists.offline = true;
  const url = store.collections.create({ displayName: 'Trip', color: '#34C759' });
  const old = store.controllerFor(url);
  old.dispatch({ type: 'setTasks', tasks: { pass: t('pass', { title: 'Passport' }) } });
  await store.flush();
  const during: { controller?: unknown; accepted?: boolean } = {};
  const rename = LocalMeta.prototype.renameList;
  jest.spyOn(LocalMeta.prototype, 'renameList').mockImplementation(async function (this: LocalMeta, from, to) {
    during.controller = store.controllerFor(url);
    during.accepted = store.dispatch(url, { type: 'rename', uid: 'pass', title: 'Lost' });
    return rename.call(this, from, to);
  });
  lists.offline = false;
  lists.refuseCreate = 409;
  await store.sync();
  const moved = store.collections.current(url);
  expect(moved).not.toBe(url);
  expect(during.controller).toBe(old);
  expect(during.accepted).toBe(false);
  expect((store as unknown as { entries: Map<string, unknown> }).entries.has(url)).toBe(false);
  expect(store.controllerFor(url)).toBe(store.controllerFor(moved));
  expect(store.task(moved, 'pass')?.title).toBe('Passport');
  jest.restoreAllMocks();
});

it('a deleted list leaves no task records or list conflicts behind', async () => {
  const { todos, conflicts, records, store } = setup();
  await store.refresh();
  await store.controllerFor(WORK).persisted();
  await conflicts.record({
    id: conflictId({ kind: 'list', url: WORK }, 'report', 'editedDeleted'), owner: { kind: 'list', url: WORK },
    object: { type: 'task', key: 'report', title: 'Report', where: 'Work' }, kind: 'editedDeleted', options: [],
  });
  rows(records).set(keptKey(WORK, 9), '{nope');
  expect(rows(records).has(taskKey(WORK, 'report'))).toBe(true);
  store.collections.remove(WORK);
  expect(store.isBrowseable(WORK)).toBe(false);
  await store.flush();
  await store.collections.settled();
  expect(todos.calls).not.toContain('PUT report.ics');
  expect([...rows(records).keys()].filter((k) => k.includes(encodeURIComponent(WORK)))).toEqual([]);
  expect(conflicts.getSnapshot().conflicts).toEqual([]);
});

it('#29: a delete after the cloud added a task to the list asks first (containerDeleteChanged)', async () => {
  const { todos, store, conflict, lists } = setup();
  await store.refresh();
  todos.seed('new', createTodoIcs(t('new', { title: 'Added elsewhere' }), SEEDED), WORK);
  store.collections.remove(WORK);
  await store.flush();
  expect(await conflict(WORK, 'containerDeleteChanged')).toBeDefined();
  expect((await lists.listTaskLists()).map((l) => l.url)).toContain(WORK);
  await store.conflicts.resolve(conflictId(COLLECTIONS, WORK, 'containerDeleteChanged'), { kind: 'option', option: 'keep' });
  await store.sync();
  expect(store.isBrowseable(WORK)).toBe(true);
  expect(store.getSnapshot().tasks.map((x) => x.task.title)).toContain('Added elsewhere');
});

it('#29 Keep List keeps the list\'s icon, preferences and group; a confirmed delete removes them', async () => {
  const { todos, store, local } = setup();
  const meta = new LocalMeta(local);
  await store.refresh();
  await meta.setIcon(WORK, 'briefcase');
  await meta.setListPrefs(WORK, { sort: 'due', showCompleted: true });
  await meta.setGroups([{ id: 'g', name: 'Jobs', listUrls: [WORK, HOME] }]);
  todos.seed('new', createTodoIcs(t('new', { title: 'Added elsewhere' }), SEEDED), WORK);
  store.collections.remove(WORK);
  await store.flush();
  await store.collections.settled();
  await store.conflicts.resolve(conflictId(COLLECTIONS, WORK, 'containerDeleteChanged'), { kind: 'option', option: 'keep' });
  await store.sync();
  expect(store.isBrowseable(WORK)).toBe(true);
  expect(await meta.getIcon(WORK)).toBe('briefcase');
  expect(await meta.getListPrefs(WORK)).toEqual({ sort: 'due', showCompleted: true });
  expect(await meta.getGroups()).toEqual([{ id: 'g', name: 'Jobs', listUrls: [WORK, HOME] }]);

  // Its tasks are known now: the delete goes out.
  store.collections.remove(WORK);
  await store.flush();
  await store.collections.settled();
  expect(store.isBrowseable(WORK)).toBe(false);
  expect(await meta.getIcon(WORK)).toBeNull();
  expect(await meta.getListPrefs(WORK)).toBeNull();
  expect(await meta.getGroups()).toEqual([{ id: 'g', name: 'Jobs', listUrls: [HOME] }]);
});

it('a delete queued offline goes out after a restart, with no conflict when the cloud is unchanged', async () => {
  const { todos, lists, records, conflicts, store } = setup();
  await store.refresh();
  await store.controllerFor(WORK).persisted();
  lists.offline = true;
  store.collections.remove(WORK);
  await store.flush();
  await store.collections.settled();
  store.dispose();

  // Restart with the same records.
  const cloud = new Lists(seedLists());
  cloud.ctags = (url) => todos.ctag(url);
  const again = new AccountStore({ todos, lists: cloud, local: new MemoryKeyValueStore(), records, conflicts, now: () => NOW });
  await again.refresh();
  await again.flush();
  await again.collections.settled();
  expect((await cloud.listTaskLists()).map((l) => l.url)).toEqual([HOME]); // the DELETE went out
  expect(conflicts.getSnapshot().conflicts).toEqual([]);
  expect(again.isBrowseable(WORK)).toBe(false);
  again.dispose();
});

it('a delete queued offline still asks after a restart when the cloud added a task (#29)', async () => {
  const { todos, lists, records, conflicts, store } = setup();
  await store.refresh();
  await store.controllerFor(WORK).persisted();
  lists.offline = true;
  store.collections.remove(WORK);
  await store.flush();
  await store.collections.settled();
  store.dispose();
  todos.seed('new', createTodoIcs(t('new', { title: 'Added elsewhere' }), SEEDED), WORK);

  const cloud = new Lists(seedLists());
  cloud.ctags = (url) => todos.ctag(url);
  const again = new AccountStore({ todos, lists: cloud, local: new MemoryKeyValueStore(), records, conflicts, now: () => NOW });
  await again.refresh();
  await again.flush();
  await again.collections.settled();
  expect(conflicts.has(conflictId(COLLECTIONS, WORK, 'containerDeleteChanged'))).toBe(true);
  expect((await cloud.listTaskLists()).map((l) => l.url)).toContain(WORK);
  again.dispose();
});

it('a list whose last read failed is checked before its DELETE: tasks added in the cloud hold it (#29)', async () => {
  const { todos, store, conflict, lists } = setup();
  await store.refresh();
  todos.seed('new', createTodoIcs(t('new', { title: 'Added elsewhere' }), SEEDED), WORK);
  todos.failWhen = (call) => call === 'REPORT' && new HttpError('busy', 503);
  await store.refresh(); // the listing shows the new ctag; the tasks at it never loaded
  todos.failWhen = undefined;
  store.collections.remove(WORK);
  await store.flush();
  expect(await conflict(WORK, 'containerDeleteChanged')).toBeDefined();
  expect((await lists.listTaskLists()).map((l) => l.url)).toContain(WORK);
});

it('a list read in full at the listed ctag is deleted without reading its tasks again', async () => {
  const { todos, store, lists } = setup();
  await store.refresh();
  todos.calls.length = 0;
  store.collections.remove(WORK);
  await store.flush();
  expect(todos.calls).not.toContain('REPORT');
  expect((await lists.listTaskLists()).map((l) => l.url)).toEqual([HOME]);
});

it('a delete with no cloud changes since the last read goes out', async () => {
  const { store, lists } = setup();
  await store.refresh();
  store.controllerFor(WORK).dispatch({ type: 'rename', uid: 'report', title: 'Report 2' });
  await store.flush(); // our own write changes the ctag: the tasks are compared instead
  store.collections.remove(WORK);
  await store.flush();
  expect((await lists.listTaskLists()).map((l) => l.url)).toEqual([HOME]);
});

it('unreadable task records are offered for Discard (readOnly), which deletes them and resumes sending', async () => {
  const { todos, records, store, conflicts } = setup();
  await store.refresh();
  await store.controllerFor(WORK).persisted();
  rows(records).set(taskKey(WORK, 'report'), '{nope');

  // Restart.
  const again = new AccountStore({ todos, lists: new Lists([
    { url: WORK, displayName: 'Work', readOnly: false, order: 1 }, { url: HOME, displayName: 'Home', readOnly: false, order: 2 },
  ]), local: new MemoryKeyValueStore(), records, conflicts, now: () => NOW });
  await again.collections.hydrate();
  await again.refresh();
  await again.collections.settled();
  const id = conflictId(COLLECTIONS, WORK, 'readOnly');
  expect(conflicts.getSnapshot().conflicts.find((c) => c.id === id)?.options).toEqual([{ id: 'discard', label: 'Discard' }]);
  await conflicts.resolve(id, { kind: 'option', option: 'discard' });
  await again.sync();
  expect(again.controllerFor(WORK).unreadableRecords()).toBe(0);
  expect(again.task(WORK, 'report')?.title).toBe('Report');
  await again.collections.settled();
  expect(conflicts.has(id)).toBe(false);
});
