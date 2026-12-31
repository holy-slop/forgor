/**
 * A stand-in for a Nextcloud's sign-in, to try Login Flow v2 on the emulator without a real server.
 *
 *   npx tsx scripts/android/login-server.ts [port]    # 8300 by default
 *
 * In a debug build on the emulator, sign in at http://10.0.2.2:8300 (10.0.2.2 is this machine; release
 * builds refuse http://). Its page has a Grant Access button and asks for nothing. The account is "demo"
 * with one empty, read-only list and no Deck. Every value it hands out starts with "fake-", so that
 * `adb logcat -d | grep fake-` shows whether the app logged one.
 *
 *   curl -X POST localhost:8300/stand-in/grant    # grants access to the last login, without the browser
 *   curl -X POST localhost:8300/stand-in/expire   # forgets the app passwords: the app has to sign in again
 *
 * It listens on this machine only and keeps everything in memory. It prints requests without tokens.
 */
import { createServer, type IncomingMessage } from 'node:http';

const PORT = Number(process.argv[2] ?? 8300);
const USER = 'demo';
const HOME = `/remote.php/dav/calendars/${USER}/`;
const LIST = `${HOME}stand-in/`;

/** By their poll token; a login goes once its app password was handed out, as on a real server. */
const logins = new Map<string, { granted: boolean }>();
const passwords = new Set<string>();
let made = 0;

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
    [LIST, `<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Stand-in List</d:displayname>
      <c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set><cs:getctag>1</cs:getctag>
      <d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>`],
  ]);
}

async function textOf(request: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of request) text += chunk;
  return text;
}

type Answer = { status: number; type?: string; body?: string };
const json = (value: unknown, status = 200): Answer => ({ status, type: 'application/json', body: JSON.stringify(value) });
const html = (body: string): Answer => ({ status: 200, type: 'text/html; charset=utf-8', body: page(body) });

function answer(method: string, path: string, body: string, request: IncomingMessage): Answer {
  const origin = `http://${request.headers.host}`;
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
    const token = new URLSearchParams(body).get('token') ?? '';
    if (!logins.get(token)?.granted) return json([], 404);
    logins.delete(token);
    const appPassword = `fake-app-password-${made}`;
    passwords.add(appPassword);
    console.log('  the app password was handed out');
    return json({ server: origin, loginName: USER, appPassword });
  }
  if (method === 'POST' && path === '/stand-in/grant') return grant([...logins.values()].at(-1)) ? { status: 204 } : { status: 404 };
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
  if (method === 'REPORT') return { status: 207, type: 'application/xml', body: multistatus([]) };
  return { status: 404 };
}

createServer(async (request, response) => {
  const path = new URL(request.url!, 'http://stand-in').pathname;
  const { status, type, body } = answer(request.method!, path, await textOf(request), request);
  console.log(`${new Date().toISOString().slice(11, 19)} ${request.method} ${path} ${status}`);
  response.writeHead(status, type ? { 'Content-Type': type } : {}).end(body);
}).listen(PORT, '127.0.0.1', () => console.log(`Sign in at http://10.0.2.2:${PORT} in a debug build on the emulator.`));
