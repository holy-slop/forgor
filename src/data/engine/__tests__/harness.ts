import { parseTodo, type Board, type Card, type TaskRecord } from '../../../model';
import { createDemoAdapter } from '../../backends/demo';
import { createBoardsBackend } from '../../backends/nextcloud/boards';
import { DeckClient } from '../../deck/client';
import { MemoryDeckServer } from '../../deck/memoryServer';
import type { DeckRequest, DeckTransport } from '../../deck/transport';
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
import type { BoardSync, CardSync, ColumnSync, CommentSync, LabelSync, TaskSync } from '../types';

/** Where the memory list server makes lists. */
export const HOME = 'memory://demo/';
/** The demo adapter's id: `sync.backend` of the rows it syncs. */
export const BACKEND = 'demo';
/** Lists as the app and the Tasks web app make them: for reminders only, so a delete needs no check for events. */
export const WORK = listEntry(`${HOME}work/`, 'Work', { color: '#007AFF', order: 1, components: ['VTODO'] });
export const PERSONAL = listEntry(`${HOME}personal/`, 'Personal', { color: '#34C759', order: 2, components: ['VTODO'] });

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
  /** The memory Deck server (the adapter's boards part when the harness has `deck`). */
  deck: MemoryDeckServer;
  /** Another client on the Deck server (the Deck web UI): unlogged, never offline. */
  deckCloud: DeckClient;
  /** Faults of the device's Deck requests: an error thrown instead of serving it (`before`) or instead of its answer (`after`). */
  deckFaults: { before?: (req: DeckRequest) => Error | undefined; after?: (req: DeckRequest) => Error | undefined };
  /** The boards `onBoardRemoved` was called for, in order. */
  removedBoards: string[];
  /** The reported step failures, as categories. */
  pass(options?: { full?: boolean }): Promise<string[]>;
  /** New store, center, adapter and engine over the same records and servers (after the store has written). */
  restart(): Promise<void>;
  /** The local id of the list with that name (tombstones included). */
  listId(name: string): string;
  /** The local id of the board with that title (tombstones included). */
  boardId(title: string): string;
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
 * ("PROPFIND", "MKCALENDAR <slug>", "PROPPATCH <slug> <props>", "DELETE <slug>/", "REPORT-other <slug>/") and through its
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
    holdsOther: (url) => send(`REPORT-other ${slugOf(url)}/`, () => lists.holdsOther(url)),
  };
}

/**
 * The sync engine over the demo adapter, a `LocalStore` and a `ConflictCenter` on one memory record
 * store, with the memory servers behind it. `seed.lists` are the server's lists (Work and Personal
 * by default); `seed.tasks` maps a list's name to the titles of tasks the server has in it.
 * `seed.deck`: the adapter has a boards part too, over `h.deck` (empty: tests seed it).
 * `seed.now`: the device's clock, which stands still by default.
 */
