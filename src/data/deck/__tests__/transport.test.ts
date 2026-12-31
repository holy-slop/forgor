import { AuthError, ConflictError, HttpError, OfflineError } from '../../errors';
import { DeckRefusal, deckHttpError, httpTransport } from '../transport';
import commentsPage from './fixtures/comments-page.json';

const account = { server: 'https://cloud.test/nc', loginName: 'alice', appPassword: 'secret-app-password' };

function fakeFetch(...responses: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    return next;
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

describe('httpTransport', () => {
  it('sends REST requests with Basic auth, OCS-APIRequest and JSON headers', async () => {
    const { fn, calls } = fakeFetch(Response.json({ id: 1 }));
    const send = httpTransport(account, fn);
    expect(await send({ api: 'rest', method: 'PUT', path: '/boards/1/stacks/2/cards/3', body: { title: 'T' } })).toEqual({ id: 1 });
    expect(calls[0].url).toBe('https://cloud.test/nc/index.php/apps/deck/api/v1.0/boards/1/stacks/2/cards/3');
    expect(calls[0].init.method).toBe('PUT');
    expect(calls[0].init.body).toBe('{"title":"T"}');
    expect(calls[0].init.headers).toEqual({
      Authorization: `Basic ${Buffer.from('alice:secret-app-password').toString('base64')}`,
      'OCS-APIRequest': 'true',
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });
  });

  it('omits Content-Type and body without a body', async () => {
    const { fn, calls } = fakeFetch(Response.json([]));
    await httpTransport(account, fn)({ api: 'rest', method: 'GET', path: '/boards?details=true' });
    expect(calls[0].init.body).toBeUndefined();
    expect(calls[0].init.headers).not.toHaveProperty('Content-Type');
  });

  it('unwraps the OCS envelope and uses the OCS v2 base', async () => {
    const { fn, calls } = fakeFetch(Response.json(commentsPage));
    const data = await httpTransport(account, fn)({ api: 'ocs', method: 'GET', path: '/apps/deck/api/v1.0/cards/501/comments?limit=50&offset=0' });
    expect(calls[0].url).toBe('https://cloud.test/nc/ocs/v2.php/apps/deck/api/v1.0/cards/501/comments?limit=50&offset=0');
    expect(data).toEqual(commentsPage.ocs.data);
  });

  it('treats an empty body as null', async () => {
    const { fn } = fakeFetch(new Response('', { status: 200 }));
    expect(await httpTransport(account, fn)({ api: 'rest', method: 'DELETE', path: '/boards/1/stacks/2' })).toBeNull();
  });

  it('maps HTTP failures to the shared errors without copying the body or URL', async () => {
    const body = (status: number, message: string) => Response.json({ status, message }, { status });
    const { fn } = fakeFetch(body(401, 'x'), body(403, 'Permission denied'), body(404, 'nope'), body(500, 'Operation not allowed. This board is archived.'), body(500, 'Failed at https://cloud.test/x'), body(412, 'x'));
    const send = httpTransport(account, fn);
    const req = { api: 'rest' as const, method: 'GET' as const, path: '/boards/9' };
    await expect(send(req)).rejects.toBeInstanceOf(AuthError);
    const forbidden = await send(req).catch((e: unknown) => e);
    expect(forbidden).toBeInstanceOf(HttpError);
    expect((forbidden as HttpError).status).toBe(403);
    await expect(send(req)).rejects.toMatchObject({ status: 404 });
    const archived = (await send(req).catch((e: unknown) => e)) as HttpError;
    expect(archived.status).toBe(500);
    // Deck's readable refusals map to fixed wording; any other body is never copied.
    expect(archived).toBeInstanceOf(DeckRefusal);
    expect(archived.message).toBe('This board is archived.');
    const other = (await send(req).catch((e: unknown) => e)) as HttpError;
    expect(other).not.toBeInstanceOf(DeckRefusal);
    expect(other.message).not.toMatch(/Failed|cloud\.test/);
    await expect(send(req)).rejects.toBeInstanceOf(ConflictError);
  });

  it('maps an OCS failure envelope (404 comment) to HttpError 404', async () => {
    const failure = { ocs: { meta: { status: 'failure', statuscode: 404, message: 'No comment found.' }, data: [] } };
    const { fn } = fakeFetch(Response.json(failure, { status: 404 }), Response.json(failure, { status: 200 }));
    const send = httpTransport(account, fn);
    const req = { api: 'ocs' as const, method: 'DELETE' as const, path: '/apps/deck/api/v1.0/cards/1/comments/2' };
    await expect(send(req)).rejects.toMatchObject({ status: 404 });
    await expect(send(req)).rejects.toMatchObject({ status: 404 });
  });

  it('maps transport failures to OfflineError and rejects unreadable JSON', async () => {
    const { fn } = fakeFetch(new TypeError('Network request failed'), new Response('<html>', { status: 200 }));
    const send = httpTransport(account, fn);
    await expect(send({ api: 'rest', method: 'GET', path: '/boards' })).rejects.toBeInstanceOf(OfflineError);
    await expect(send({ api: 'rest', method: 'GET', path: '/boards' })).rejects.toThrow(/unexpected/i);
  });

  it.each([200, 500])('a connection lost while the body is read is offline, not an answer (HTTP %i)', async (status) => {
    const cut = () => Object.assign(new Response('', { status }), { text: async () => { throw new Error('java.net.SocketException: Connection reset'); } });
    const { fn } = fakeFetch(cut());
    await expect(httpTransport(account, fn)({ api: 'rest', method: 'GET', path: '/boards' })).rejects.toThrow(OfflineError);
  });

  it('goes through the account transport: a revoked app password is reported to the session', async () => {
    const report = jest.fn();
    const { fn } = fakeFetch(new Response(null, { status: 401 }));
    const send = httpTransport({ ...account, report }, fn);
    await expect(send({ api: 'rest', method: 'GET', path: '/boards' })).rejects.toBeInstanceOf(AuthError);
    expect(report).toHaveBeenCalledWith(expect.any(AuthError));
  });

  it('uses the global fetch at call time by default (so tests can spy on it)', async () => {
    const spy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json([]));
    try {
      expect(await httpTransport(account)({ api: 'rest', method: 'GET', path: '/boards' })).toEqual([]);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('deckHttpError', () => {
  it('gives fixed messages per status', () => {
    expect(deckHttpError(401)).toBeInstanceOf(AuthError);
    expect(deckHttpError(412)).toBeInstanceOf(ConflictError);
    expect(deckHttpError(403).message).toMatch(/403/);
    expect(deckHttpError(400)).toMatchObject({ status: 400, message: expect.stringMatching(/400/) });
  });
});
