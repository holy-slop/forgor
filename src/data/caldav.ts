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
 * Safety: every write (PUT / DELETE) must target the one writable list given to the constructor;
 * anything else throws WriteNotAllowedError before a request is made.
 */

export interface TaskListInfo {
  url: string;
  displayName: string;
  color?: string;
  ctag?: string;
  writable: boolean;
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

export class WriteNotAllowedError extends Error {
  constructor() {
    super('Refused: writes are only allowed in the test task list');
    this.name = 'WriteNotAllowedError';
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

  /**
   * @param writableListSlug the last path segment of the only list this client may write to,
   *   e.g. "spike-test" for <calendar-home>/spike-test/.
   */
  constructor(
    readonly account: NextcloudAccount,
    private readonly writableListSlug: string,
  ) {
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

  /** Absolute URL of the writable test list (may not exist yet). */
  async writableListUrl(): Promise<string> {
    const dav = await this.connect();
    return new URL(`${this.writableListSlug}/`, withSlash(dav.homeUrl!)).href;
  }

  private async assertWritable(url: string): Promise<void> {
    const allowed = await this.writableListUrl();
    const target = new URL(url, allowed).href;
    if (!target.startsWith(allowed)) throw new WriteNotAllowedError();
  }

  /** Calendars whose supported-calendar-component-set includes VTODO. */
  async listTaskLists(): Promise<TaskListInfo[]> {
    const dav = await this.connect();
    const writable = await this.writableListUrl();
    const calendars = await fetchCalendars({ account: dav, headers: this.headers });
    return calendars
      .filter((c) => (c.components ?? []).includes('VTODO'))
      .map((c) => ({
        url: c.url,
        displayName: displayNameOf(c),
        color: c.calendarColor,
        ctag: c.ctag,
        writable: withSlash(c.url) === writable,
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
    await this.assertWritable(listUrl);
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
    await this.assertWritable(obj.url);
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
    await this.assertWritable(obj.url);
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
   * MKCALENDAR for the test list: tasks only (VTODO). Only the setup script calls this, after the
   * user agreed to it. Refuses any slug other than the writable one.
   */
  async createTestList(displayName: string): Promise<string> {
    const url = await this.writableListUrl();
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
