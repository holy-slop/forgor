import { NoAnswerError, OfflineError, toAppError } from '../errors';
import { SILENCE_LIMIT_MS } from '../requestLimit';
import { accountFetch } from '../session';

/** The app's `fetch` has no time limit on Android (React Native's OkHttp client): a silent server would hold sync for ever. */

const account = { server: 'https://cloud.test', loginName: 'u', appPassword: 'p' };
const URL = 'https://cloud.test/x';

/** A server: the request's signal, and its answer in the test's hands. */
function server() {
  let signal!: AbortSignal;
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let respond!: (response: Response) => void;
  let fail!: (error: unknown) => void;
  const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
  const fetch = ((_url: string, init?: RequestInit) => {
    signal = init!.signal!;
    return new Promise<Response>((resolve, reject) => {
      respond = resolve;
      fail = reject;
    });
  }) as typeof globalThis.fetch;
  return {
    send: (init?: RequestInit) => accountFetch(account, fetch)(URL, init),
    headers: () => respond(new Response(body, { headers: { etag: '"1"' } })),
    fail: (error: unknown) => fail(error),
    chunk: (bytes: Uint8Array) => controller.enqueue(bytes),
    end: () => controller.close(),
    breakOff: (error: unknown) => controller.error(error),
    get aborted() { return signal.aborted; },
  };
}

const outcome = (request: Promise<unknown>) => request.then((value) => ({ value }), (error: unknown) => ({ error }));
const utf8 = (text: string) => new TextEncoder().encode(text);

// Node's streams run on these.
beforeEach(() => { jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] }); });
afterEach(() => {
  expect(jest.getTimerCount()).toBe(0);
  jest.useRealTimers();
});

it('waits a minute', () => expect(SILENCE_LIMIT_MS).toBe(60_000));

it('a request that is never answered ends as unanswered, and is aborted', async () => {
  const s = server();
  let ended = false;
  const result = outcome(s.send({ method: 'PUT', body: 'x' })).finally(() => { ended = true; });
  await jest.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1);
  expect([ended, s.aborted]).toEqual([false, false]);
  await jest.advanceTimersByTimeAsync(1);
  expect(await result).toEqual({ error: expect.any(NoAnswerError) });
  expect(s.aborted).toBe(true);
});

it('reports it to the account like any other failure', async () => {
  const report = jest.fn();
  const result = outcome(accountFetch({ ...account, report }, () => new Promise(() => undefined))(URL));
  await jest.advanceTimersByTimeAsync(SILENCE_LIMIT_MS);
  await result;
  expect(report).toHaveBeenCalledWith(expect.any(NoAnswerError));
});

it('an abort that fails the request late changes nothing', async () => {
  const s = server();
  const result = outcome(s.send());
  await jest.advanceTimersByTimeAsync(SILENCE_LIMIT_MS);
  s.fail(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }));
  expect(await result).toEqual({ error: expect.any(NoAnswerError) });
});

it('a body that stops halfway ends as unanswered, and is aborted', async () => {
  const s = server();
  const response = s.send();
  s.headers();
  const result = outcome((await response).text());
  s.chunk(utf8('half'));
  await jest.advanceTimersByTimeAsync(SILENCE_LIMIT_MS);
  expect(await result).toEqual({ error: expect.any(NoAnswerError) });
  expect(s.aborted).toBe(true);
});

it('a slow body that keeps coming is read whole, however long it takes', async () => {
  const s = server();
  const response = s.send();
  await jest.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1);
  s.headers();
  const result = outcome((await response).text());
  const bytes = utf8('Käse 🧀, zwölf');
  for (const byte of bytes) {
    await jest.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1);
    s.chunk(Uint8Array.of(byte)); // characters are parted between chunks
  }
  s.end();
  expect(await result).toEqual({ value: 'Käse 🧀, zwölf' });
  expect(s.aborted).toBe(false);
});

it('json is read the same way, and the rest of the answer is untouched', async () => {
  const s = server();
  const pending = s.send();
  s.headers();
  const response = await pending;
  expect([response.ok, response.status, response.headers.get('etag')]).toEqual([true, 200, '"1"']);
  s.chunk(utf8('{"a":1}'));
  s.end();
  expect(await response.json()).toEqual({ a: 1 });
});

it('an answer without a body reads as empty', async () => {
  const response = await accountFetch(account, async () => new Response(null, { status: 204 }))(URL);
  expect(await response.text()).toBe('');
});

it('an answer nobody reads leaves no timer, however long its body takes', async () => {
  const s = server();
  const response = s.send();
  s.headers();
  await response;
  expect(jest.getTimerCount()).toBe(0);
});

