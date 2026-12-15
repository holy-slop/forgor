import type { NextcloudAccount } from '../account';
import { CalDavClient } from './client';
import { CalDavCollections } from './collections';
import { CalDavTodoStore } from './objects';

export * from './client';
export * from './collections';
export * from './objects';

/** One account's CalDAV access: the task lists and the tasks in them, over one shared client. */
export interface CalDav {
  lists: CalDavCollections;
  todos: CalDavTodoStore;
}

export function createCalDav(account: NextcloudAccount): CalDav {
  const client = new CalDavClient(account);
  return { lists: new CalDavCollections(client), todos: new CalDavTodoStore(client) };
}
