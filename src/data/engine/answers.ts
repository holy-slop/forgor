import type { BackendAdapter, WriteResult } from '../backends/types';
import { HttpError, NoAnswerError, toAppError, UnansweredError } from '../errors';
import { errorText } from '../errorText';

/** A pass's view of the adapter's parts (`watchAnswers`). */
export interface WatchedAdapter extends Pick<BackendAdapter, 'lists' | 'boards'> {
  /** The server answered a request of this pass, if only with an error. */
  answered(): boolean;
}

/**
 * The adapter for one pass, which tells a request the server never answers from a device that is
 * offline (docs/conflicts.md, decision 10). A timeout or a broken connection comes from the adapter as
 * offline. Once the server answered anything in this pass it is that request's own trouble: a read
 * throws an `UnansweredError` and a write's outcome is `transient`, so it counts an attempt and the
 * pass goes on. Before any answer it is left as it is, and so is no network at all, always.
 */
export function watchAnswers(adapter: BackendAdapter): WatchedAdapter {
  let answered = false;

  const settle = async (request: Promise<unknown>): Promise<unknown> => {
    let result: unknown;
    try {
      result = await request;
    } catch (thrown) {
      const error = toAppError(thrown);
      if (error instanceof HttpError) answered = true;
      throw answered && error instanceof NoAnswerError ? new UnansweredError() : thrown;
    }
    const failed = failureOf(result);
    if (!failed || !['offline', 'transient'].includes(failed.outcome)) answered = true;
    return answered && failed?.noAnswer && failed.outcome === 'offline'
      ? { ...failed, outcome: 'transient', message: errorText(new UnansweredError()) }
      : result;
  };

  const watched = <T extends object>(part: T): T =>
    new Proxy(part, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          const result: unknown = value.apply(target, args);
          return result instanceof Promise ? settle(result) : result; // an address is claimed without a request
        };
      },
    });

  return { lists: adapter.lists && watched(adapter.lists), boards: adapter.boards && watched(adapter.boards), answered: () => answered };
}

/** A write's failure (reads answer with their data, and throw). */
function failureOf(result: unknown): Extract<WriteResult<unknown>, { ok: false }> | undefined {
  const write = typeof result === 'object' && result !== null && 'ok' in result ? (result as WriteResult<unknown>) : undefined;
  return write && !write.ok ? write : undefined;
}
