import { accountFetch } from '../session';
import { ConflictError, HttpError } from '../errors';
import { createAccount, type DAVAccount } from 'tsdav';

import { authHeader, type NextcloudAccount } from '../account';

/**
 * CalDAV access to Nextcloud task lists (calendars that support VTODO), in three parts:
 * - `client.ts` (this file): the connection shared by the others: the Authorization header and
 *   discovery of the calendar home (cached);
 * - `collections.ts`: the task lists themselves (discovery, creation);
 * - `objects.ts`: the tasks in a list (the `TodoStore` the sync controller uses).
 *
 * Transport: tsdav (PROPFIND / REPORT / MKCALENDAR, XML via xml-js + sax, no DOMParser) for
 * discovery and listing; plain `fetch` for GET / PUT / DELETE so the conditional headers are
 * explicit.
 *
 * No write guard anywhere here: the app writes to every list. The agents' Node scripts wrap the
 * store in scripts/lib/testScope.ts, which refuses writes outside "Spike Test" lists.
 */
export class CalDavClient {
  private dav?: DAVAccount;
  /** Value of the `Authorization` header (Basic, login name + app password). */
  readonly authorization: string;
  readonly fetch: typeof globalThis.fetch;

  constructor(readonly account: NextcloudAccount) {
    this.authorization = authHeader(account);
    this.fetch = accountFetch(account);
  }

  /** Reject before tsdav can embed a raw body or obscure the status. */
  readonly davFetch: typeof globalThis.fetch = async (url, init) => {
    const response = await this.fetch(url, init);
    if (!response.ok) throw new HttpError(`CalDAV request failed (HTTP ${response.status})`, response.status);
    return response;
  };

  /** Headers for tsdav calls. */
  get headers(): Record<string, string> {
    return { authorization: this.authorization };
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
      fetch: this.davFetch,
    });
    if (!this.dav.homeUrl) throw new Error('CalDAV: no calendar home found');
    return this.dav;
  }

  /** Absolute URL of the calendar home, with a trailing slash. */
  async homeUrl(): Promise<string> {
    return withSlash((await this.connect()).homeUrl!);
  }
}

export class PreconditionFailedError extends ConflictError {
  constructor(readonly url: string) {
    super('The task was changed on the server (HTTP 412)');
    this.name = 'PreconditionFailedError';
  }
}

export const withSlash = (u: string) => (u.endsWith('/') ? u : `${u}/`);
