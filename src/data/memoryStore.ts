import { HttpError } from './errors';
import { PreconditionFailedError, type TodoObject, type TodoStore } from './caldav';
import { isObject } from './sync/guards';

/**
 * In-memory CalDAV collections with Sabre-like ETag / If-Match / If-None-Match / MOVE behaviour.
 * Backs the demo server (`createDemoAdapter`) and the backend-adapter, sync-engine and script-guard
 * tests, so they run the real lists adapter and VTODO codec without a server.
 *
 * `collectionUrl` is the default list (what `seed` and `icsOf` use without a list argument); more lists
 * come from the constructor or `addList`. Every write bumps the touched lists' `ctag`.
 */
export class MemoryTodoStore implements TodoStore {
  /** Every object of every list, keyed by object URL. */
  readonly objects = new Map<string, { etag: string; ics: string }>();
  readonly calls: string[] = [];
  /** When false, PUT responses carry no ETag header (forces the client to refetch). */
  returnEtags = true;
  /**
   * Test seam (see `instrument` in the test helpers): called with each call's log entry (e.g.
   * "MOVE x.ics", "REPORT") before the call is served; a rejection or throw fails the call.
   */
  beforeRequest?: (call: string) => void | Promise<void>;
  /** Called after a write took effect, before its response returns; a throw loses the response. */
  afterRequest?: (call: string) => void | Promise<void>;
  /**
   * The device's network as the demo server switches it (Home's Demo submenu, Go Offline /
   * Go Online): while `online` is false every call fails with what `fetch` throws offline, before it
   * is served.
   */
  network?: { online: boolean };
  /**
   * The demo server's Fail Next Move (Home's Demo submenu): the next MOVE fails with
   * this error, before it is served, then the hook clears. Independent of the test seams.
   */
  failNextMove?: Error;
  /** Called after anything changed the store's state (a write, a seed, an edit made elsewhere): the demo server saves then. */
  changed?: () => void;
  private readonly lists = new Map<string, number>();
  private counter = 0;

  constructor(
    readonly collectionUrl: string,
    otherLists: readonly string[] = []
  ) {
    for (const url of [collectionUrl, ...otherLists]) this.addList(url);
  }

  addList(url: string) {
    if (!this.lists.has(url)) this.lists.set(url, 0);
  }

  /** Changes whenever an object in the list is created, changed, moved or deleted. */
  ctag(collectionUrl: string): string | undefined {
    const n = this.lists.get(collectionUrl);
    return n === undefined ? undefined : `memory-ctag-${n}`;
  }

  private etag() {
    return `"e${++this.counter}"`;
  }

  private touch(objectUrl: string) {
    const list = collectionOf(objectUrl);
    const n = this.lists.get(list);
    if (n !== undefined) this.lists.set(list, n + 1);
    this.changed?.();
  }

  /** The whole state as plain JSON (objects, list ctag counters, the ETag counter), for `restore`. */
  snapshot(): TodoStoreState {
    return {
      objects: [...this.objects].map(([url, o]) => [url, { etag: o.etag, ics: o.ics }]),
      lists: [...this.lists],
      counter: this.counter,
    };
  }

  /** Replaces the state with a `snapshot`'s: URLs, ETags and ctags carry on. Throws on a state of another shape, changing nothing. */
  restore(state: TodoStoreState): void {
    const ok = isObject(state) && Array.isArray(state.objects) && Array.isArray(state.lists) && Number.isInteger(state.counter) &&
      state.objects.every((e) => Array.isArray(e) && typeof e[0] === 'string' && isObject(e[1]) &&
        typeof e[1].etag === 'string' && typeof e[1].ics === 'string') &&
      state.lists.every((e) => Array.isArray(e) && typeof e[0] === 'string' && Number.isInteger(e[1]));
    if (!ok) throw new TypeError('Not a todo store state');
    this.objects.clear();
    for (const [url, o] of state.objects) this.objects.set(url, { etag: o.etag, ics: o.ics });
    this.lists.clear();
    for (const [url, n] of state.lists) this.lists.set(url, n);
    this.counter = state.counter;
  }

  private record(call: string) {
    this.calls.push(call);
    if (this.network && !this.network.online) throw new TypeError('Network request failed');
    return this.beforeRequest?.(call);
  }

  /** After a call took effect: lets the `afterRequest` seam lose its response. */
  private answered(call: string) {
    return this.afterRequest?.(call);
  }

  seed(name: string, ics: string, collectionUrl = this.collectionUrl): string {
    this.addList(collectionUrl);
    const url = `${collectionUrl}${name}.ics`;
    this.objects.set(url, { etag: this.etag(), ics });
    this.touch(url);
    return url;
  }

  /** Simulates an edit made elsewhere (e.g. the Nextcloud Tasks web app). */
  tamper(url: string, edit: (ics: string) => string) {
    const obj = this.objects.get(url);
    if (!obj) throw new Error(`No object at ${url}`);
    this.objects.set(url, { etag: this.etag(), ics: edit(obj.ics) });
    this.touch(url);
  }

  /**
   * Simulates a move made elsewhere (MOVE, the ETag kept). Returns the new URL, or undefined when
   * the move can't be made (no such object or list, or the target holds the name or the UID).
   */
  tamperMove(url: string, targetListUrl: string): string | undefined {
    const cur = this.objects.get(url);
    const destination = `${targetListUrl}${url.slice(url.lastIndexOf('/') + 1)}`;
    if (!cur || !this.lists.has(targetListUrl) || this.objects.has(destination)) return undefined;
    const uid = uidOf(cur.ics);
    for (const [other, o] of this.objects) if (collectionOf(other) === targetListUrl && uidOf(o.ics) === uid) return undefined;
    this.objects.delete(url);
    this.objects.set(destination, cur);
    this.touch(url);
    this.touch(destination);
    return destination;
  }

