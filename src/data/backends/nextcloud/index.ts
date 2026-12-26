import type { NextcloudAccount } from '../../account';
import { CalDavClient, CalDavCollections, CalDavTodoStore, type TaskListInfo } from '../../caldav';
import { createDeckClient } from '../../deck/client';
import type { DeckBoard } from '../../deck/types';
import { outcomeOf } from '../outcome';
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

/**
 * The adapter for a sign-in, with Deck probed first: a 404 on the board listing means the server
 * has no Deck app, so the adapter has no boards part (new boards stay on the device, and nothing
 * about boards shows as an error). Any other failure (offline, sign-in, server trouble) keeps the
 * boards part: the passes handle it as usual.
 */
export async function withDeckProbed(adapter: BackendAdapter): Promise<BackendAdapter> {
  if (!adapter.boards) return adapter;
  try {
    await adapter.boards.listContainers();
  } catch (error) {
    if (outcomeOf(error) === 'gone') {
      const { boards: _none, ...lists } = adapter;
      return lists;
    }
  }
  return adapter;
}

/** The Nextcloud adapter for a signed-in account, Deck probed (`withDeckProbed`). */
export function connectNextcloud(account: NextcloudAccount): Promise<BackendAdapter> {
  return withDeckProbed(createNextcloudAdapter(account));
}
