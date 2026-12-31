import type { DAVCalendar } from 'tsdav';
import { xml2js, type Element } from 'xml-js';

import { compareLists, nextOrder } from '../listOrder';
import { HttpError, toAppError } from '../errors';
import { runInSession } from '../session';
import type { CalDavClient } from './client';

import type { TaskListInfo, ListCollections } from './types';
export type { TaskListInfo, ListCollections } from './types';
export { compareLists, nextOrder } from '../listOrder';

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
export function slugOf(url: string): string {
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
  const rgb = /^#?([a-f\d]{6})(?:[a-f\d]{2})?$/i.exec(cal.calendarColor ?? '');
  return {
    url: cal.url,
    displayName: serverDisplayName ?? slugOf(cal.url),
    serverDisplayName,
    readOnly: false,
    color: rgb ? '#' + rgb[1].toUpperCase() : undefined,
    ctag: cal.ctag,
  };
}

type Input = Parameters<ListCollections['createList']>[0];
type Patch = Parameters<ListCollections['updateList']>[1];

export function listSlug(name: string) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-|-$/g, '');
  return `${base || 'list'}-${Math.floor(Math.random() * Number.MAX_SAFE_INTEGER).toString(36)}`;
}

export function listColor(value: string) {
  if (!/^#[a-f0-9]{6}$/i.test(value)) throw new Error('Invalid list color');
  return value.toUpperCase();
}

const ns = {
  d: 'DAV:', c: 'urn:ietf:params:xml:ns:caldav', a: 'http://apple.com/ns/ical/',
  cs: 'http://calendarserver.org/ns/', f: 'urn:forgor',
};
const declarations = Object.entries(ns).map(([key, uri]) => `xmlns:${key}="${uri}"`).join(' ');
const xml = (tag: string, body: string) => `<${tag} ${declarations}>${body}</${tag}>`;
const escapeText = (s: string) => s
  .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const findLists = xml('d:propfind', `<d:prop><d:resourcetype/><d:displayname/>
  <c:supported-calendar-component-set/><a:calendar-color/><a:calendar-order/>
  <cs:getctag/><f:list-icon/><d:current-user-privilege-set/>
  <d:owner/><d:current-user-principal/></d:prop>`);

function changes(patch: Patch, create = false) {
  let set = '';
  if (patch.displayName !== undefined) set += `<d:displayname>${escapeText(patch.displayName)}</d:displayname>`;
  if (patch.color !== undefined) set += `<a:calendar-color>${listColor(patch.color)}FF</a:calendar-color>`;
  if (patch.order !== undefined) {
    if (!Number.isSafeInteger(patch.order)) throw new Error('Invalid list order');
    set += `<a:calendar-order>${patch.order}</a:calendar-order>`;
  }
  if (patch.icon) set += `<f:list-icon>${escapeText(patch.icon)}</f:list-icon>`;
  if (create) set += '<c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>';
  const remove = !create && 'icon' in patch && !patch.icon;
  return (set ? `<d:set><d:prop>${set}</d:prop></d:set>` : '') +
    (remove ? '<d:remove><d:prop><f:list-icon/></d:prop></d:remove>' : '');
}

/** Finds the calendar's objects of one kind, by address only: the server answers it from its index, without reading them. */
const findObjects = (component: string) => xml('c:calendar-query', `<d:prop><d:getetag/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="${component}"/></c:comp-filter></c:filter>`);
/** What a calendar can hold beside reminders, as far as Nextcloud's own apps and most clients go (docs/conflicts.md #56). */
const OTHER_COMPONENTS = ['VEVENT', 'VJOURNAL'];

// Resolve prefixes in scope, including Sabre's per-property xmlns:x1 declarations.
function qualify(node: Element, inherited: Record<string, string>) {
  const scope = { ...inherited };
  for (const [key, value] of Object.entries(node.attributes ?? {})) {
    if (key === 'xmlns' || key.startsWith('xmlns:')) scope[key.slice(6)] = String(value);
  }
  if (node.name) {
    const [prefix, local] = node.name.includes(':') ? node.name.split(':') : ['', node.name];
    const known = Object.entries(ns).find(([, uri]) => uri === scope[prefix]);
    node.name = `${known?.[0] ?? '?'}:${local}`;
  }
  for (const child of node.elements ?? []) qualify(child, scope);
}
const children = (node: Element | undefined, name: string) =>
  node?.elements?.filter(e => e.name === name) ?? [];
const value = (node?: Element) => node?.elements?.map(e => e.text ?? e.cdata ?? '').join('');
const invalid = () => new HttpError('Invalid DAV response', 502);

function responses(body: string) {
  let doc: Element;
  try {
    doc = xml2js(body, { compact: false }) as Element;
    qualify(doc, {});
  } catch {
    throw invalid();
  }
  const root = children(doc, 'd:multistatus')[0];
  if (!root) throw invalid();
  return children(root, 'd:response');
}

function checkStatus(status: Element) {
  const code = Number(value(status)?.trim().match(/^HTTP\/\S+\s+(\d{3})\b/)?.[1]);
  if (!code) throw invalid();
  if (code < 200 || code >= 300) throw new HttpError(`DAV property failed (HTTP ${code})`, code);
}

function collectionUrl(home: string, href: string) {
  const url = new URL(href, home).href;
  if (!url.startsWith(home) || !/^[^/?#]+\/?$/.test(url.slice(home.length)) || /%2f|%5c/i.test(url.slice(home.length))) {
    throw new Error('Invalid calendar target');
  }
  return url.endsWith('/') ? url : url + '/';
}

function parseList(row: Element, home: string): TaskListInfo[] {
  let url: string;
  try {
    url = collectionUrl(home, value(children(row, 'd:href')[0]) ?? '');
  } catch {
    // Ignore unrelated or malformed discovery rows. Writes still reject unsafe targets.
    return [];
  }
  const props = children(row, 'd:propstat').flatMap(stat => {
    const status = children(stat, 'd:status')[0];
    if (value(status)?.match(/^\s*HTTP\/\S+\s+404\b/)) return [];
    checkStatus(status);
    return children(stat, 'd:prop');
  });
  const get = (name: string) => props.flatMap(p => children(p, name))[0];
  const components = children(get('c:supported-calendar-component-set'), 'c:comp').map(c => String(c.attributes?.name));
  if (!children(get('d:resourcetype'), 'c:calendar').length || !components.includes('VTODO')) return [];
  if (slugOf(url).startsWith('app-generated--')) return [];
  const privileges = children(get('d:current-user-privilege-set'), 'd:privilege');
  const order = value(get('a:calendar-order'))?.trim();
  const principal = (name: string) => value(children(get(name), 'd:href')[0])?.trim().replace(/\/$/, '');
  const owner = principal('d:owner');
  const user = principal('d:current-user-principal');
  return [{
    ...taskListInfoOf({ url, displayName: value(get('d:displayname')),
      calendarColor: value(get('a:calendar-color'))?.trim(), ctag: value(get('cs:getctag')) }),
    readOnly: !privileges.some(p => children(p, 'd:write').length || children(p, 'd:write-content').length),
    order: order && Number.isSafeInteger(Number(order)) ? Number(order) : undefined,
    icon: value(get('f:list-icon'))?.trim() || undefined,
    components,
    ...(owner && user && owner !== user ? { shared: true as const } : {}),
  }];
}

export class CalDavCollections implements ListCollections {
  constructor(private readonly client: CalDavClient) {}

  private async home() {
    try {
      const home = await this.client.homeUrl();
      if (new URL(home).origin !== new URL(this.client.account.server).origin) throw invalid();
      return new URL(home).href;
    } catch (error) {
      throw toAppError(error);
    }
  }

  private async send(method: string, url: string, body?: string) {
    const response = await this.client.fetch(url, {
      method, body, redirect: 'error',
      headers: {
        ...this.client.headers,
        ...(body ? { 'Content-Type': 'application/xml; charset=utf-8' } : {}),
        ...(method === 'PROPFIND' || method === 'REPORT' ? { Depth: '1' } : {}),
      },
    });
    if (!response.ok) throw new HttpError(`${method} failed (HTTP ${response.status})`, response.status);
    return response;
  }

  private async request(method: string, url: string, body?: string) {
    try {
      const response = await this.send(method, url, body);
      if (method === 'PROPFIND') return responses(await response.text()).flatMap(row => parseList(row, url)).sort(compareLists);
      if (response.status === 207) {
        const rows = responses(await response.text());
        if (!rows.length) throw invalid();
        for (const row of rows) {
          const statuses = [...children(row, 'd:status'), ...children(row, 'd:propstat').map(s => children(s, 'd:status')[0])];
          if (!statuses.length) throw invalid();
          statuses.forEach(checkStatus);
        }
      }
      return [];
    } catch (error) {
      throw toAppError(error);
    }
  }

  async listTaskLists() {
    return this.request('PROPFIND', await this.home(), findLists);
  }

  private async readBack(url: string) {
    const list = (await runInSession(this.client.account.session, () => this.listTaskLists())).find(item => item.url === url);
    if (!list) throw new HttpError('Task list missing after write', 404);
    return list;
  }

  private async make(slug: string, input: Patch) {
    const url = collectionUrl(await this.home(), encodeURIComponent(slug) + '/');
    await this.request('MKCALENDAR', url, xml('c:mkcalendar', changes(input, true)));
    return url;
  }

  // Fixed slug for nc:setup only.
  createTaskList(displayName: string, slug: string) {
    return this.make(slug, { displayName });
  }

  async createList(input: Input, slug?: string) {
    const order = input.order ?? nextOrder(await this.listTaskLists());
    const url = await this.make(slug ?? listSlug(input.displayName), { ...input, order });
    // Nextcloud can accept MKCALENDAR while silently dropping dead properties.
    return input.icon ? this.updateList(url, { icon: input.icon }) : this.readBack(url);
  }

  async updateList(url: string, patch: Patch) {
    const target = collectionUrl(await this.home(), url);
    const body = changes(patch);
    if (body) await this.request('PROPPATCH', target, xml('d:propertyupdate', body));
    return this.readBack(target);
  }

  /** One request for each kind; any object in an answer counts, whatever its row says. An answer that can't be read throws. */
  async holdsOther(url: string) {
    const target = collectionUrl(await this.home(), url);
    try {
      for (const component of OTHER_COMPONENTS) {
        const response = await this.send('REPORT', target, findObjects(component));
        if (responses(await response.text()).length) return true;
      }
      return false;
    } catch (error) {
      throw toAppError(error);
    }
  }

  async deleteList(url: string) {
    // Nextcloud normally moves this to trash, recoverable in the web UI.
    await this.request('DELETE', collectionUrl(await this.home(), url));
  }
}
