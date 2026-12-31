import type { ListCollections, TaskListInfo } from '../caldav/collections';
import type { TodoStore } from '../caldav/objects';
import { DeckClient } from '../deck/client';
import type { MemoryDeckServer } from '../deck/memoryServer';
import type { MemoryTodoStore } from '../memoryStore';
import { createBoardsBackend } from './nextcloud/boards';
import { createListsBackend } from './nextcloud/lists';
import type { BackendAdapter } from './types';

/** Where `MemoryListCollections` makes new lists. */
const DEMO_HOME = 'memory://demo/';

/** The list server answering with the todo store's ctags, as Nextcloud does: a pass skips unchanged lists. */
function withCtags(lists: ListCollections, todos: MemoryTodoStore): ListCollections {
  const tagged = (info: TaskListInfo): TaskListInfo => {
    const ctag = todos.ctag(info.url);
    return ctag === undefined ? info : { ...info, ctag };
  };
  return {
    listTaskLists: async () => (await lists.listTaskLists()).map(tagged),
    createList: async (input, slug) => tagged(await lists.createList(input, slug)),
    updateList: async (url, patch) => tagged(await lists.updateList(url, patch)),
    deleteList: (url) => lists.deleteList(url),
    holdsOther: async (url) => (await lists.holdsOther(url)) || todos.holdsOther(url),
  };
}

type DemoServers =
  | { lists: ListCollections; todos: MemoryTodoStore; deck?: MemoryDeckServer }
  | { lists?: undefined; todos?: undefined; deck: MemoryDeckServer };

export interface DemoAdapterOptions {
  /**
   * Runs after every request the adapter makes (also a failed one), before its answer reaches the
   * engine: the demo server saves a change there, so the device never stores a result the server
   * could lose. Must not reject.
   */
  served?: () => Promise<void>;
}

/** `fn`, answering only after `served` ran. */
function after<A extends unknown[], R>(fn: (...args: A) => Promise<R>, served: () => Promise<void>) {
  return async (...args: A): Promise<R> => {
    try {
      return await fn(...args);
    } finally {
      await served();
    }
  };
}

/** The todo store's requests, each answered after `served`. */
function servedTodos(todos: MemoryTodoStore, served: () => Promise<void>): TodoStore {
  return {
    listTodos: after((url) => todos.listTodos(url), served),
    getTodo: after((url) => todos.getTodo(url), served),
    createTodo: after((url, uid, ics) => todos.createTodo(url, uid, ics), served),
    updateTodo: after((obj, ics) => todos.updateTodo(obj, ics), served),
    deleteTodo: after((obj) => todos.deleteTodo(obj), served),
    moveTodo: after((obj, target) => todos.moveTodo(obj, target), served),
  };
}

/**
 * The demo server as a backend: the same lists and boards parts as Nextcloud, over the memory fakes
 * (the caller wires `MemoryListCollections`' `onCreate` to the todo store's `addList` and its
 * `onDelete` to `removeList`; the engine tests put a call log in between). Listings carry the todo
 * store's ctags as tokens. Each part is there when its servers are given.
 */
export function createDemoAdapter(servers: DemoServers, options: DemoAdapterOptions = {}): BackendAdapter {
  const { deck } = servers;
  const { served } = options;
  const lists = servers.lists && withCtags(servers.lists, servers.todos);
  const transport = deck && (served ? after(deck.transport, served) : deck.transport);
  return {
    id: 'demo',
    label: 'Demo Server',
    ...(servers.lists && lists ? {
      lists: createListsBackend({
        lists: served ? {
          listTaskLists: after(() => lists.listTaskLists(), served),
          createList: after((input, slug) => lists.createList(input, slug), served),
          updateList: after((url, patch) => lists.updateList(url, patch), served),
          deleteList: after((url) => lists.deleteList(url), served),
          holdsOther: (url) => lists.holdsOther(url),
        } : lists,
        todos: served ? servedTodos(servers.todos, served) : servers.todos,
        home: async () => DEMO_HOME,
      }),
    } : {}),
    ...(deck && transport ? { boards: createBoardsBackend(new DeckClient(transport, { now: deck.now })) } : {}),
  };
}
