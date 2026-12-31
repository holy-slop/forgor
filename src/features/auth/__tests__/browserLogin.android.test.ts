import { AppState, type AppStateStatus } from 'react-native';
import * as browser from 'expo-web-browser';

import { browserLogin } from '../browserLogin';

/** The browser login on Android, over the real Login Flow and a server that is `fetch`. */

jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(), dismissBrowser: jest.fn(() => undefined) }));

const SERVER = 'https://cloud.example.com';
const ACCOUNT = { server: SERVER, loginName: 'demo', appPassword: 'app-1' };
const flow = () => ({ login: `${SERVER}/login/v2/flow/1`, poll: { token: 'token-1', endpoint: `${SERVER}/login/v2/poll` } });
const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const GRANTED = () => answer(200, { server: SERVER, loginName: 'demo', appPassword: 'app-1' });

type Handler = () => Response | Promise<Response>;
let start: Handler;
let poll: Handler;
const requests: { method: string; url: string; headers: Record<string, string> }[] = [];
const count = (path: string) => requests.filter(r => r.url.endsWith(path)).length;
const polls = () => count('/login/v2/poll');
const revoked = () => count('/core/apppassword');
let appState: (state: AppStateStatus) => void;

beforeEach(() => {
  jest.useFakeTimers();
  requests.length = 0;
  start = () => answer(200, flow());
  poll = () => answer(404);
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    requests.push({ url: String(url), method: init!.method!, headers: init!.headers as Record<string, string> });
    if (String(url).endsWith('/index.php/login/v2')) return start();
    if (String(url).endsWith('/poll')) return poll();
    return answer(200);
  });
  const listeners = new Set<(state: AppStateStatus) => void>();
  appState = state => listeners.forEach(l => l(state));
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
    listeners.add(listener as (state: AppStateStatus) => void);
    return { remove: () => { listeners.delete(listener as (state: AppStateStatus) => void); } } as never;
  });
  jest.mocked(browser.openBrowserAsync).mockReset().mockResolvedValue({ type: 'opened' } as never);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const pass = (ms = 0) => jest.advanceTimersByTimeAsync(ms);
/** A login under way, with how it ended once it has. */
function login(input = 'cloud.example.com', lifetime?: AbortSignal) {
  const seen: { account?: unknown; error?: string } = {};
  void browserLogin(input, lifetime).then(account => { seen.account = account; }, error => { seen.error = error.message; });
  return seen;
}

test('an opened browser is no answer: polling goes on until access is granted, and nothing tries to close the browser', async () => {
  const seen = login();
  await pass(10_000);
  expect(browser.openBrowserAsync).toHaveBeenCalledWith(`${SERVER}/login/v2/flow/1`);
  expect(requests[0].headers['User-Agent']).toBe('Forgor (Android)');
  expect(polls()).toBeGreaterThan(3);
  expect(seen).toEqual({});
  poll = GRANTED;
  await pass(2000);
  expect(seen).toEqual({ account: ACCOUNT });
  const asked = polls();
  await pass(60_000);
  expect(polls()).toBe(asked);
  expect(revoked()).toBe(0);
});

test('a browser that says it was closed doesn’t end the login either', async () => {
  jest.mocked(browser.openBrowserAsync).mockResolvedValue({ type: 'cancel' } as never);
  const seen = login();
  await pass(4000);
  poll = GRANTED;
  await pass(2000);
  expect(seen).toEqual({ account: ACCOUNT });
});

test('aborting the lifetime cancels at once and stops polling', async () => {
  const owner = new AbortController();
  const seen = login(undefined, owner.signal);
  await pass(4000);
  owner.abort();
  await pass();
  expect(seen).toEqual({ error: 'Login cancelled' });
  const asked = polls();
  await pass(60_000);
  appState('background');
  appState('active');
  await pass();
  expect(polls()).toBe(asked);
});

test('cancelled before the server answered: no browser opens', async () => {
  const owner = new AbortController();
  let answered!: (response: Response) => void;
  start = () => new Promise(resolve => { answered = resolve; });
  const seen = login(undefined, owner.signal);
  await pass();
  owner.abort();
  answered(answer(200, flow()));
  await pass(5000);
  expect(seen).toEqual({ error: 'Login cancelled' });
  expect(browser.openBrowserAsync).not.toHaveBeenCalled();
  expect(polls()).toBe(0);
});

test('a lifetime that is over makes no request', async () => {
  const owner = new AbortController();
  owner.abort();
  const seen = login(undefined, owner.signal);
  await pass();
  expect(seen).toEqual({ error: 'Login cancelled' });
  expect(requests).toEqual([]);
});

test('access granted to a request that was out when the user cancelled: the app password is revoked', async () => {
  const owner = new AbortController();
  let answered!: (response: Response) => void;
  poll = () => new Promise(resolve => { answered = resolve; });
  const seen = login(undefined, owner.signal);
  await pass();
  owner.abort();
  await pass();
  answered(GRANTED());
  await pass();
  expect(seen).toEqual({ error: 'Login cancelled' });
  expect(revoked()).toBe(1);
});

test('it gives up after 20 minutes', async () => {
  const seen = login();
  await pass(20 * 60_000 - 1);
  expect(seen).toEqual({});
  await pass(1);
  expect(seen).toEqual({ error: 'You didn’t grant access within 20 minutes. Try again.' });
  const asked = polls();
  await pass(60_000);
  expect(polls()).toBe(asked);
});

