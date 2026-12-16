import { fetchCalendarObjects } from 'tsdav';

import { HttpError } from '../account';
import { type CalDavClient, PreconditionFailedError, withSlash } from './client';

/**
 * The tasks in a task list: one CalDAV object (a VCALENDAR with one VTODO) per task.
 *
 * Reads: one REPORT per list (tsdav), GET for a single object. Writes: plain `fetch` with explicit
 * preconditions (create `If-None-Match: *`, update and delete `If-Match`). tsdav silently drops
 * If-Match when the ETag is empty, which would turn an update into a blind overwrite; this store
 * refuses that instead.
 */

export interface TodoObject {
  url: string;
  etag: string;
  ics: string;
}

/** The narrow interface the sync controller needs (tests use an in-memory fake). */
export interface TodoStore {
  listTodos(listUrl: string): Promise<TodoObject[]>;
  getTodo(url: string): Promise<TodoObject | null>;
  createTodo(listUrl: string, uid: string, ics: string): Promise<{ url: string; etag?: string }>;
  updateTodo(obj: { url: string; etag: string }, ics: string): Promise<{ etag?: string }>;
  deleteTodo(obj: { url: string; etag: string }): Promise<void>;
  /**
   * Moves the object, unchanged, into another list of the same account under the same file name
   * (WebDAV MOVE, `Overwrite: F`). The UID, data and ETag stay the same (doc E.2), so the result
   * echoes the known ETag (undefined when none was known: then GET the new URL).
   * Throws PreconditionFailedError when the target URL is taken, HttpError 409 when the target list
   * already holds the UID (or does not exist), HttpError 404 when the object is gone.
   */
  moveTodo(obj: { url: string; etag: string }, targetListUrl: string): Promise<{ url: string; etag?: string }>;
}

const VTODO_FILTER = [
  {
    'comp-filter': {
      _attributes: { name: 'VCALENDAR' },
      'comp-filter': { _attributes: { name: 'VTODO' } },
    },
  },
];

export class CalDavTodoStore implements TodoStore {
  constructor(private readonly client: CalDavClient) {}

  /** One REPORT calendar-query (VTODO) with calendar-data + getetag. */
  async listTodos(listUrl: string): Promise<TodoObject[]> {
    const objects = await fetchCalendarObjects({
      calendar: { url: withSlash(listUrl) },
      filters: VTODO_FILTER,
      useMultiGet: false,
      urlFilter: (u) => !u.endsWith('/'),
      headers: this.client.headers,
      // Intercept before tsdav builds an exception containing the raw body.
      fetch: async (url, init) => {
        const response = await this.client.fetch(url, init);
        if (!response.ok) throw new HttpError(`Listing tasks failed (HTTP ${response.status})`, response.status);
        return response;
      },
    });
    return objects
      .filter((o) => typeof o.data === 'string' && o.data.includes('BEGIN:VTODO'))
      .map((o) => ({ url: o.url, etag: o.etag ?? '', ics: o.data as string }));
  }

  async getTodo(url: string): Promise<TodoObject | null> {
    const res = await this.client.fetch(url, { headers: { Authorization: this.client.authorization, Accept: 'text/calendar' } });
    if (res.status === 404) return null;
    if (!res.ok) throw new HttpError(`GET task failed (HTTP ${res.status})`, res.status);
    return { url, etag: res.headers.get('etag') ?? '', ics: await res.text() };
  }

  async createTodo(listUrl: string, uid: string, ics: string): Promise<{ url: string; etag?: string }> {
    const url = new URL(`${encodeURIComponent(uid)}.ics`, withSlash(listUrl)).href;
    const res = await this.client.fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: this.client.authorization,
        'Content-Type': 'text/calendar; charset=utf-8',
        'If-None-Match': '*',
      },
      body: ics,
    });
    if (res.status === 412) throw new PreconditionFailedError(url);
    if (!res.ok) throw new HttpError(`Creating the task failed (HTTP ${res.status})`, res.status);
    return { url, etag: res.headers.get('etag') ?? undefined };
  }

  async updateTodo(obj: { url: string; etag: string }, ics: string): Promise<{ etag?: string }> {
    if (!obj.etag) throw new Error('Refusing an unconditional update: no ETag');
    const res = await this.client.fetch(obj.url, {
      method: 'PUT',
      headers: {
        Authorization: this.client.authorization,
        'Content-Type': 'text/calendar; charset=utf-8',
        'If-Match': obj.etag,
      },
      body: ics,
    });
    if (res.status === 412) throw new PreconditionFailedError(obj.url);
    if (!res.ok) throw new HttpError(`Saving the task failed (HTTP ${res.status})`, res.status);
    return { etag: res.headers.get('etag') ?? undefined };
  }

  async deleteTodo(obj: { url: string; etag: string }): Promise<void> {
    if (!obj.etag) throw new Error('Refusing an unconditional delete: no ETag');
    const res = await this.client.fetch(obj.url, {
      method: 'DELETE',
      headers: { Authorization: this.client.authorization, 'If-Match': obj.etag },
    });
    if (res.status === 412) throw new PreconditionFailedError(obj.url);
    if (res.status === 404) return; // already gone: same end state
    if (!res.ok) throw new HttpError(`Deleting the task failed (HTTP ${res.status})`, res.status);
  }

  /**
   * No If-Match: a MOVE never overwrites content (Overwrite: F), and this is the request the Tasks
   * web app sends and R4 verified live (201, ETag kept, old URL 404).
   */
  async moveTodo(obj: { url: string; etag: string }, targetListUrl: string): Promise<{ url: string; etag?: string }> {
    const name = obj.url.slice(obj.url.lastIndexOf('/') + 1);
    const destination = new URL(name, withSlash(targetListUrl)).href;
    const res = await this.client.fetch(obj.url, {
      method: 'MOVE',
      headers: { Authorization: this.client.authorization, Destination: destination, Overwrite: 'F' },
    });
    if (res.status === 412) throw new PreconditionFailedError(destination);
    if (!res.ok) throw new HttpError(`Moving the task failed (HTTP ${res.status})`, res.status);
    return { url: destination, etag: obj.etag || undefined };
  }
}
