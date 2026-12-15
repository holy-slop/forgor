import { fetchCalendars, makeCalendar, type DAVCalendar } from 'tsdav';

import { HttpError } from '../account';
import type { CalDavClient } from './client';

/** A task list: a CalDAV calendar whose supported components include VTODO. */
export interface TaskListInfo {
  url: string;
  displayName: string;
  color?: string;
  ctag?: string;
}

function displayNameOf(cal: DAVCalendar): string {
  const raw = cal.displayName;
  if (typeof raw === 'string' && raw.trim()) return raw;
  if (raw && typeof raw === 'object' && typeof (raw as { _cdata?: unknown })._cdata === 'string') {
    return (raw as { _cdata: string })._cdata;
  }
  return decodeURIComponent(cal.url.replace(/\/$/, '').split('/').pop() ?? cal.url);
}

/** The account's task lists (the collections themselves, not the tasks in them). */
export class CalDavCollections {
  constructor(private readonly client: CalDavClient) {}

  /** Calendars whose supported-calendar-component-set includes VTODO. */
  async listTaskLists(): Promise<TaskListInfo[]> {
    const dav = await this.client.connect();
    const calendars = await fetchCalendars({ account: dav, headers: this.client.headers });
    return calendars
      .filter((c) => (c.components ?? []).includes('VTODO'))
      .map((c) => ({
        url: c.url,
        displayName: displayNameOf(c),
        color: c.calendarColor,
        ctag: c.ctag,
      }));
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
