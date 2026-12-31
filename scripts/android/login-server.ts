/**
 * A stand-in for a Nextcloud's sign-in, to try Login Flow v2 on the emulator without a real server.
 *
 *   npx tsx scripts/android/login-server.ts [port]    # 8300 by default
 *
 * In a debug build on the emulator, sign in at http://10.0.2.2:8300 (10.0.2.2 is this machine; release
 * builds refuse http://). Its page has a Grant Access button and asks for nothing. The account is "demo"
 * with read-only lists and with boards, all in colours that servers may give and Android can't read, or none.
 * Every value it hands out starts with "fake-", so that `adb logcat -d | grep fake-` shows whether the app
 * logged one.
 *
 *   curl -X POST localhost:8300/stand-in/grant    # grants access to the last login, without the browser
 *   curl -X POST localhost:8300/stand-in/expire   # forgets the app passwords: the app has to sign in again
 *   curl -X POST 'localhost:8300/stand-in/busy?polls=3'    # answers the next three polls with 503
 *   curl -X POST 'localhost:8300/stand-in/links?to=http://10.0.2.2:9'    # names this address in its answers, as
 *                                                                        # behind a proxy or with a second name
 *
 * It listens on this machine only and keeps everything in memory. It prints requests without tokens.
 */
import { createServer, type IncomingMessage } from 'node:http';

import { MemoryDeckServer } from '../../src/data/deck/memoryServer';
import type { DeckRequest } from '../../src/data/deck/transport';
import { HttpError } from '../../src/data/errors';

const PORT = Number(process.argv[2] ?? 8300);
const USER = 'demo';
const HOME = `/remote.php/dav/calendars/${USER}/`;

/** By their poll token; a login goes once its app password was handed out, as on a real server. */
const logins = new Map<string, { granted: boolean }>();
const passwords = new Set<string>();
let made = 0;
/** Polls still to be answered with 503. */
let busy = 0;
/** What it thinks its address is, if not the one it was asked at. */
let links: string | undefined;

const ODD_COLORS = ['', null, 'abc', '#abc', '12345', 'red', 'FF0000FF'];
const lists = ODD_COLORS.map((color, i) => ({ path: `${HOME}list-${i}/`, name: `List ${JSON.stringify(color)}`, color }));
const deck = new MemoryDeckServer();
for (const color of ODD_COLORS as string[]) {
  const name = JSON.stringify(color);
  const board = deck.addBoard({ title: `Board ${name}`, color, labels: [{ title: `tag ${name}`, color }] });
  const labelIds = deck.board(board)!.labels.map(label => label.id);
  deck.addCard(deck.addStack(board, { title: 'To do', order: 0 }), { title: `Card ${name}`, labelIds });
}
/** A reminder in the first list with every board's tag. */
const REMINDER = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Stand-in//EN', 'BEGIN:VTODO', 'UID:stand-in', 'DTSTAMP:20261201T090000Z',
  'SUMMARY:Reminder', `CATEGORIES:${ODD_COLORS.map(color => `tag ${JSON.stringify(color)}`).join(',')}`, 'END:VTODO', 'END:VCALENDAR'].join('\r\n');

const page = (body: string) => `<!doctype html><meta name="viewport" content="width=device-width"><title>Stand-in</title>
<body style="font: 18px sans-serif; padding: 24px"><h1>Login stand-in</h1>${body}`;

const multistatus = (rows: [href: string, props: string][]) => `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">${rows.map(([href, props]) =>
    `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`).join('')}</d:multistatus>`;

/** Discovery, then the listing of the home. */
function propfind(path: string): string {
  if (path !== HOME) {
    return multistatus([[path, `<d:current-user-principal><d:href>/remote.php/dav/principals/users/${USER}/</d:href></d:current-user-principal>
      <c:calendar-home-set><d:href>${HOME}</d:href></c:calendar-home-set>`]]);
  }
  return multistatus([
    [HOME, '<d:resourcetype><d:collection/></d:resourcetype>'],
    ...lists.map(({ path: href, name, color }): [string, string] => [href, `<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
      <d:displayname>${name}</d:displayname>${color === null ? '' : `<a:calendar-color xmlns:a="http://apple.com/ns/ical/">${color}</a:calendar-color>`}
      <c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set><cs:getctag>1</cs:getctag>
      <d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>`]),
  ]);
}

