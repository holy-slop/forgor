import { PreconditionFailedError, type TodoObject, type TodoStore } from './caldav';

/**
 * In-memory CalDAV collection with Sabre-like ETag / If-Match / If-None-Match behaviour.
 * Backs the demo mode and the controller and script-guard tests, so they run the real
 * controller and VTODO codec without a server.
 */
export class MemoryTodoStore implements TodoStore {
  readonly objects = new Map<string, { etag: string; ics: string }>();
  readonly calls: string[] = [];
  /** When false, PUT responses carry no ETag header (forces the client to refetch). */
  returnEtags = true;
  private counter = 0;

  constructor(readonly listUrl: string, private readonly additionalLists: string[] = []) {}

  private etag() {
    return `"e${++this.counter}"`;
  }

  seed(name: string, ics: string, listUrl = this.listUrl): string {
    const url = `${listUrl}${name}.ics`;
    this.objects.set(url, { etag: this.etag(), ics });
    return url;
  }

  /** Simulates an edit made elsewhere (e.g. the Nextcloud Tasks web app). */
  tamper(url: string, edit: (ics: string) => string) {
    const obj = this.objects.get(url);
    if (!obj) throw new Error(`No object at ${url}`);
    this.objects.set(url, { etag: this.etag(), ics: edit(obj.ics) });
  }

  icsOf(uid: string): string | undefined {
    return this.objects.get(`${this.listUrl}${uid}.ics`)?.ics;
  }

  async listTodos(listUrl: string): Promise<TodoObject[]> {
    this.calls.push('REPORT');
    if (listUrl !== this.listUrl && !this.additionalLists.includes(listUrl)) throw new Error(`Unknown list ${listUrl}`);
    return [...this.objects]
      .filter(([url]) => url.slice(0, url.lastIndexOf('/') + 1) === listUrl)
      .map(([url, o]) => ({ url, etag: o.etag, ics: o.ics }));
  }

  async getTodo(url: string): Promise<TodoObject | null> {
    this.calls.push('GET');
    const o = this.objects.get(url);
    return o ? { url, etag: o.etag, ics: o.ics } : null;
  }

  async createTodo(listUrl: string, uid: string, ics: string) {
    this.calls.push(`PUT-new ${uid}`);
    const url = `${listUrl}${uid}.ics`;
    if (this.objects.has(url)) throw new PreconditionFailedError(url);
    const etag = this.etag();
    this.objects.set(url, { etag, ics });
    return { url, etag: this.returnEtags ? etag : undefined };
  }

  async updateTodo(obj: { url: string; etag: string }, ics: string) {
    this.calls.push(`PUT ${obj.url.split('/').pop()}`);
    const cur = this.objects.get(obj.url);
    if (!cur || cur.etag !== obj.etag) throw new PreconditionFailedError(obj.url);
    const etag = this.etag();
    this.objects.set(obj.url, { etag, ics });
    return { etag: this.returnEtags ? etag : undefined };
  }

  async deleteTodo(obj: { url: string; etag: string }) {
    this.calls.push(`DELETE ${obj.url.split('/').pop()}`);
    const cur = this.objects.get(obj.url);
    if (!cur) return;
    if (cur.etag !== obj.etag) throw new PreconditionFailedError(obj.url);
    this.objects.delete(obj.url);
  }
}
