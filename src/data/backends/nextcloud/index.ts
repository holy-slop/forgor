import type { NextcloudAccount } from '../../account';
import { CalDavClient, CalDavCollections, CalDavTodoStore, type TaskListInfo } from '../../caldav';
import { createDeckClient } from '../../deck/client';
import type { DeckBoard } from '../../deck/types';
import type { BackendAdapter } from '../types';
import { createBoardsBackend } from './boards';
import { createListsBackend } from './lists';

export { createBoardsBackend } from './boards';
export { createListsBackend, type ListsTransport } from './lists';

/**
 * Nextcloud as a backend: task lists over CalDAV (`createCalDav`'s collections and todo store, on
 * one shared client, whose discovered calendar home is where new lists go), and boards over the
 * Deck API.
 */
export function createNextcloudAdapter(
  account: NextcloudAccount,
  options: { includeList?: (info: TaskListInfo) => boolean; includeBoard?: (board: DeckBoard) => boolean } = {},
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
    boards: createBoardsBackend(createDeckClient(account), { includeBoard: options.includeBoard }),
  };
}
