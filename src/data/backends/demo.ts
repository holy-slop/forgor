import type { ListCollections, TaskListInfo } from '../caldav/collections';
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
  };
}

type DemoServers =
  | { lists: ListCollections; todos: MemoryTodoStore; deck?: MemoryDeckServer }
  | { lists?: undefined; todos?: undefined; deck: MemoryDeckServer };

/**
 * The demo server as a backend: the same lists and boards parts as Nextcloud, over the memory fakes
 * (the caller wires `MemoryListCollections`' `onCreate` to the todo store's `addList` and its
 * `onDelete` to `removeList`; the engine tests put a call log in between). Listings carry the todo
 * store's ctags as tokens. Each part is there when its servers are given.
 */
export function createDemoAdapter(servers: DemoServers): BackendAdapter {
  const { deck } = servers;
  return {
    id: 'demo',
    label: 'Demo Server',
    ...(servers.lists ? {
      lists: createListsBackend({ lists: withCtags(servers.lists, servers.todos), todos: servers.todos, home: async () => DEMO_HOME }),
    } : {}),
    ...(deck ? { boards: createBoardsBackend(new DeckClient(deck.transport, { now: deck.now })) } : {}),
  };
}
