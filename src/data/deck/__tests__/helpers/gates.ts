import { OfflineError } from '../../../errors';
import { MemoryDeckServer, type MemoryDeckOptions } from '../../memoryServer';
import { deckHttpError, type DeckRequest } from '../../transport';

export interface RequestMatch {
  method?: string;
  path?: RegExp;
}

type Failure = { match: RequestMatch; error: Error };

const matches = (match: RequestMatch, req: DeckRequest) =>
  (!match.method || match.method === req.method) && (!match.path || match.path.test(req.path));

/**
 * Explicit control over the requests a `MemoryDeckServer` serves: hold the matching ones until
 * `release()` (to observe optimistic state while a write is in flight) and fail the next one that
 * matches. Plug `gate.beforeRequest` into the server's options or use `gatedDeckServer`.
 */
export class RequestGate {
  private held: { match: RequestMatch; promise: Promise<void>; open: () => void } | null = null;
  private failures: Failure[] = [];

  /** Holds every request (or the matching ones) until `release()`. A second hold is ignored. */
  hold(match: RequestMatch = {}): void {
    if (this.held) return;
    let open = () => {};
    const promise = new Promise<void>((resolve) => (open = resolve));
    this.held = { match, promise, open };
  }

  release(): void {
    const held = this.held;
    this.held = null;
    held?.open();
  }

  /**
   * Fails the next request that matches, once. A number is an HTTP status, 'offline' a lost
   * connection; an Error is thrown as it is.
   */
  fail(match: RequestMatch, error: Error | number | 'offline'): void {
    const thrown =
      error === 'offline' ? new OfflineError() : typeof error === 'number' ? deckHttpError(error) : error;
    this.failures.push({ match, error: thrown });
  }

  readonly beforeRequest = async (req: DeckRequest): Promise<void> => {
    const held = this.held;
    if (held && matches(held.match, req)) await held.promise;
    const index = this.failures.findIndex((f) => matches(f.match, req));
    if (index >= 0) throw this.failures.splice(index, 1)[0].error;
  };
}

/** A memory Deck server with a request gate attached (`server.gate`). */
export function gatedDeckServer(options: MemoryDeckOptions = {}): MemoryDeckServer & { gate: RequestGate } {
  const gate = new RequestGate();
  return Object.assign(new MemoryDeckServer({ ...options, beforeRequest: gate.beforeRequest }), { gate });
}
