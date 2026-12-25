import type { NextcloudAccount } from '../../account';
import { CalDavClient, CalDavCollections, CalDavTodoStore, type TaskListInfo } from '../../caldav';
import type { BackendAdapter } from '../types';
import { createListsBackend } from './lists';

export { createListsBackend, type ListsTransport } from './lists';

/**
 * Nextcloud as a backend: task lists over CalDAV (`createCalDav`'s collections and todo store, on
 * one shared client, whose discovered calendar home is where new lists go). Boards come with part 4.
 */
export function createNextcloudAdapter(
  account: NextcloudAccount,
  options: { includeList?: (info: TaskListInfo) => boolean } = {},
): BackendAdapter {
  const client = new CalDavClient(account);
  return {
    id: 'nextcloud',
    label: 'Nextcloud',
    lists: createListsBackend({
      lists: new CalDavCollections(client),
      todos: new CalDavTodoStore(client),
      includeList: options.includeList,
      home: () => client.homeUrl(),
    }),
  };
}
