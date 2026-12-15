import { fetchCalendars, makeCalendar, type DAVCalendar } from 'tsdav';

import { HttpError } from '../account';
import type { CalDavClient } from './client';

/** A task list: a CalDAV calendar whose supported components include VTODO. */
export interface TaskListInfo {
  url: string;
  /**
   * What the UI shows: the server's display name, or the URL's last segment when the server has
   * none. Never use it to decide what a script may write to; use `serverDisplayName`.
   */
  displayName: string;
  /** The DAV displayname exactly as the server sent it; undefined when it is missing or blank. */
  serverDisplayName?: string;
  color?: string;
  ctag?: string;
}

/** The displayname property as text (tsdav gives a string, or `{ _cdata }` for CDATA). */
function rawDisplayName(cal: DAVCalendar): string | undefined {
  const raw: unknown = cal.displayName;
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && typeof (raw as { _cdata?: unknown })._cdata === 'string') {
    return (raw as { _cdata: string })._cdata;
  }
  return undefined;
}

/** The URL's last path segment, decoded when it is valid percent-encoding. */
function slugOf(url: string): string {
  const segment = url.replace(/\/$/, '').split('/').pop() || url;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Maps one tsdav calendar to a TaskListInfo (exported for tests). */
export function taskListInfoOf(cal: DAVCalendar): TaskListInfo {
  const name = rawDisplayName(cal);
  const serverDisplayName = name !== undefined && name.trim() !== '' ? name : undefined;
  return {
    url: cal.url,
    displayName: serverDisplayName ?? slugOf(cal.url),
    serverDisplayName,
    color: cal.calendarColor,
    ctag: cal.ctag,
  };
}

/** The account's task lists (the collections themselves, not the tasks in them). */
export class CalDavCollections {
  constructor(private readonly client: CalDavClient) {}

  /** Calendars whose supported-calendar-component-set includes VTODO. */
  async listTaskLists(): Promise<TaskListInfo[]> {
    const dav = await this.client.connect();
    const calendars = await fetchCalendars({ account: dav, headers: this.client.headers });
    return calendars.filter((c) => (c.components ?? []).includes('VTODO')).map(taskListInfoOf);
  }

  /**
   * MKCALENDAR for a new task list (VTODO only) at <calendar-home>/<slug>/. Returns its URL.
   * Not used by the app yet; the setup script creates the "Spike Test" list with it.
   */
  async createTaskList(displayName: string, slug: string): Promise<string> {
    const url = new URL(`${encodeURIComponent(slug)}/`, await this.client.homeUrl()).href;
    const responses = await makeCalendar({
      url,
      // tsdav wraps these in <c:mkcalendar><d:set><d:prop>.
      props: {
        'd:displayname': displayName,
        'c:supported-calendar-component-set': { 'c:comp': { _attributes: { name: 'VTODO' } } },
      },
      headers: this.client.headers,
    });
    const status = responses[0]?.status ?? 0;
    if (status && status >= 300) throw new HttpError(`MKCALENDAR failed (HTTP ${status})`, status);
    return url;
  }
}
