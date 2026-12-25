import type { ListCollections, TaskListInfo } from '../caldav/collections';
import type { MemoryTodoStore } from '../memoryStore';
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

/**
 * The demo server as a backend: the same lists part as Nextcloud, over the memory fakes (the
 * caller wires `MemoryListCollections`' `onCreate` to the todo store's `addList`; the engine
 * tests put a call log in between). Listings carry the todo store's ctags as tokens. No boards yet.
 */
export function createDemoAdapter(servers: { lists: ListCollections; todos: MemoryTodoStore }): BackendAdapter {
  return {
    id: 'demo',
    label: 'Demo Server',
    lists: createListsBackend({ lists: withCtags(servers.lists, servers.todos), todos: servers.todos, home: async () => DEMO_HOME }),
  };
}
