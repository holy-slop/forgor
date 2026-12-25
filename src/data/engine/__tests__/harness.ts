import { parseTodo, type TaskRecord } from '../../../model';
import { createDemoAdapter } from '../../backends/demo';
import { MemoryDeckServer } from '../../deck/memoryServer';
import type { BackendAdapter } from '../../backends/types';
import { slugOf, type ListCollections, type TaskListInfo } from '../../caldav/collections';
import { MemoryListCollections } from '../../demo/collections';
import { errorCategory } from '../../errorText';
import { MemoryTodoStore } from '../../memoryStore';
import { LocalStore } from '../../store/localStore';
import type { Row, Tx } from '../../store/types';
import { ConflictCenter } from '../../sync/conflicts';
import { MemorySyncStore } from '../../sync/store';
import { instrument, listEntry, todoIcs, type CalDavFaults } from '../../__tests__/helpers/caldav';
import { SyncEngine, type EngineOptions } from '../engine';
import type { TaskSync } from '../types';

/** Where the memory list server makes lists. */
export const HOME = 'memory://demo/';
/** The demo adapter's id: `sync.backend` of the rows it syncs. */
export const BACKEND = 'demo';
export const WORK = listEntry(`${HOME}work/`, 'Work', { color: '#007AFF', order: 1 });
export const PERSONAL = listEntry(`${HOME}personal/`, 'Personal', { color: '#34C759', order: 2 });

export interface Harness {
  records: MemorySyncStore;
  store: LocalStore;
  center: ConflictCenter;
  engine: SyncEngine;
  lists: MemoryListCollections;
  todos: MemoryTodoStore & CalDavFaults;
  notices: { listId: string; message: string }[];
  /** The lists `onListRemoved` was called for, in order. */
  removed: string[];
  /** The reported step failures, as categories. */
  pass(options?: { full?: boolean }): Promise<string[]>;
  /** New store, center, adapter and engine over the same records and servers (after the store has written). */
  restart(): Promise<void>;
  /** The local id of the list with that name (tombstones included). */
  listId(name: string): string;
  /** Raw row, tombstones included. */
  task(listId: string, title: string): Row<TaskRecord>;
  /** A user transaction. */
  edit(fn: (tx: Tx) => void): void;
  cloudTask(listName: string, title: string): { url: string; ics: string } | undefined;
  /** Another client, via the memory store. */
  cloudEdit(listName: string, title: string, change: (ics: string) => string): void;
  goOffline(): void;
  goOnline(): void;
}

const collectionOf = (url: string) => url.slice(0, url.lastIndexOf('/') + 1);
const uidFor = (list: string, title: string, i: number) =>
  `${slugOf(list)}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${i}`;

/**
 * The list server as the adapter reaches it: each call goes into the todo store's `calls` log
 * ("PROPFIND", "MKCALENDAR <slug>", "PROPPATCH <slug> <props>", "DELETE <slug>/") and through its
 * fault hooks (`failNext`, `failWhen`, `failAfter`, `gate`), and listings carry the todo store's
 * ctags as change tokens. `lists` itself stays the raw server: tests act as another client on it.
 */
function loggedLists(lists: MemoryListCollections, todos: MemoryTodoStore & CalDavFaults, names: Map<string, string>): ListCollections {
  const send = async <T>(call: string, request: () => Promise<T>): Promise<T> => {
    todos.calls.push(call);
    if (todos.network && !todos.network.online) throw new TypeError('Network request failed');
    await todos.beforeRequest?.(call);
    const result = await request();
    await todos.afterRequest?.(call);
    return result;
  };
  const tagged = (info: TaskListInfo): TaskListInfo => {
    names.set(info.url, info.displayName);
    const ctag = todos.ctag(info.url);
    return ctag === undefined ? info : { ...info, ctag };
  };
  return {
    listTaskLists: () => send('PROPFIND', async () => (await lists.listTaskLists()).map(tagged)),
    createList: (input, slug) => send(`MKCALENDAR ${slug}`, async () => tagged(await lists.createList(input, slug))),
    updateList: (url, patch) =>
      send(`PROPPATCH ${slugOf(url)} ${Object.keys(patch).join(',')}`, async () => tagged(await lists.updateList(url, patch))),
    deleteList: (url) => send(`DELETE ${slugOf(url)}/`, () => lists.deleteList(url)),
  };
}

/**
 * The sync engine over the demo adapter, a `LocalStore` and a `ConflictCenter` on one memory record
 * store, with the memory servers behind it. `seed.lists` are the server's lists (Work and Personal
 * by default); `seed.tasks` maps a list's name to the titles of tasks the server has in it.
 */
