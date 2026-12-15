import { createAccount, fetchCalendarObjects, fetchCalendars, makeCalendar, type DAVAccount, type DAVCalendar } from 'tsdav';

import { authHeader, HttpError, type NextcloudAccount } from './account';

/**
 * CalDAV access to Nextcloud task lists (calendars that support VTODO).
 *
 * Transport: tsdav (PROPFIND / REPORT / MKCALENDAR, XML via xml-js + sax, no DOMParser) for
 * discovery and listing; plain `fetch` for GET / PUT / DELETE so the conditional headers are
 * explicit (tsdav silently drops If-Match when the ETag is empty, which would turn an update
 * into a blind overwrite; this class refuses that instead).
 *
 * No write guard here: the app writes to every list. The agents' Node scripts wrap this store in
 * scripts/lib/testScope.ts, which refuses writes outside "Spike Test" lists.
 */

export interface TaskListInfo {
  url: string;
  displayName: string;
  color?: string;
  ctag?: string;
}

export interface TodoObject {
  url: string;
  etag: string;
  ics: string;
}

export class PreconditionFailedError extends Error {
  constructor(readonly url: string) {
    super('The task was changed on the server (HTTP 412)');
    this.name = 'PreconditionFailedError';
  }
}

/** The narrow interface the sync controller needs (tests use an in-memory fake). */
export interface TodoStore {
  listTodos(listUrl: string): Promise<TodoObject[]>;
  getTodo(url: string): Promise<TodoObject | null>;
  createTodo(listUrl: string, uid: string, ics: string): Promise<{ url: string; etag?: string }>;
  updateTodo(obj: { url: string; etag: string }, ics: string): Promise<{ etag?: string }>;
  deleteTodo(obj: { url: string; etag: string }): Promise<void>;
}

const VTODO_FILTER = [
  {
    'comp-filter': {
      _attributes: { name: 'VCALENDAR' },
      'comp-filter': { _attributes: { name: 'VTODO' } },
    },
  },
];

function displayNameOf(cal: DAVCalendar): string {
  const raw = cal.displayName;
  if (typeof raw === 'string' && raw.trim()) return raw;
  if (raw && typeof raw === 'object' && typeof (raw as { _cdata?: unknown })._cdata === 'string') {
    return (raw as { _cdata: string })._cdata;
  }
  return decodeURIComponent(cal.url.replace(/\/$/, '').split('/').pop() ?? cal.url);
}

const withSlash = (u: string) => (u.endsWith('/') ? u : `${u}/`);

export class NextcloudCalDav implements TodoStore {
  private dav?: DAVAccount;
  private readonly auth: string;

  constructor(readonly account: NextcloudAccount) {
    this.auth = authHeader(account);
  }

  private get headers() {
    return { authorization: this.auth };
  }

  /** PROPFIND current-user-principal -> calendar-home-set (skips /.well-known: RN fetch can't do redirect:'manual'). */
  async connect(): Promise<DAVAccount> {
    if (this.dav) return this.dav;
    this.dav = await createAccount({
      account: {
        serverUrl: `${this.account.server}/remote.php/dav/`,
        rootUrl: `${this.account.server}/remote.php/dav/`,
        accountType: 'caldav',
      },
      headers: this.headers,
    });
    if (!this.dav.homeUrl) throw new Error('CalDAV: no calendar home found');
    return this.dav;
  }

  /** Calendars whose supported-calendar-component-set includes VTODO. */
  async listTaskLists(): Promise<TaskListInfo[]> {
    const dav = await this.connect();
    const calendars = await fetchCalendars({ account: dav, headers: this.headers });
    return calendars
      .filter((c) => (c.components ?? []).includes('VTODO'))
      .map((c) => ({
        url: c.url,
        displayName: displayNameOf(c),
        color: c.calendarColor,
        ctag: c.ctag,
      }));
  }

  /** One REPORT calendar-query (VTODO) with calendar-data + getetag. */
  async listTodos(listUrl: string): Promise<TodoObject[]> {
    const objects = await fetchCalendarObjects({
      calendar: { url: withSlash(listUrl) },
      filters: VTODO_FILTER,
      useMultiGet: false,
      urlFilter: (u) => !u.endsWith('/'),
      headers: this.headers,
    });
    return objects
      .filter((o) => typeof o.data === 'string' && o.data.includes('BEGIN:VTODO'))
      .map((o) => ({ url: o.url, etag: o.etag ?? '', ics: o.data as string }));
  }

  async getTodo(url: string): Promise<TodoObject | null> {
    const res = await fetch(url, { headers: { Authorization: this.auth, Accept: 'text/calendar' } });
    if (res.status === 404) return null;
    if (!res.ok) throw new HttpError(`GET task failed (HTTP ${res.status})`, res.status);
    return { url, etag: res.headers.get('etag') ?? '', ics: await res.text() };
  }

  async createTodo(listUrl: string, uid: string, ics: string): Promise<{ url: string; etag?: string }> {
    const url = new URL(`${encodeURIComponent(uid)}.ics`, withSlash(listUrl)).href;
    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: this.auth,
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
    const res = await fetch(obj.url, {
      method: 'PUT',
      headers: {
        Authorization: this.auth,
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
    const res = await fetch(obj.url, {
      method: 'DELETE',
      headers: { Authorization: this.auth, 'If-Match': obj.etag },
    });
    if (res.status === 412) throw new PreconditionFailedError(obj.url);
    if (res.status === 404) return; // already gone: same end state
    if (!res.ok) throw new HttpError(`Deleting the task failed (HTTP ${res.status})`, res.status);
  }

  /**
   * MKCALENDAR for a new task list (VTODO only) at <calendar-home>/<slug>/. Returns its URL.
   * Not used by the app yet; the setup script creates the "Spike Test" list with it.
   */
  async createTaskList(displayName: string, slug: string): Promise<string> {
    const dav = await this.connect();
    const url = new URL(`${encodeURIComponent(slug)}/`, withSlash(dav.homeUrl!)).href;
    const responses = await makeCalendar({
      url,
      // tsdav wraps these in <c:mkcalendar><d:set><d:prop>.
      props: {
        'd:displayname': displayName,
        'c:supported-calendar-component-set': { 'c:comp': { _attributes: { name: 'VTODO' } } },
      },
      headers: this.headers,
    });
    const status = responses[0]?.status ?? 0;
    if (status && status >= 300) throw new HttpError(`MKCALENDAR failed (HTTP ${status})`, status);
    return url;
  }
}
