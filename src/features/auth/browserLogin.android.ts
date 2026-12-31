import * as WebBrowser from 'expo-web-browser';

import { authHeader, HttpError, normalizeServer, type NextcloudAccount } from '../../data/account';
import { APP_USER_AGENT } from '../../data/config';
import { askLoginFlow, LOGIN_CANCELLED, revokeAppPassword, startLoginFlow, type LoginFlowStart } from '../../data/loginFlow';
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
  const start = await startLoginFlow(server, APP_USER_AGENT, ended).catch(explain);
  checkAnswer(start);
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
        if (isUnreachable(error)) again();
        else reject(error);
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

/** The server names the page to open and where to ask: both must be its own, and secure. */
function checkAnswer({ server, loginUrl, pollEndpoint }: LoginFlowStart): void {
  for (const url of [parse(loginUrl), parse(pollEndpoint)]) {
    if (!url || !isSecure(url)) {
      throw new Error('This server answered with an address that isn’t secure (https://). Its administrator can correct that.');
    }
    if (url.hostname !== new URL(server).hostname) {
      throw new Error('This server answered with another server’s address. Enter the address you use in your browser.');
    }
  }
}

const isNoJson = (error: unknown) => (error as { name?: unknown } | undefined)?.name === 'SyntaxError';

/** `fetch` failed without an answer. What it says names the server. */
const isUnreachable = (error: unknown) => !(error instanceof HttpError) && !isNoJson(error)
  && !(error instanceof Error && error.message.startsWith('Login flow'));

function explain(error: unknown): never {
  if (isUnreachable(error)) throw new Error('Forgor couldn’t reach this server. Check the address and your connection.');
  if (isNoJson(error)) throw new Error('This doesn’t look like a Nextcloud server. Check the address.');
  throw error;
}