export async function harness(seed: { lists?: TaskListInfo[]; tasks?: Record<string, string[]> } = {}): Promise<Harness> {
  const infos = seed.lists ?? [WORK, PERSONAL];
  const names = new Map(infos.map((info) => [info.url, info.displayName]));
  const todos = instrument(new MemoryTodoStore(infos[0]?.url ?? WORK.url, infos.slice(1).map((info) => info.url)));
  const lists = new MemoryListCollections(infos, (url) => todos.addList(url));
  const network = { online: true };
  todos.network = network;
  lists.network = network;
  for (const [name, titles] of Object.entries(seed.tasks ?? {})) {
    const list = infos.find((info) => info.displayName === name);
    if (!list) throw new Error(`No seeded list named ${name}`);
    titles.forEach((title, i) => {
      const uid = uidFor(list.url, title, i);
      todos.seed(uid, todoIcs({ UID: uid, SUMMARY: title, DTSTAMP: '20261201T090000Z' }), list.url);
    });
  }
  const records = new MemorySyncStore();
  const now = () => new Date('2026-12-25T10:00:00.000Z');
  const notices: Harness['notices'] = [];
  const removed: string[] = [];

  async function boot() {
    const store = new LocalStore(records);
    await store.hydrate();
    const center = new ConflictCenter(records, now);
    await center.hydrate();
    const adapter = createDemoAdapter({ lists: loggedLists(lists, todos, names), todos });
    const engine = new SyncEngine({
      store, adapter, center, now,
      onNotice: (listId, message) => void notices.push({ listId, message }),
      onListRemoved: (listId) => void removed.push(listId),
    });
    engine.attach();
    return { store, center, engine };
  }

  const urlOf = (listName: string) => [...names].find(([, name]) => name === listName)?.[0];

  const h: Harness = {
    records, lists, todos, notices, removed,
    ...(await boot()),

    async pass(options = {}) {
      const failures: string[] = [];
      await h.engine.run({ full: options.full ?? false, edit: false }, (_step, error) => void failures.push(errorCategory(error)));
      return failures;
    },

    async restart() {
      await h.store.persisted();
      h.engine.dispose();
      h.store.dispose();
      Object.assign(h, await boot());
    },

    listId(name) {
      const found = [...h.store.getState().tables.lists].find(([, row]) => row.data.name === name);
      if (!found) throw new Error(`No list named ${name}`);
      return found[0];
    },

    task(listId, title) {
      const found = [...h.store.getState().tables.tasks.values()].find((row) => row.data.listId === listId && row.data.task.title === title);
      if (!found) throw new Error(`No task ${title} in ${listId}`);
      return found;
    },

    edit(fn) {
      h.store.transact(fn);
    },

    cloudTask(listName, title) {
      const list = urlOf(listName);
      for (const [url, obj] of todos.objects) {
        if (collectionOf(url) === list && parseTodo(obj.ics)?.task.title === title) return { url, ics: obj.ics };
      }
      return undefined;
    },

    cloudEdit(listName, title, change) {
      const found = h.cloudTask(listName, title);
      if (!found) throw new Error(`No cloud task ${title} in ${listName}`);
      todos.tamper(found.url, change);
    },

    goOffline() {
      network.online = false;
    },

    goOnline() {
      network.online = true;
    },
  };
  return h;
}

/**
 * Rows for the server's tasks of a list, as the engine's tasks step makes them (`sync` with the
 * object's address, etag and parsed task as base, `origin` its ICS). Objects a row already has
 * are skipped, so it is harmless once the engine pulls tasks itself.
 */
export function pullTasks(h: Harness, listName: string): void {
  const listId = h.listId(listName);
  const href = (h.store.getState().tables.lists.get(listId)?.sync?.remote as { href: string }).href;
  const known = new Set([...h.store.getState().tables.tasks.values()].map((row) => (row.sync as TaskSync | undefined)?.remote?.href));
  h.store.transact((tx) => {
    for (const [url, obj] of h.todos.objects) {
      if (collectionOf(url) !== href || known.has(url)) continue;
      const task = parseTodo(obj.ics)!.task;
      const id = tx.newId();
      const sync: TaskSync = { backend: BACKEND, remote: { list: href, href: url, etag: obj.etag }, base: task };
      tx.putRow('tasks', id, { data: { id, listId, task }, sync, origin: { ics: obj.ics } });
    }
  }, { source: 'sync' });
}

/** A backend with boards only. */
export function boardsOnlyAdapter(): BackendAdapter {
  return { ...createDemoAdapter({ deck: new MemoryDeckServer() }), id: 'boards-only', label: 'Boards Only' };
}

/** Another engine over the harness's store and center (e.g. with a fake adapter). */
export function engineFor(h: Harness, adapter: BackendAdapter, options: Partial<EngineOptions> = {}): SyncEngine {
  return new SyncEngine({ store: h.store, center: h.center, adapter, ...options });
}