  /** The list was deleted: its objects go with it, as a real server deletes a collection's objects. */
  removeList(collectionUrl: string) {
    for (const url of [...this.objects.keys()]) if (collectionOf(url) === collectionUrl) this.objects.delete(url);
    this.touch(collectionUrl);
  }

  /** Simulates a delete made elsewhere. */
  tamperDelete(url: string) {
    if (!this.objects.delete(url)) throw new Error(`No object at ${url}`);
    this.touch(url);
  }

  /** The list holds an object without a reminder (an event, a journal entry), as `ListCollections.holdsOther` finds them. */
  holdsOther(collectionUrl: string): boolean {
    return [...this.objects].some(([url, o]) => collectionOf(url) === collectionUrl && !/^BEGIN:VTODO\s*$/m.test(o.ics));
  }

  icsOf(uid: string, collectionUrl = this.collectionUrl): string | undefined {
    return this.objects.get(`${collectionUrl}${uid}.ics`)?.ics;
  }

  async listTodos(collectionUrl: string): Promise<TodoObject[]> {
    const hook = this.record('REPORT');
    if (hook) await hook;
    if (!this.lists.has(collectionUrl)) throw new Error(`Unknown list ${collectionUrl}`);
    return [...this.objects]
      .filter(([url]) => collectionOf(url) === collectionUrl)
      .map(([url, o]) => ({ url, etag: o.etag, ics: o.ics }));
  }

  async getTodo(url: string): Promise<TodoObject | null> {
    const hook = this.record('GET');
    if (hook) await hook;
    const o = this.objects.get(url);
    return o ? { url, etag: o.etag, ics: o.ics } : null;
  }

  async createTodo(collectionUrl: string, uid: string, ics: string) {
    const hook = this.record(`PUT-new ${uid}`);
    if (hook) await hook;
    const url = `${collectionUrl}${uid}.ics`;
    if (this.objects.has(url)) throw new PreconditionFailedError(url);
    const etag = this.etag();
    this.objects.set(url, { etag, ics });
    this.touch(url);
    const lost = this.answered(`PUT-new ${uid}`);
    if (lost) await lost;
    return { url, etag: this.returnEtags ? etag : undefined };
  }

  async updateTodo(obj: { url: string; etag: string }, ics: string) {
    const hook = this.record(`PUT ${obj.url.split('/').pop()}`);
    if (hook) await hook;
    const cur = this.objects.get(obj.url);
    if (!cur || cur.etag !== obj.etag) throw new PreconditionFailedError(obj.url);
    const etag = this.etag();
    this.objects.set(obj.url, { etag, ics });
    this.touch(obj.url);
    const lost = this.answered(`PUT ${obj.url.split('/').pop()}`);
    if (lost) await lost;
    return { etag: this.returnEtags ? etag : undefined };
  }

  async deleteTodo(obj: { url: string; etag: string }) {
    const hook = this.record(`DELETE ${obj.url.split('/').pop()}`);
    if (hook) await hook;
    const cur = this.objects.get(obj.url);
    if (!cur) return;
    if (cur.etag !== obj.etag) throw new PreconditionFailedError(obj.url);
    this.objects.delete(obj.url);
    this.touch(obj.url);
    const lost = this.answered(`DELETE ${obj.url.split('/').pop()}`);
    if (lost) await lost;
  }

  /** Like Sabre's MOVE with `Overwrite: F` (CalDavBackend::moveCalendarObject keeps the ETag). */
  async moveTodo(obj: { url: string; etag: string }, targetListUrl: string) {
    const name = obj.url.slice(obj.url.lastIndexOf('/') + 1);
    const hook = this.record(`MOVE ${name}`);
    if (hook) await hook;
    const failure = this.failNextMove;
    if (failure) {
      this.failNextMove = undefined;
      throw failure;
    }
    const cur = this.objects.get(obj.url);
    if (!cur) throw new HttpError('Moving the task failed (HTTP 404)', 404);
    if (!this.lists.has(targetListUrl)) throw new HttpError('Moving the task failed (HTTP 409)', 409);
    const destination = `${targetListUrl}${name}`;
    if (this.objects.has(destination)) throw new PreconditionFailedError(destination);
    const uid = uidOf(cur.ics);
    for (const [url, o] of this.objects) {
      if (collectionOf(url) === targetListUrl && uidOf(o.ics) === uid) {
        throw new HttpError('Moving the task failed (HTTP 409)', 409); // UidConflict
      }
    }
    this.objects.delete(obj.url);
    this.objects.set(destination, cur);
    this.touch(obj.url);
    this.touch(destination);
    const lost = this.answered(`MOVE ${name}`);
    if (lost) await lost;
    return { url: destination, etag: this.returnEtags ? obj.etag || undefined : undefined };
  }
}

/** `MemoryTodoStore.snapshot`: plain JSON. */
export interface TodoStoreState {
  objects: [string, { etag: string; ics: string }][];
  /** Each list's URL and its ctag counter. */
  lists: [string, number][];
  /** The ETag counter. */
  counter: number;
}

const collectionOf = (objectUrl: string) => objectUrl.slice(0, objectUrl.lastIndexOf('/') + 1);

/** The UID line of a VTODO (enough for the conflict check; UIDs are never folded in practice). */
const uidOf = (ics: string) => /^UID:(.*)$/m.exec(ics)?.[1]?.trim();