/** Deck's REST and OCS interfaces, over the memory server the tests use. */
function deckAnswer(method: string, url: string, body: string): Answer | undefined {
  const [, base, path] = /^(\/index\.php\/apps\/deck\/api\/v1\.0|\/ocs\/v2\.php)(\/.*)$/.exec(url) ?? [];
  if (!base) return undefined;
  const api = base.startsWith('/ocs') ? 'ocs' : 'rest';
  try {
    const data = deck.serve({ api, method: method as DeckRequest['method'], path, body: body ? JSON.parse(body) : undefined });
    return json(api === 'ocs' ? { ocs: { meta: { status: 'ok', statuscode: 200 }, data } } : data);
  } catch (error) {
    return { status: error instanceof HttpError ? error.status : 500 };
  }
}

async function textOf(request: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of request) text += chunk;
  return text;
}

type Answer = { status: number; type?: string; body?: string };
const json = (value: unknown, status = 200): Answer => ({ status, type: 'application/json', body: JSON.stringify(value) });
const html = (body: string): Answer => ({ status: 200, type: 'text/html; charset=utf-8', body: page(body) });

function answer(method: string, url: URL, body: string, request: IncomingMessage): Answer {
  const path = url.pathname;
  const origin = links ?? `http://${request.headers.host}`;
  const grant = (login: { granted: boolean } | undefined) => {
    if (login) login.granted = true;
    return login !== undefined;
  };
  if (method === 'POST' && path === '/index.php/login/v2') {
    const token = `fake-poll-token-${++made}`;
    logins.set(token, { granted: false });
    console.log(`  a login begins for ${request.headers['user-agent']}`);
    return json({ login: `${origin}/login/v2/flow/${made}`, poll: { token, endpoint: `${origin}/login/v2/poll` } });
  }
  if (path.startsWith('/login/v2/flow/')) {
    const token = `fake-poll-token-${path.slice('/login/v2/flow/'.length)}`;
    if (method === 'GET') return html('<p>An app asks for access as “demo”.</p><form method="post"><button style="font: inherit; padding: 12px">Grant Access</button></form>');
    return html(grant(logins.get(token)) ? '<p>Access granted. You can close this page.</p>' : '<p>This login is over.</p>');
  }
  if (method === 'POST' && path === '/login/v2/poll') {
    if (busy > 0) {
      busy--;
      return { status: 503 };
    }
    const token = new URLSearchParams(body).get('token') ?? '';
    if (!logins.get(token)?.granted) return json([], 404);
    logins.delete(token);
    const appPassword = `fake-app-password-${made}`;
    passwords.add(appPassword);
    console.log('  the app password was handed out');
    return json({ server: origin, loginName: USER, appPassword });
  }
  if (method === 'POST' && path === '/stand-in/grant') return grant([...logins.values()].at(-1)) ? { status: 204 } : { status: 404 };
  if (method === 'POST' && path === '/stand-in/busy') {
    busy = Number(url.searchParams.get('polls') ?? 1);
    return { status: 204 };
  }
  if (method === 'POST' && path === '/stand-in/links') {
    links = url.searchParams.get('to') || undefined;
    return { status: 204 };
  }
  if (method === 'POST' && path === '/stand-in/expire') {
    passwords.clear();
    return { status: 204 };
  }

  const [name, password] = Buffer.from((request.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString().split(':');
  if (name !== USER || !passwords.has(password)) return { status: 401 };
  if (method === 'DELETE' && path === '/ocs/v2.php/core/apppassword') {
    passwords.delete(password);
    return json({});
  }
  if (method === 'PROPFIND') return { status: 207, type: 'application/xml', body: propfind(path) };
  if (method === 'REPORT') return { status: 207, type: 'application/xml', body: multistatus(path === lists[0].path
    ? [[`${path}stand-in.ics`, `<d:getetag>"1"</d:getetag><c:calendar-data>${REMINDER.replaceAll('"', '&quot;')}</c:calendar-data>`]] : []) };
  return deckAnswer(method, path + url.search, body) ?? { status: 404 };
}

createServer(async (request, response) => {
  const url = new URL(request.url!, 'http://stand-in');
  const { status, type, body } = answer(request.method!, url, await textOf(request), request);
  console.log(`${new Date().toISOString().slice(11, 19)} ${request.method} ${url.pathname} ${status}`);
  response.writeHead(status, type ? { 'Content-Type': type } : {}).end(body);
}).listen(PORT, '127.0.0.1', () => console.log(`Sign in at http://10.0.2.2:${PORT} in a debug build on the emulator.`));
