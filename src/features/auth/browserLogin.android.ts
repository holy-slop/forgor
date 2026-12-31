import * as WebBrowser from 'expo-web-browser';

import { authHeader, HttpError, normalizeServer, type NextcloudAccount } from '../../data/account';
import { APP_USER_AGENT } from '../../data/config';
import { askLoginFlow, LOGIN_CANCELLED, LoginFlowError, revokeAppPassword, startLoginFlow, type LoginFlowStart } from '../../data/loginFlow';
import { onForeground } from '../../platform/appState';

const LIMIT_MS = 20 * 60 * 1000;
const PAUSE_MS = 2000;
/** An answer that takes longer than this may never come: the connection can die while the app is away. */
const LATE_MS = 15_000;

/**
 * Login Flow v2 on Android: the user signs in on their Nextcloud's own page in the browser and grants
 * access; the app only ever receives an app password, never the user's password.
 *
 * Android neither tells the app that the browser was closed nor lets it close it, so coming back means
 * nothing: only access granted, `lifetime` aborting (Cancel) or 20 minutes end the login. Android also
 * stops the app's timers while the browser covers it, so it asks again as soon as it is back.
 */
export async function browserLogin(input: string, lifetime?: AbortSignal): Promise<NextcloudAccount> {
  const server = secureServer(input);
  if (lifetime?.aborted) throw new Error(LOGIN_CANCELLED);
  const ended = new AbortController();
  let end!: (reason: string) => void;
  const over = new Promise<never>((_, reject) => {
    end = reason => {
      ended.abort();
      reject(new Error(reason));
    };
  });
  const cancel = () => end(LOGIN_CANCELLED);
  lifetime?.addEventListener('abort', cancel);
  const timeout = setTimeout(() => end('You didn’t grant access within 20 minutes. Try again.'), LIMIT_MS);
  try {
    return await Promise.race([signIn(server, ended.signal), over]);
  } finally {
    clearTimeout(timeout);
    lifetime?.removeEventListener('abort', cancel);
    ended.abort();
  }
}

async function signIn(server: string, ended: AbortSignal): Promise<NextcloudAccount> {
  const answered = await startLoginFlow(server, APP_USER_AGENT, ended, checkMoved(server)).catch(explain);
  const start = { ...answered, loginUrl: usable(answered.loginUrl, server), pollEndpoint: usable(answered.pollEndpoint, server) };
  if (ended.aborted) throw new Error(LOGIN_CANCELLED);
  await WebBrowser.openBrowserAsync(start.loginUrl).catch(() => {
    throw new Error('Forgor couldn’t open a browser. Install or turn on one, then try again.');
  });
  return whenGranted(start, ended);
}

/** Asks every two seconds, and at once when the app comes back, until access was granted or the login has `ended`. */
function whenGranted(start: LoginFlowStart, ended: AbortSignal): Promise<NextcloudAccount> {
  return new Promise((resolve, reject) => {
    if (ended.aborted) return;
    let next: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    const askIn = (ms: number) => {
      clearTimeout(next);
      next = setTimeout(ask, ms);
    };
    function ask() {
      const n = ++asked;
      askIn(LATE_MS);
      const again = () => { if (n === asked && !ended.aborted) askIn(PAUSE_MS); };
      // Never aborted: the server gives the account only once, and this may be the request that gets it.
      askLoginFlow(start).then(account => {
        if (!account) again();
        else if (ended.aborted) revokeAppPassword(account, authHeader(account)).catch(() => {});
        else resolve(account);
      }, error => {
        if (isUnreachable(error) || isPassing(error)) again();
        else reject(isNoJson(error) ? new Error('Forgor couldn’t read this server’s answer. Try again.') : error);
      });
    }
    const stopWatching = onForeground(ask);
    ended.addEventListener('abort', () => {
      clearTimeout(next);
      stopWatching();
    }, { once: true });
    ask();
  });
}

/** http:// only in a debug build, and only to the stand-in on the development machine (`scripts/android/login-server.ts`). */
const isSecure = ({ protocol, hostname }: URL) => protocol === 'https:'
  || (__DEV__ && protocol === 'http:' && ['localhost', '10.0.2.2'].includes(hostname));

function parse(address: string): URL | undefined {
  try {
    return new URL(address);
  } catch {
    return undefined;
  }
}

function secureServer(input: string): string {
  const server = normalizeServer(input);
  const url = parse(server);
  if (!url?.hostname || url.username || url.password) throw new Error('Enter an address like cloud.example.com.');
  if (!isSecure(url)) throw new Error('Forgor needs a secure address (https://).');
  return server;
}

/** Host names are the same with and without the root's dot; `URL` has made them lower case. */
const hostOf = ({ hostname }: URL) => hostname.replace(/\.$/, '');

/**
 * Lists don't sync through a redirect to another host, so the user has to enter that one. Looked at
 * before the answer itself, which is often an error: a redirect can turn the POST into a GET.
 */
const checkMoved = (server: string) => ({ url }: Response) => {
  const now = parse(url);
  if (now && hostOf(now) !== hostOf(new URL(server))) {
    const host = now.host.replace(/\.(?=:|$)/, '');
    // Nextcloud can be in a folder of the server. Another page doesn't say in which.
    const folder = /^(.*?)(?:\/index\.php)?\/login\/v2\/?$/.exec(now.pathname)?.[1] ?? '';
    throw new LoginFlowError(`This server is now at ${host + folder}. Enter that address.`);
  }
};

/**
 * An address the server answered with (the page to open, where to ask), as the app uses it. Behind a proxy
 * that ends TLS a server may think it is at http://, perhaps with an internal port: then the typed address
 * counts. Another host over https:// is one the server chose (`overwritehost`).
 */
function usable(answered: string, server: string): string {
  const url = parse(answered);
  const typed = new URL(server);
  if (url?.protocol === 'http:' && hostOf(url) === hostOf(typed)) return typed.origin + url.pathname + url.search;
  if (url && isSecure(url)) return url.href;
  throw new Error('This server answered with an address that isn’t secure (https://). Its administrator can correct that.');
}

const isNoJson = (error: unknown) => (error as { name?: unknown } | undefined)?.name === 'SyntaxError';

/** `fetch` failed without an answer. What it says names the server. */
const isUnreachable = (error: unknown) => !(error instanceof HttpError || error instanceof LoginFlowError) && !isNoJson(error);

/** The server, or a proxy before it, can't answer just now. */
const isPassing = (error: unknown) => error instanceof HttpError && (error.status === 408 || error.status === 429 || error.status >= 500);

function explain(error: unknown): never {
  if (isUnreachable(error)) throw new Error('Forgor couldn’t reach this server. Check the address and your connection.');
  if (isNoJson(error)) throw new Error('This doesn’t look like a Nextcloud server. Check the address.');
  throw error;
}
