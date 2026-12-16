/**
 * How the Deck client reaches a server: one function per request. `httpTransport` talks to
 * Nextcloud; the memory store (memoryStore.ts) answers the same requests in memory, so the client
 * code is identical in the app, the demo and the tests.
 */
import { authHeader, type NextcloudAccount } from '../account';
import { AuthError, ConflictError, HttpError, toAppError } from '../errors';
import { accountFetch } from '../session';

export interface DeckRequest {
  /** rest: relative to /index.php/apps/deck/api/v1.0. ocs: relative to /ocs/v2.php (data unwrapped). */
  api: 'rest' | 'ocs';
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
}

/** Resolves with the parsed JSON (for OCS: `ocs.data`), rejects with the errors of ../errors. */
export type DeckTransport = (request: DeckRequest) => Promise<unknown>;

/** Fixed messages: never the response body (it can echo user data) or the URL (it has the host). */
export function deckHttpError(status: number): Error {
  if (status === 401) return new AuthError();
  if (status === 412) return new ConflictError();
  if (status === 403) return new HttpError('Not allowed, or it no longer exists (HTTP 403)', 403);
  if (status === 404) return new HttpError('Not found (HTTP 404)', 404);
  return new HttpError(`Deck request failed (HTTP ${status})`, status);
}

interface OcsEnvelope {
  ocs?: { meta?: { status?: string; statuscode?: number }; data?: unknown };
}

/** Requests go through the session's account transport (src/data/session.ts): a 401 reaches sign-in. */
export function httpTransport(account: NextcloudAccount, fetchImpl?: typeof fetch): DeckTransport {
  const authorization = authHeader(account);
  const request = accountFetch(account, fetchImpl);
  return async ({ api, method, path, body }) => {
    const generation = account.session?.generation;
    const base = api === 'rest' ? '/index.php/apps/deck/api/v1.0' : '/ocs/v2.php';
    const headers: Record<string, string> = {
      Authorization: authorization,
      'OCS-APIRequest': 'true',
      Accept: 'application/json',
    };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res: Response;
    try {
      res = await request(`${account.server}${base}${path}`, init);
    } catch (err) {
      throw toAppError(err);
    }
    if (!res.ok) throw deckHttpError(res.status);
    const text = await res.text();
    let json: unknown = null;
    if (text.trim() !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        throw new HttpError(`Unexpected response from Deck (HTTP ${res.status})`, res.status);
      }
    }
    if (method === 'GET' && generation !== account.session?.generation) throw new AuthError();
    if (api === 'rest') return json;
    const ocs = (json as OcsEnvelope | null)?.ocs;
    if (!ocs) throw new HttpError(`Unexpected response from Deck (HTTP ${res.status})`, res.status);
    if (ocs.meta?.status === 'failure') {
      const code = ocs.meta.statuscode ?? 0;
      if (code === 401 || code === 997) {
        if (generation !== undefined) account.session?.rejectLogin(generation);
        throw new AuthError();
      }
      throw deckHttpError(code >= 400 ? code : 500);
    }
    return ocs.data ?? null;
  };
}
