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

/**
 * One of Deck's readable refusals: a 500 whose message says why (docs/nextcloud-api.md, "Error
 * shape"), e.g. "This board is archived.". Permanent, unlike other 500s; its message is shown.
 */
export class DeckRefusal extends HttpError {
  constructor(message: string) {
    super(message, 500);
    this.name = 'DeckRefusal';
  }
}

/** Deck's readable 500 messages, matched to fixed wording (the server's text is never echoed). */
const REFUSALS: [RegExp, string][] = [
  [/board is archived/i, 'This board is archived.'],
  [/card is archived/i, 'This card is archived.'],
  [/label does not exist/i, 'This tag no longer exists.'],
  [/not allowed/i, 'This board does not allow this.'],
];

/**
 * Fixed messages: never the response body (it can echo user data) or the URL (it has the host).
 * `serverMessage` (a 500's) only picks one of Deck's readable refusals.
 */
export function deckHttpError(status: number, serverMessage?: string): Error {
  if (status === 401) return new AuthError();
  if (status === 412) return new ConflictError();
  if (status === 403) return new HttpError('Not allowed, or it no longer exists (HTTP 403)', 403);
  if (status === 404) return new HttpError('Not found (HTTP 404)', 404);
  const refusal = status === 500 && serverMessage ? REFUSALS.find(([pattern]) => pattern.test(serverMessage)) : undefined;
  if (refusal) return new DeckRefusal(refusal[1]);
  return new HttpError(`Board request failed (HTTP ${status})`, status);
}

/** The body; a connection lost meanwhile is offline, not an answer. */
async function bodyText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch (err) {
    throw toAppError(err);
  }
}

/** The `message` of an error body (REST `{ status, message }`), if it has one. */
async function bodyMessage(res: Response): Promise<string | undefined> {
  const text = await bodyText(res);
  try {
    const json = JSON.parse(text) as { message?: unknown } | null;
    return typeof json?.message === 'string' ? json.message : undefined;
  } catch {
    return undefined;
  }
}

interface OcsEnvelope {
  ocs?: { meta?: { status?: string; statuscode?: number; message?: string }; data?: unknown };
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
    if (!res.ok) throw deckHttpError(res.status, res.status === 500 ? await bodyMessage(res) : undefined);
    const text = await bodyText(res);
    let json: unknown = null;
    if (text.trim() !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        throw new HttpError(`Unexpected response from the board server (HTTP ${res.status})`, res.status);
      }
    }
    if (method === 'GET' && generation !== account.session?.generation) throw new AuthError();
    if (api === 'rest') return json;
    const ocs = (json as OcsEnvelope | null)?.ocs;
    if (!ocs) throw new HttpError(`Unexpected response from the board server (HTTP ${res.status})`, res.status);
    if (ocs.meta?.status === 'failure') {
      const code = ocs.meta.statuscode ?? 0;
      if (code === 401 || code === 997) {
        if (generation !== undefined) account.session?.rejectLogin(generation);
        throw new AuthError();
      }
      throw deckHttpError(code >= 400 ? code : 500, ocs.meta.message);
    }
    return ocs.data ?? null;
  };
}
