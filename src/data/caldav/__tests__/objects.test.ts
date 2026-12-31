import { CalDavClient, PreconditionFailedError } from '../client';
import { OfflineError } from '../../errors';
import { CalDavTodoStore } from '../objects';

function store() {
  const client = new CalDavClient({ server: 'https://cloud.test', loginName: 'u', appPassword: 'p' });
  (client as unknown as { dav: unknown }).dav = { homeUrl: 'https://cloud.test/remote.php/dav/calendars/u/' };
  return new CalDavTodoStore(client);
}

describe('CalDavTodoStore', () => {
  it('refuses an update or delete without an ETag (no blind overwrite)', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const url = 'https://cloud.test/remote.php/dav/calendars/u/personal/x.ics';
    await expect(store().updateTodo({ url, etag: '' }, 'x')).rejects.toThrow(/ETag/);
    await expect(store().deleteTodo({ url, etag: '' })).rejects.toThrow(/ETag/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('writes to any list: the app has no write guard (scripts use scripts/lib/testScope.ts)', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204, headers: { etag: '"2"' } }));
    const url = 'https://cloud.test/remote.php/dav/calendars/u/personal/x.ics';
    await expect(store().updateTodo({ url, etag: '"1"' }, 'x')).resolves.toEqual({ etag: '"2"' });
    expect(fetchSpy).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ method: 'PUT', headers: expect.objectContaining({ 'If-Match': '"1"' }) })
    );
    fetchSpy.mockRestore();
  });
});

describe('CalDavTodoStore.moveTodo (WebDAV MOVE, doc B.5 / E.2)', () => {
  const HOME = 'https://cloud.test/remote.php/dav/calendars/u/';
  const SOURCE = `${HOME}personal/task%201.ics`;

  afterEach(() => jest.restoreAllMocks());

  it('sends MOVE with an absolute Destination in the target list, keeping the file name, Overwrite: F', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 201 }));
    const res = await store().moveTodo({ url: SOURCE, etag: '"7"' }, `${HOME}work`);
    expect(res).toEqual({ url: `${HOME}work/task%201.ics`, etag: '"7"' }); // the ETag survives a MOVE (E.2)
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(SOURCE);
    expect(init).toMatchObject({
      method: 'MOVE',
      headers: { Authorization: expect.stringMatching(/^Basic /), Destination: `${HOME}work/task%201.ics`, Overwrite: 'F' },
    });
  });

  it('without a known ETag it returns none (the caller refetches)', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    await expect(store().moveTodo({ url: SOURCE, etag: '' }, `${HOME}work/`)).resolves.toEqual({
      url: `${HOME}work/task%201.ics`,
      etag: undefined,
    });
  });

  it('maps failures: 412 (target exists) to PreconditionFailedError, 401 to AuthError, others to HttpError with the status', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 412 }));
    await expect(store().moveTodo({ url: SOURCE, etag: '"7"' }, `${HOME}work/`)).rejects.toBeInstanceOf(
      PreconditionFailedError
    );
    for (const status of [401, 404, 409, 500]) {
      fetchSpy.mockResolvedValueOnce(new Response('<d:error/>', { status }));
      await expect(store().moveTodo({ url: SOURCE, etag: '"7"' }, `${HOME}work/`)).rejects.toMatchObject({
        name: status === 401 ? 'AuthError' : 'HttpError', // the account transport maps 401
        status,
        message: expect.not.stringContaining('cloud.test'),
      });
    }
  });
});

it('classifies a failed REPORT without exposing the response body', async () => {
  const spy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('private body', { status: 503 }));
  try {
    const client = new CalDavClient({ server: 'https://cloud.test', loginName: 'u', appPassword: 'p' });
    const request = new CalDavTodoStore(client).listTodos('https://cloud.test/tasks/');
    await expect(request).rejects.toMatchObject({ name: 'HttpError', status: 503 });
    await expect(request).rejects.not.toThrow(/private body/);
  } finally {
    spy.mockRestore();
  }
});

it('also classifies HTTP failures in tsdav discovery', async () => {
  const spy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('private body', { status: 500 }));
  try {
    const client = new CalDavClient({ server: 'https://cloud.test', loginName: 'u', appPassword: 'p' });
    await expect(client.connect()).rejects.toMatchObject({ name: 'HttpError', status: 500 });
  } finally {
    spy.mockRestore();
  }
});

it('a connection lost while a task or a list’s answer is read is offline', async () => {
  const cut = () => Object.assign(new Response('', { status: 200 }), { text: async () => { throw new Error('The network connection was lost.'); } });
  const spy = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => cut());
  try {
    await expect(store().getTodo('https://cloud.test/tasks/x.ics')).rejects.toBeInstanceOf(OfflineError);
    await expect(store().listTodos('https://cloud.test/tasks/')).rejects.toMatchObject({ message: 'The network connection was lost.' });
  } finally {
    spy.mockRestore();
  }
});
