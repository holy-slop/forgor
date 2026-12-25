import type { ListCollections } from '../caldav/collections';
import type { MemoryTodoStore } from '../memoryStore';
import { createListsBackend } from './nextcloud/lists';
import type { BackendAdapter } from './types';

/** Where `MemoryListCollections` makes new lists. */
const DEMO_HOME = 'memory://demo/';

/**
 * The demo server as a backend: the same lists part as Nextcloud, over the memory fakes (the
 * caller wires `MemoryListCollections`' `onCreate` to the todo store's `addList`; the engine
 * tests put a call log in between). No boards yet.
 */
export function createDemoAdapter(servers: { lists: ListCollections; todos: MemoryTodoStore }): BackendAdapter {
  return {
    id: 'demo',
    label: 'Demo Server',
    lists: createListsBackend({ lists: servers.lists, todos: servers.todos, home: async () => DEMO_HOME }),
  };
}
