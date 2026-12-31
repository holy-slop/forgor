import { HttpError, normalizeServer, type NextcloudAccount } from './account';
import { withLimit } from './requestLimit';

/**
 * Nextcloud Login Flow v2 (https://docs.nextcloud.com/server/latest/developer_manual/client_apis/LoginFlow/).
 *
 * 1. POST <server>/index.php/login/v2 -> { login, poll: { token, endpoint } }
 * 2. The user opens `login` in a browser, signs in there and grants access. The app never sees the
 *    user's password.
 * 3. Poll POST <endpoint> with token=<token>: 404 until granted, then 200
 *    { server, loginName, appPassword }. The token expires after 20 minutes.
 *
 * The User-Agent of step 1 becomes the app password's name under Settings -> Security.
 */

/** The message of a login the user gave up; screens say nothing about it (`failureText`). */
export const LOGIN_CANCELLED = 'Login cancelled';

/** The server's answer isn't one of Login Flow v2. */
export class LoginFlowError extends Error {}

export interface LoginFlowStart {
  server: string;
  loginUrl: string;
  pollEndpoint: string;
  pollToken: string;
}

/**
 * `check` sees the server's answer before anything else does; what it throws ends the login. A server that
 * stays silent is given up (`requestLimit.ts`).
 */
export async function startLoginFlow(
  serverInput: string, userAgent: string, signal?: AbortSignal, check?: (answer: Response) => void,
): Promise<LoginFlowStart> {
  const server = normalizeServer(serverInput);
  const res = await withLimit(fetch)(`${server}/index.php/login/v2`, {
    method: 'POST',
    signal,
    headers: { 'User-Agent': userAgent, Accept: 'application/json' },
  });
  check?.(res);
  if (!res.ok) throw new HttpError(`Login flow could not start (HTTP ${res.status})`, res.status);
  const body = (await res.json()) as { login?: string; poll?: { token?: string; endpoint?: string } };
  if (!body.login || !body.poll?.token || !body.poll.endpoint) {
    throw new LoginFlowError('Login flow: unexpected response (is this a Nextcloud server?)');
  }
  return { server, loginUrl: body.login, pollEndpoint: body.poll.endpoint, pollToken: body.poll.token };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(id);
      reject(new Error(LOGIN_CANCELLED));
    };
    const id = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
  });

/**
 * Asks once whether access was granted: the account, or undefined while it wasn't. The server gives the
 * account only once. Uses the server the user typed (not the one in the poll answer): a misconfigured
 * `overwrite.cli.url` can make Nextcloud report http://localhost there. It has no time limit of its own: a request
 * given up could be the one that gets the account.
 */
export async function askLoginFlow(start: LoginFlowStart, signal?: AbortSignal): Promise<NextcloudAccount | undefined> {
  const res = await fetch(start.pollEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    signal,
    body: `token=${encodeURIComponent(start.pollToken)}`,
  });
  if (res.status === 200) {
    const body = (await res.json()) as { loginName?: string; appPassword?: string };
    if (!body.loginName || !body.appPassword) throw new LoginFlowError('Login flow: incomplete credentials');
    return { server: start.server, loginName: body.loginName, appPassword: body.appPassword };
  }
  if (res.status !== 404) throw new HttpError(`Login flow poll failed (HTTP ${res.status})`, res.status);
}

/** Polls (`askLoginFlow`) until the user granted access. */
export async function pollLoginFlow(
  start: LoginFlowStart,
  options: { intervalMs?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<NextcloudAccount> {
  const { intervalMs = 2000, timeoutMs = 20 * 60 * 1000, signal } = options;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error(LOGIN_CANCELLED);
    const account = await askLoginFlow(start, signal);
    if (account) return account;
    await sleep(intervalMs, signal);
  }
  throw new Error('Login flow timed out (20 minutes)');
}

/** Deletes the app password on the server (sign out). Sign Out waits for it, so a server that stays silent is given up. */
export async function revokeAppPassword(account: NextcloudAccount, authorization: string): Promise<void> {
  const res = await withLimit(fetch)(`${account.server}/ocs/v2.php/core/apppassword`, {
    method: 'DELETE',
    headers: { Authorization: authorization, 'OCS-APIRequest': 'true' },
  });
  if (!res.ok && res.status !== 401) throw new HttpError(`Revoking the app password failed (HTTP ${res.status})`, res.status);
}