describe('the app away and back', () => {
  test('it asks at once, though a request is still out, and takes whichever answer comes', async () => {
    const answers: ((response: Response) => void)[] = [];
    poll = () => new Promise(resolve => { answers.push(resolve); });
    const seen = login();
    await pass();
    expect(polls()).toBe(1);
    appState('background');
    appState('active');
    await pass();
    expect(polls()).toBe(2);
    // The second finds the login used up: the first had it.
    answers[1](answer(404));
    await pass();
    answers[0](GRANTED());
    await pass();
    expect(seen).toEqual({ account: ACCOUNT });
  });

  test('coming back often doesn’t make it ask more often afterwards', async () => {
    login();
    for (let i = 0; i < 5; i++) {
      appState('background');
      appState('active');
      await pass(100);
    }
    const asked = polls();
    await pass(20_000);
    expect(polls() - asked).toBeLessThanOrEqual(10);
  });

  test('a request whose answer never comes doesn’t stop it', async () => {
    let first = true;
    poll = () => { if (!first) return GRANTED(); first = false; return new Promise(() => {}); };
    const seen = login();
    await pass(20_000);
    expect(seen).toEqual({ account: ACCOUNT });
  });

  test('a lost connection doesn’t end it', async () => {
    poll = () => { throw new Error('fetch failed: Software caused connection abort'); };
    const seen = login();
    await pass(10_000);
    expect(seen).toEqual({});
    poll = GRANTED;
    await pass(2000);
    expect(seen).toEqual({ account: ACCOUNT });
  });
});

test('without a browser it says so and doesn’t wait', async () => {
  jest.mocked(browser.openBrowserAsync).mockRejectedValue(new Error('No matching browser activity found'));
  const seen = login();
  await pass();
  expect(seen).toEqual({ error: 'Forgor couldn’t open a browser. Install or turn on one, then try again.' });
  await pass(60_000);
  expect(polls()).toBe(0);
});

describe('failures', () => {
  test('a poll the server refuses ends it', async () => {
    poll = () => answer(500);
    const seen = login();
    await pass();
    expect(seen).toEqual({ error: 'Login flow poll failed (HTTP 500)' });
  });

  test('a server that can’t be reached, without its address', async () => {
    start = () => { throw new Error('fetch failed: Unable to resolve host "cloud.example.com"'); };
    const seen = login();
    await pass();
    expect(seen).toEqual({ error: 'Forgor couldn’t reach this server. Check the address and your connection.' });
  });

  test('a page that isn’t Nextcloud', async () => {
    start = () => new Response('<html>', { status: 200 });
    const seen = login();
    await pass();
    expect(seen).toEqual({ error: 'This doesn’t look like a Nextcloud server. Check the address.' });
  });
});

describe('addresses', () => {
  const SECURE = 'Forgor needs a secure address (https://).';
  const refused = async (input: string) => {
    const seen = login(input);
    await pass();
    expect(requests).toEqual([]);
    return seen.error;
  };

  test('http:// is refused before any request', async () => {
    expect(await refused('http://cloud.example.com')).toBe(SECURE);
    expect(await refused('HTTP://cloud.example.com')).toBe(SECURE);
    expect(await refused('http://10.0.2.2.example.com')).toBe(SECURE);
  });

  test.each(['not an address', 'demo:secret@cloud.example.com'])('%s is refused', async input => {
    expect(await refused(input)).toBe('Enter an address like cloud.example.com.');
  });

  test('only a debug build signs in to the stand-in on the development machine over http', async () => {
    const local = 'http://10.0.2.2:8300';
    start = () => answer(200, { login: `${local}/flow`, poll: { token: 't', endpoint: `${local}/login/v2/poll` } });
    poll = GRANTED;
    const debug = login(local);
    await pass();
    expect(debug.account).toEqual({ ...ACCOUNT, server: local });
    requests.length = 0;
    const g = globalThis as { __DEV__?: boolean };
    g.__DEV__ = false;
    try {
      expect(await refused(local)).toBe(SECURE);
      expect(await refused('http://localhost:8300')).toBe(SECURE);
    } finally {
      g.__DEV__ = true;
    }
  });

  test.each([
    ['login page', { login: 'http://cloud.example.com/flow' }, 'http'],
    ['login page', { login: 'https://elsewhere.example/flow' }, 'host'],
    ['login page', { login: 'intent://cloud.example.com/flow' }, 'http'],
    ['poll address', { poll: { token: 't', endpoint: 'http://cloud.example.com/poll' } }, 'http'],
    ['poll address', { poll: { token: 't', endpoint: 'https://elsewhere.example/poll' } }, 'host'],
    ['poll address', { poll: { token: 't', endpoint: '/poll' } }, 'http'],
  ])('a %s the server gives as %j is refused', async (_, given, why) => {
    start = () => answer(200, { ...flow(), ...given });
    const seen = login();
    await pass(5000);
    expect(seen.error).toBe(why === 'http'
      ? 'This server answered with an address that isn’t secure (https://). Its administrator can correct that.'
      : 'This server answered with another server’s address. Enter the address you use in your browser.');
    expect(browser.openBrowserAsync).not.toHaveBeenCalled();
    expect(polls()).toBe(0);
  });
});
