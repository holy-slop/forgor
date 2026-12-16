import { HttpError, OfflineError } from './errors';
import { PreconditionFailedError, type TodoObject, type TodoStore } from './caldav';

/**
 * In-memory CalDAV collections with Sabre-like ETag / If-Match / If-None-Match / MOVE behaviour.
 * Backs the demo mode and the controller, account-store and script-guard tests, so they run the
 * real controllers and VTODO codec without a server.
 *
 * `listUrl` is the default list (what `seed` and `icsOf` use without a list argument); more lists
 * come from the constructor or `addList`. Every write bumps the touched lists' `ctag`.
 */
export class MemoryTodoStore implements TodoStore {
  /** Every object of every list, keyed by object URL. */
  readonly objects = new Map<string, { etag: string; ics: string }>();
  readonly calls: string[] = [];
  /** When false, PUT responses carry no ETag header (forces the client to refetch). */
  returnEtags = true;
  /**
   * Fault injection for tests: checked with each call's log entry (e.g. "MOVE x.ics", "REPORT");
   * the first match throws (the returned Error, or a generic one) and clears the hook.
   */
  failNext?: (call: string) => boolean | Error;
  /** Like `failNext`, but stays until cleared (e.g. offline: `() => new TypeError(...)`). */
  failWhen?: (call: string) => boolean | Error;
  /** Like `failNext`, but the call takes effect before it fails (the response is lost). */
  failAfter?: (call: string) => boolean | Error;
  private readonly lists = new Map<string, number>();
  private counter = 0;

  constructor(
    readonly listUrl: string,
    otherLists: readonly string[] = []
  ) {
    for (const url of [listUrl, ...otherLists]) this.addList(url);
  }

  addList(url: string) {
    if (!this.lists.has(url)) this.lists.set(url, 0);
  }

  /** Changes whenever an object in the list is created, changed, moved or deleted. */
  ctag(listUrl: string): string | undefined {
    const n = this.lists.get(listUrl);
    return n === undefined ? undefined : `memory-ctag-${n}`;
  }

  private etag() {
    return `"e${++this.counter}"`;
  }

  private touch(objectUrl: string) {
    const list = collectionOf(objectUrl);
    const n = this.lists.get(list);
    if (n !== undefined) this.lists.set(list, n + 1);
  }

  private record(call: string) {
    this.calls.push(call);
    const persistent = this.failWhen?.(call);
    if (persistent) throw injected(persistent, call);
    const fail = this.failNext?.(call);
    if (fail) {
      this.failNext = undefined;
      throw injected(fail, call);
    }
  }

  /** After a call took effect: lose its response if `failAfter` says so. */
  private answered(call: string) {
    const fail = this.failAfter?.(call);
    if (fail) {
      this.failAfter = undefined;
      throw fail instanceof Error ? fail : new OfflineError();
    }
  }

  seed(name: string, ics: string, listUrl = this.listUrl): string {
    this.addList(listUrl);
    const url = `${listUrl}${name}.ics`;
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

  icsOf(uid: string, listUrl = this.listUrl): string | undefined {
    return this.objects.get(`${listUrl}${uid}.ics`)?.ics;
  }

  async listTodos(listUrl: string): Promise<TodoObject[]> {
    this.record('REPORT');
    if (!this.lists.has(listUrl)) throw new Error(`Unknown list ${listUrl}`);
    return [...this.objects]
      .filter(([url]) => collectionOf(url) === listUrl)
      .map(([url, o]) => ({ url, etag: o.etag, ics: o.ics }));
  }

  async getTodo(url: string): Promise<TodoObject | null> {
    this.record('GET');
    const o = this.objects.get(url);
    return o ? { url, etag: o.etag, ics: o.ics } : null;
  }

  async createTodo(listUrl: string, uid: string, ics: string) {
    this.record(`PUT-new ${uid}`);
    const url = `${listUrl}${uid}.ics`;
    if (this.objects.has(url)) throw new PreconditionFailedError(url);
    const etag = this.etag();
    this.objects.set(url, { etag, ics });
    this.touch(url);
    this.answered(`PUT-new ${uid}`);
    return { url, etag: this.returnEtags ? etag : undefined };
  }

  async updateTodo(obj: { url: string; etag: string }, ics: string) {
    this.record(`PUT ${obj.url.split('/').pop()}`);
    const cur = this.objects.get(obj.url);
    if (!cur || cur.etag !== obj.etag) throw new PreconditionFailedError(obj.url);
    const etag = this.etag();
    this.objects.set(obj.url, { etag, ics });
    this.touch(obj.url);
    this.answered(`PUT ${obj.url.split('/').pop()}`);
    return { etag: this.returnEtags ? etag : undefined };
  }

  async deleteTodo(obj: { url: string; etag: string }) {
    this.record(`DELETE ${obj.url.split('/').pop()}`);
    const cur = this.objects.get(obj.url);
    if (!cur) return;
    if (cur.etag !== obj.etag) throw new PreconditionFailedError(obj.url);
    this.objects.delete(obj.url);
    this.touch(obj.url);
    this.answered(`DELETE ${obj.url.split('/').pop()}`);
  }

  /** Like Sabre's MOVE with `Overwrite: F` (CalDavBackend::moveCalendarObject keeps the ETag). */
  async moveTodo(obj: { url: string; etag: string }, targetListUrl: string) {
    const name = obj.url.slice(obj.url.lastIndexOf('/') + 1);
    this.record(`MOVE ${name}`);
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
    this.answered(`MOVE ${name}`);
    return { url: destination, etag: this.returnEtags ? obj.etag || undefined : undefined };
  }
}

const injected = (fail: true | Error, call: string) =>
  fail instanceof Error ? fail : new Error(`Injected failure: ${call}`);

const collectionOf = (objectUrl: string) => objectUrl.slice(0, objectUrl.lastIndexOf('/') + 1);

/** The UID line of a VTODO (enough for the conflict check; UIDs are never folded in practice). */
const uidOf = (ics: string) => /^UID:(.*)$/m.exec(ics)?.[1]?.trim();
