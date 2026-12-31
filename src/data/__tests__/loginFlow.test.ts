import { NoAnswerError } from '../errors';
import { askLoginFlow, pollLoginFlow, revokeAppPassword, startLoginFlow, type LoginFlowStart } from '../loginFlow';
import { SILENCE_LIMIT_MS } from '../requestLimit';

const START: LoginFlowStart = {
  server: 'https://cloud.example', loginUrl: 'https://cloud.example/login', pollEndpoint: 'https://cloud.example/poll', pollToken: 'a+b',
};
const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const granted = () => answer(200, { server: 'http://localhost', loginName: 'demo', appPassword: 'app-1' });
const fetched = jest.spyOn(globalThis, 'fetch');
beforeEach(() => fetched.mockReset());

test('asking once: nothing until access is granted, then the account at the server that was typed', async () => {
  fetched.mockResolvedValueOnce(answer(404)).mockResolvedValueOnce(granted());
  expect(await askLoginFlow(START)).toBeUndefined();
  expect(await askLoginFlow(START)).toEqual({ server: 'https://cloud.example', loginName: 'demo', appPassword: 'app-1' });
  expect(fetched.mock.calls[0]).toEqual(['https://cloud.example/poll', expect.objectContaining({ method: 'POST', body: 'token=a%2Bb' })]);
});

test('another status, and an answer without the credentials, are failures', async () => {
  fetched.mockResolvedValueOnce(answer(500)).mockResolvedValueOnce(answer(200, { loginName: 'demo' }));
  await expect(askLoginFlow(START)).rejects.toThrow('Login flow poll failed (HTTP 500)');
  await expect(askLoginFlow(START)).rejects.toThrow('Login flow: incomplete credentials');
});

test('polling asks until access is granted', async () => {
  fetched.mockResolvedValueOnce(answer(404)).mockResolvedValueOnce(answer(404)).mockResolvedValueOnce(granted());
  expect((await pollLoginFlow(START, { intervalMs: 1 })).loginName).toBe('demo');
  expect(fetched).toHaveBeenCalledTimes(3);
});

describe('a server that stays silent', () => {
  beforeEach(() => { jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] }); });
  afterEach(() => { jest.useRealTimers(); });
  const account = { server: 'https://cloud.example', loginName: 'demo', appPassword: 'app-1' };

  test.each([
    ['starting a login', () => startLoginFlow('cloud.example', 'Forgor')],
    ['revoking the app password', () => revokeAppPassword(account, 'Basic x')],
  ])('%s is given up after a minute', async (_, request) => {
    fetched.mockImplementation(() => new Promise(() => {}));
    let error: unknown;
    request().catch((e: unknown) => { error = e; });
    await jest.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1);
    expect(error).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(error).toBeInstanceOf(NoAnswerError);
    expect(fetched.mock.calls[0][1]!.signal!.aborted).toBe(true);
  });

  test('a login whose answer breaks off halfway, too', async () => {
    fetched.mockResolvedValue(new Response(new ReadableStream({ start: c => c.enqueue(new TextEncoder().encode('{"login":')) })));
    let error: unknown;
    startLoginFlow('cloud.example', 'Forgor').catch((e: unknown) => { error = e; });
    await jest.advanceTimersByTimeAsync(SILENCE_LIMIT_MS);
    expect(error).toBeInstanceOf(NoAnswerError);
  });

  test('asking whether access was granted is never given up: the answer may be the only one with the account', async () => {
    fetched.mockImplementation(() => new Promise(() => {}));
    let isOver = false;
    askLoginFlow(START).then(() => { isOver = true; }, () => { isOver = true; });
    await jest.advanceTimersByTimeAsync(10 * SILENCE_LIMIT_MS);
    expect(isOver).toBe(false);
    expect(fetched.mock.calls[0][1]!.signal).toBeUndefined();
  });
});
