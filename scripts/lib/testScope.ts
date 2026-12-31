/**
 * The agents' safety guard for the Node scripts (`npm run nc:*`), which run the app's data code
 * against the user's real Nextcloud account.
 *
 * The app itself has no write guard. Scripts may only write to the list "Spike Test" and to
 * throwaway lists/boards/columns whose name starts with "Spike Test" (which the script deletes
 * again). Everything else on the server is read-only for them. So every script wraps its store with
 * `testScopedStore` and its lists with `testScopedLists`, and checks names with `assertTestName`
 * before creating or renaming anything. A list may be deleted only when it is a "Spike Test…" list
 * that this run created; the standing list never is.
 *
 * Every check throws before a write request is sent. Error messages never repeat the refused name
 * or URL: list names can be personal and URLs carry the server host.
 *
 * Only the server's own display name counts (`TaskListInfo.serverDisplayName`): a collection
 * without one is never in scope, even if its URL slug reads "Spike Test". Target URLs with a query
 * or fragment are refused, and the store is handed the checked, canonical URL rather than the
 * caller's string, so what was checked is exactly what gets written to.
 */
import type { CalDavCollections, ListCollections, TaskListInfo, TodoStore } from '../../src/data/caldav';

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

/** The standing "Spike Test" list among the account's lists (by its server display name). */
export function findTestList(lists: TaskListInfo[]): TaskListInfo | undefined {
  return lists.find((l) => l.serverDisplayName === TEST_LIST_NAME);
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

/**
 * Parses a write target: an absolute URL without a query or a fragment (checked on the raw string,
 * so a bare "?" or "#" counts too). Throws OutsideTestScopeError otherwise.
 */
function parseTarget(url: string): URL {
  if (url.includes('?') || url.includes('#')) throw new OutsideTestScopeError('the target URL has a query or fragment');
  try {
    return new URL(url);
  } catch {
    throw new OutsideTestScopeError('the target is not an absolute URL');
  }
}

const withSlash = (href: string) => (href.endsWith('/') ? href : `${href}/`);

/** Canonical collection URL (parsed, dot segments resolved, trailing slash). */
function collectionKey(url: string): string {
  return withSlash(parseTarget(url).href);
}

/** Same as collectionKey for a URL the server reported; undefined if it can't be compared. */
function serverCollectionKey(url: string): string | undefined {
  try {
    return collectionKey(url);
  } catch {
    return undefined;
  }
}

/**
 * Throws unless `name` (an object URL's last path segment) is one plain segment: not empty, not
 * "." or "..", and no "/" or "\\", also not percent-encoded (servers decode them).
 */
function assertPlainSegment(name: string): void {
  let decoded: string;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    throw new OutsideTestScopeError('the object name is not valid percent-encoding');
  }
  if (decoded === '' || decoded === '.' || decoded === '..' || /[/\\]/.test(decoded)) {
    throw new OutsideTestScopeError('the object name is not a single path segment');
  }
}

/** Throws unless the store's object name "<uid>.ics" is one plain segment (it percent-encodes uid). */
function assertPlainUid(uid: string): void {
  if (uid === '' || /[/\\]/.test(uid)) throw new OutsideTestScopeError('the uid would not make a single path segment');
}

/**
 * Splits an object URL into its canonical form and its collection (the parent path, after `..` is
 * resolved); the object name must be one plain segment.
 */
function splitObjectUrl(objectUrl: string): { collection: string; object: string } {
  const object = parseTarget(objectUrl).href;
  const collection = new URL('./', object).href;
  assertPlainSegment(object.slice(collection.length));
  return { collection, object };
}

/**
 * Throws unless `collectionUrl` is one of the account's task lists and its server display name starts
 * with "Spike Test". Use before any write to a list itself (rename, recolour, delete, …), and send
 * that write to the returned `url` (the checked, canonical collection URL), not to `collectionUrl`.
 */
