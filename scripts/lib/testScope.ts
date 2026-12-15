/**
 * The agents' safety guard for the Node scripts (`npm run nc:*`), which run the app's data code
 * against the user's real Nextcloud account.
 *
 * The app itself has no write guard. Scripts may only write to the list "Spike Test" and to
 * throwaway lists/boards/columns whose name starts with "Spike Test" (which the script deletes
 * again). Everything else on the server is read-only for them. So every script wraps its store with
 * `testScopedStore`, and checks names with `assertTestName` before creating or renaming anything.
 *
 * Every check throws before a write request is sent. Error messages never repeat the refused name
 * or URL: list names can be personal and URLs carry the server host.
 */
import type { CalDavCollections, TaskListInfo, TodoStore } from '../../src/data/caldav';

/** Every name a script may write under starts with this. */
export const TEST_PREFIX = 'Spike Test';

/** The standing test list (`npm run nc:setup -- --create` creates it). */
export const TEST_LIST_NAME = 'Spike Test';
export const TEST_LIST_SLUG = 'spike-test';

export class OutsideTestScopeError extends Error {
  constructor(what: string) {
    super(`Refused (test scope): ${what}. Scripts may only write to items named "${TEST_PREFIX}…".`);
    this.name = 'OutsideTestScopeError';
  }
}

/** The standing "Spike Test" list among the account's lists, if it exists. */
export function findTestList(lists: TaskListInfo[]): TaskListInfo | undefined {
  return lists.find((l) => l.displayName === TEST_LIST_NAME);
}

export function isTestName(name: string): boolean {
  return name.startsWith(TEST_PREFIX);
}

/** Throws unless `name` (a list, board or column name) starts with "Spike Test". */
export function assertTestName(name: string): void {
  if (!isTestName(name)) throw new OutsideTestScopeError('the name does not start with the test prefix');
}

/** The account's task lists, e.g. `() => caldav.lists.listTaskLists()`. Called on every guarded write. */
export type TaskListLookup = () => Promise<TaskListInfo[]>;

/** Absolute URL with a trailing slash; throws OutsideTestScopeError for anything unparsable. */
function collectionKey(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new OutsideTestScopeError('the target is not an absolute URL');
  }
  parsed.search = '';
  parsed.hash = '';
  return parsed.href.endsWith('/') ? parsed.href : `${parsed.href}/`;
}

/** The collection (list) URL an object URL belongs to: its parent path. `..` is resolved first. */
export function collectionOf(objectUrl: string): string {
  try {
    return new URL('./', objectUrl).href;
  } catch {
    throw new OutsideTestScopeError('the target is not an absolute URL');
  }
}

/**
 * Throws unless `listUrl` is one of the account's task lists and its display name starts with
 * "Spike Test". Use before any write to a list itself (rename, recolour, delete, …).
 */
export async function assertTestList(lookup: TaskListLookup, listUrl: string): Promise<TaskListInfo> {
  const target = collectionKey(listUrl);
  const list = (await lookup()).find((l) => collectionKey(l.url) === target);
  if (!list) throw new OutsideTestScopeError('the target is not one of the account\'s task lists');
  assertTestName(list.displayName);
  return list;
}

/**
 * Wraps a TodoStore so that reads pass through and every write (create, update, delete) is refused
 * unless the target list's display name starts with "Spike Test". The name is looked up fresh for
 * each write, so a list renamed in the meantime is caught too.
 */
export function testScopedStore(store: TodoStore, lookup: TaskListLookup): TodoStore {
  return {
    listTodos: (listUrl) => store.listTodos(listUrl),
    getTodo: (url) => store.getTodo(url),
    async createTodo(listUrl, uid, ics) {
      await assertTestList(lookup, listUrl);
      return store.createTodo(listUrl, uid, ics);
    },
    async updateTodo(obj, ics) {
      await assertTestList(lookup, collectionOf(obj.url));
      return store.updateTodo(obj, ics);
    },
    async deleteTodo(obj) {
      await assertTestList(lookup, collectionOf(obj.url));
      return store.deleteTodo(obj);
    },
  };
}

/** MKCALENDAR for a test list. Refuses any name outside the test scope before a request. */
export async function createTestList(
  lists: Pick<CalDavCollections, 'createTaskList'>,
  displayName: string,
  slug: string,
): Promise<string> {
  assertTestName(displayName);
  return lists.createTaskList(displayName, slug);
}