describe('a timer that was due while the phone slept', () => {
  /** The clock goes on without the app; the timer fires as soon as it wakes. */
  const sleep = async () => {
    await jest.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1);
    jest.setSystemTime(Date.now() + 10 * 60_000);
    await jest.advanceTimersByTimeAsync(1);
  };

  it('doesn’t give up an answer that is there', async () => {
    const s = server();
    const pending = outcome(s.send());
    await sleep();
    expect(s.aborted).toBe(false);
    s.headers();
    const response = ((await pending) as { value: Response }).value;
    const result = outcome(response.text());
    await sleep();
    s.chunk(utf8('posted'));
    s.end();
    expect(await result).toEqual({ value: 'posted' });
  });

  it('starts again once: a server that stays silent is still given up, also after another sleep', async () => {
    const silent = server();
    const result = outcome(silent.send());
    await sleep();
    await jest.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1);
    expect(silent.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ error: expect.any(NoAnswerError) });
    expect(silent.aborted).toBe(true);

    const again = server();
    const second = outcome(again.send());
    await sleep();
    await sleep();
    expect(await second).toEqual({ error: expect.any(NoAnswerError) });
  });
});

it('a request that fails keeps its error', async () => {
  const s = server();
  const result = outcome(s.send());
  const error = new Error('fetch failed: java.net.UnknownHostException: x');
  s.fail(error);
  expect(await result).toEqual({ error });
});

describe('the caller’s own cancel', () => {
  const cancelled = Object.assign(new Error('cancelled by the user'), { name: 'AbortError' });
  /** As expo/fetch does: an aborted request rejects. */
  const obedient = (signals: AbortSignal[] = []) => ((_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
    signals.push(init!.signal!);
    if (init!.signal!.aborted) reject(cancelled);
    init!.signal!.addEventListener('abort', () => reject(cancelled));
  })) as typeof globalThis.fetch;

  it('reaches the request, and isn’t taken for silence', async () => {
    const user = new AbortController();
    const signals: AbortSignal[] = [];
    const result = outcome(accountFetch(account, obedient(signals))(URL, { signal: user.signal }));
    await jest.advanceTimersByTimeAsync(1000);
    user.abort();
    expect(await result).toEqual({ error: cancelled });
    expect(signals[0].aborted).toBe(true);
    expect(toAppError(cancelled)).not.toBeInstanceOf(OfflineError);
  });

  it('counts before the request, too', async () => {
    const user = new AbortController();
    user.abort();
    expect(await outcome(accountFetch(account, obedient())(URL, { signal: user.signal }))).toEqual({ error: cancelled });
  });

  it('ends a body being read', async () => {
    const user = new AbortController();
    const s = server();
    const response = s.send({ signal: user.signal });
    s.headers();
    const result = outcome((await response).text());
    user.abort();
    expect(s.aborted).toBe(true);
    s.breakOff(cancelled); // as expo/fetch does
    expect(await result).toEqual({ error: cancelled });
  });

  it('isn’t listened to any longer once the request is over', async () => {
    const user = new AbortController();
    const remove = jest.spyOn(user.signal, 'removeEventListener');
    const s = server();
    const response = s.send({ signal: user.signal });
    s.headers();
    s.end();
    await (await response).text();
    expect(remove).toHaveBeenCalledTimes(1);
    await outcome(accountFetch(account, async () => { throw new Error('x'); })(URL, { signal: user.signal }));
    expect(remove).toHaveBeenCalledTimes(2);
  });
});

/** Read as a stream, a body that breaks off has the system's text without the exception's class on Android. */
it.each([
  'Connection reset', 'Software caused connection abort', 'unexpected end of stream', 'timeout', 'Read timed out',
  'recvfrom failed: ECONNRESET (Connection reset by peer)', 'Read error: ssl=0x7a: I/O error during system call, Connection reset by peer',
  'The network connection was lost.', '', // EOFException has no text
])('a body that breaks off (%j) is unanswered', async (text) => {
  const s = server();
  const response = s.send();
  s.headers();
  const result = outcome((await response).text().catch((error: unknown) => { throw toAppError(error); }));
  s.chunk(utf8('half'));
  s.breakOff(new Error(text));
  expect(await result).toEqual({ error: expect.any(NoAnswerError) });
});

it('a body that can’t be read for another reason keeps its error', async () => {
  const s = server();
  const response = s.send();
  s.headers();
  const result = outcome((await response).text());
  const error = new Error('gzip finished without exhausting source');
  s.breakOff(error);
  expect(await result).toEqual({ error });
});