export async function assertTestList(
  lookup: TaskListLookup,
  collectionUrl: string,
): Promise<TaskListInfo> {
  const target = collectionKey(collectionUrl);
  const list = (await lookup()).find((l) => serverCollectionKey(l.url) === target);
  if (!list) throw new OutsideTestScopeError('the target is not one of the account\'s task lists');
  if (list.serverDisplayName === undefined) throw new OutsideTestScopeError('the target list has no server display name');
  assertTestName(list.serverDisplayName);
  return { ...list, url: target };
}

/**
 * Wraps a TodoStore so that reads pass through and every write (create, update, delete, move) is refused
 * unless the target list's server display name starts with "Spike Test". The name is looked up
 * fresh for each write, so a list renamed in the meantime is caught too. Writes go to the checked,
 * canonical URL.
 */
export function testScopedStore(store: TodoStore, lookup: TaskListLookup): TodoStore {
  return {
    listTodos: (collectionUrl) => store.listTodos(collectionUrl),
    getTodo: (url) => store.getTodo(url),
    async createTodo(collectionUrl, uid, ics) {
      assertPlainUid(uid);
      const list = await assertTestList(lookup, collectionUrl);
      return store.createTodo(list.url, uid, ics);
    },
    async updateTodo(obj, ics) {
      const { collection, object } = splitObjectUrl(obj.url);
      await assertTestList(lookup, collection);
      return store.updateTodo({ ...obj, url: object }, ics);
    },
    async deleteTodo(obj) {
      const { collection, object } = splitObjectUrl(obj.url);
      await assertTestList(lookup, collection);
      return store.deleteTodo({ ...obj, url: object });
    },
    /** A move writes to both lists: the source and the target must both be test lists. */
    async moveTodo(obj, targetListUrl) {
      const { collection, object } = splitObjectUrl(obj.url);
      await assertTestList(lookup, collection);
      const target = await assertTestList(lookup, targetListUrl);
      return store.moveTodo({ ...obj, url: object }, target.url);
    },
  };
}

/**
 * Wraps list collections so that the listing passes through and every write is guarded: a new
 * list must carry a throwaway test name (not the standing list's exact name) and a plain slug; an
 * update or delete must target a listed "Spike Test…" list (looked up afresh for each write) and
 * goes to its checked, canonical URL; a rename must keep a test name. A delete also needs a list
 * this wrapper created (this run's, by its canonical URL), never the standing "Spike Test" list:
 * an older "Spike Test…" list, or one another wrapper made, stays.
 */
export function testScopedLists(lists: ListCollections, lookup: TaskListLookup): ListCollections {
  /** Canonical URLs of the lists created through this wrapper and not deleted since. */
  const made = new Set<string>();
  return {
    listTaskLists: () => lists.listTaskLists(),
    holdsOther: (url) => lists.holdsOther(url),
    async createList(input, slug) {
      assertTestName(input.displayName);
      if (input.displayName === TEST_LIST_NAME) throw new OutsideTestScopeError('the standing test list is never created here');
      if (slug !== undefined && (slug === '' || slug === '.' || slug === '..' || /[/\\]/.test(slug))) {
        throw new OutsideTestScopeError('the list address is not a single path segment');
      }
      const info = await lists.createList(input, slug);
      const key = serverCollectionKey(info.url);
      if (key) made.add(key);
      return info;
    },
    async updateList(url, patch) {
      const list = await assertTestList(lookup, url);
      if (patch.displayName !== undefined) assertTestName(patch.displayName);
      return lists.updateList(list.url, patch);
    },
    async deleteList(url) {
      const list = await assertTestList(lookup, url);
      if (list.serverDisplayName === TEST_LIST_NAME) throw new OutsideTestScopeError('the standing test list is never deleted');
      if (!made.has(list.url)) throw new OutsideTestScopeError('the list was not created in this run');
      await lists.deleteList(list.url);
      made.delete(list.url);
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