export async function harness(seed: { lists?: TaskListInfo[]; tasks?: Record<string, string[]>; deck?: boolean; now?: () => Date } = {}): Promise<Harness> {
  const infos = seed.lists ?? [WORK, PERSONAL];
  const names = new Map(infos.map((info) => [info.url, info.displayName]));
  const todos = instrument(new MemoryTodoStore(infos[0]?.url ?? WORK.url, infos.slice(1).map((info) => info.url)));
  const lists = new MemoryListCollections(infos, (url) => todos.addList(url), (url) => todos.removeList(url));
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
  const now = seed.now ?? (() => new Date('2026-12-25T10:00:00.000Z'));
  const notices: Harness['notices'] = [];
  const removed: string[] = [];
  const removedBoards: string[] = [];
  const deck = new MemoryDeckServer({ now, network });
  const deckFaults: Harness['deckFaults'] = {};
  const deckTransport: DeckTransport = async (req) => {
    const before = deckFaults.before?.(req);
    if (before) {
      deck.calls.push(`${req.method} ${req.api === 'ocs' ? 'ocs:' : ''}${req.path}`);
      throw before;
    }
    const answer = await deck.transport(req);
    const after = deckFaults.after?.(req);
    if (after) throw after;
    return answer;
  };

  async function boot() {
    const store = new LocalStore(records);
    await store.hydrate();
    const center = new ConflictCenter(records, now);
    await center.hydrate();
    const listsOnly = createDemoAdapter({ lists: loggedLists(lists, todos, names), todos });
    const adapter: BackendAdapter = seed.deck ? { ...listsOnly, boards: createBoardsBackend(new DeckClient(deckTransport, { now })) } : listsOnly;
    const engine = new SyncEngine({
      store, adapter, center, now,
      onNotice: (listId, message) => void notices.push({ listId, message }),
      onListRemoved: (listId) => void removed.push(listId),
      onBoardRemoved: (boardId) => void removedBoards.push(boardId),
    });
    engine.attach();
    return { store, center, engine };
  }

  const urlOf = (listName: string) => [...names].find(([, name]) => name === listName)?.[0];

  const h: Harness = {
    records, lists, todos, notices, removed, deck, deckFaults, removedBoards,
    deckCloud: new DeckClient(async (req) => deck.serve(req), { now }),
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

    boardId(title) {
      const found = [...h.store.getState().tables.boards].find(([, row]) => row.data.title === title);
      if (!found) throw new Error(`No board named ${title}`);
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

/**
 * Rows for the server's columns, tags, cards and comments of a board, as the engine's cards step
 * makes them (`sync` with the server id and the server's values as base, `origin` the item as the
 * server gave it). Items a row already has are skipped, so it is harmless once the engine pulls
 * board contents itself.
 */
export async function pullBoard(h: Harness, title: string): Promise<void> {
  const boardId = h.boardId(title);
  const remote = (h.store.getState().tables.boards.get(boardId)?.sync as BoardSync).remote!.id;
  const stacks = await h.deckCloud.listStacks(remote);
  const board = await h.deckCloud.getBoard(remote);
  const comments = new Map<number, Awaited<ReturnType<DeckClient['listComments']>>>();
  for (const stack of stacks) {
    for (const card of stack.cards) comments.set(card.id, await h.deckCloud.listComments({ boardId: remote, stackId: stack.id, cardId: card.id }));
  }
  h.store.transact((tx) => {
    const rowOf = (table: 'columns' | 'labels' | 'cards' | 'comments', remoteId: number) =>
      [...tx.state().tables[table]].find(([, row]) => (row.sync?.remote as { id?: number } | undefined)?.id === remoteId)?.[0];
    const labelIds = new Map<number, string>();
    for (const label of board.labels) {
      let id = rowOf('labels', label.id);
      if (!id) {
        id = tx.newId();
        const sync: LabelSync = { backend: BACKEND, remote: { id: label.id }, base: { title: label.title, color: label.color } };
        tx.putRow('labels', id, { data: { id, boardId, title: label.title, color: label.color }, sync, origin: label });
      }
      labelIds.set(label.id, id);
    }
    for (const stack of stacks) {
      let columnId = rowOf('columns', stack.id);
      if (!columnId) {
        columnId = tx.newId();
        const sync: ColumnSync = { backend: BACKEND, remote: { id: stack.id }, base: { title: stack.title, order: stack.order } };
        tx.putRow('columns', columnId, { data: { id: columnId, boardId, title: stack.title, order: stack.order, isDoneColumn: !!stack.isDoneColumn }, sync, origin: stack });
      }
      for (const card of stack.cards) {
        let cardId = rowOf('cards', card.id);
        if (!cardId) {
          cardId = tx.newId();
          const data: Card = {
            id: cardId, boardId, columnId, title: card.title, description: card.description, order: card.order, due: null, done: card.done,
            archived: card.archived, labelIds: card.labels.map((l) => labelIds.get(l.id)!), createdAt: '2026-12-01T09:00:00.000Z',
          };
          const { id: _id, boardId: _board, createdAt: _created, ...base } = data;
          const sync: CardSync = { backend: BACKEND, remote: { id: card.id, column: stack.id }, base };
          tx.putRow('cards', cardId, { data, sync, origin: card });
        }
        for (const comment of comments.get(card.id) ?? []) {
          if (rowOf('comments', comment.id)) continue;
          const id = tx.newId();
          const sync: CommentSync = { backend: BACKEND, remote: { id: comment.id }, base: { message: comment.message } };
          tx.putRow('comments', id, {
            data: { id, cardId, message: comment.message, author: comment.authorDisplayName, createdAt: comment.created, mine: comment.isOwn ?? false },
            sync, origin: comment,
          });
        }
      }
    }
  }, { source: 'sync' });
}

/** The board row (tombstones included). */
export function boardRow(h: Harness, id: string): { data: Board; sync?: BoardSync } | undefined {
  return h.store.getState().tables.boards.get(id) as { data: Board; sync?: BoardSync } | undefined;
}

/** A backend with boards only. */
export function boardsOnlyAdapter(): BackendAdapter {
  return { ...createDemoAdapter({ deck: new MemoryDeckServer() }), id: 'boards-only', label: 'Boards Only' };
}

/** Another engine over the harness's store and center (e.g. with a fake adapter). */
export function engineFor(h: Harness, adapter: BackendAdapter, options: Partial<EngineOptions> = {}): SyncEngine {
  return new SyncEngine({ store: h.store, center: h.center, adapter, ...options });
}
