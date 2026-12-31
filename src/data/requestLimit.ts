import { NoAnswerError } from './errors';

/**
 * How long a server may be silent. Not a limit on the whole request: a long listing over a slow line
 * goes on as long as it moves. An upload's progress can't be seen, but the app only sends text (a
 * reminder, a card, a comment), so a minute until the answer begins is plenty. A server or its proxy
 * usually gives up after a minute, too.
 */
export const SILENCE_LIMIT_MS = 60_000;

/** A timer that fires this much later than it was set for was due while the phone slept. */
const SLEPT_MS = 5_000;

/**
 * `request` with a limit on the server's silence, which expo/fetch doesn't have: without one, a server
 * that takes a request and never answers would hold up sync for ever. When nothing comes for `limitMs`,
 * before the answer or while its body is read, the request is aborted and ends with a `NoAnswerError`.
 * The caller's own `signal` still cancels it, with the error `request` gives for that.
 *
 * Only `text()` and `json()` of the answer are watched; the app reads nothing else.
 */
export function withLimit(request: typeof fetch, limitMs = SILENCE_LIMIT_MS): typeof fetch {
  return async (input, init) => {
    const own = new AbortController();
    const caller = init?.signal;
    const cancel = () => own.abort(caller?.reason);
    if (caller?.aborted) cancel();
    else caller?.addEventListener('abort', cancel);
    const over = () => caller?.removeEventListener('abort', cancel);

    /** The next sign of life, or the limit. Settles by itself: an abort may never reach what it waits for. */
    const inTime = <T>(next: Promise<T>) => new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const wait = (mayHaveSlept: boolean) => {
        const due = Date.now() + limitMs;
        timer = setTimeout(() => {
          // The answer may have come meanwhile and be heard next. So the time starts again, but only once.
          if (mayHaveSlept && Date.now() - due > SLEPT_MS) return wait(false);
          reject(new NoAnswerError());
          own.abort();
        }, limitMs);
      };
      wait(true);
      Promise.resolve(next).then(resolve, reject).finally(() => clearTimeout(timer));
    });

    let response: Response;
    try {
      response = await inTime(request(input, { ...init, signal: own.signal }));
    } catch (error) {
      over();
      throw error;
    }
    const { body } = response;
    if (!body) {
      over();
      return response;
    }

    const text = async () => {
      const chunks: Uint8Array[] = [];
      try {
        const reader = body.getReader();
        for (;;) {
          const { done, value } = await inTime(reader.read());
          if (done) break;
          chunks.push(value);
        }
      } catch (error) {
        // Android gives only the text of the exception here, and that of an answer cut short (EOFException) has none.
        throw error instanceof Error && !error.message && !own.signal.aborted ? new NoAnswerError() : error;
      } finally {
        over();
      }
      return new TextDecoder().decode(joined(chunks));
    };
    // On the answer itself: a copy of it would lose the native object behind expo/fetch's.
    return Object.assign(response, { text, json: async () => JSON.parse(await text()) as unknown });
  };
}

/** Whole before it is decoded, as a character can be parted between two chunks. */
function joined(chunks: readonly Uint8Array[]): Uint8Array {
  const all = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}
