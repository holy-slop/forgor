import { RequestGate } from '../../../__tests__/helpers/requestGate';
import { OfflineError } from '../../../errors';
import { MemoryDeckServer, type MemoryDeckOptions } from '../../memoryServer';
import { deckHttpError, type DeckRequest } from '../../transport';

export interface RequestMatch {
  method?: string;
  path?: RegExp;
}

/** The request gate for a memory Deck server: matches are `{ method?, path? }`. */
export class DeckGate extends RequestGate<DeckRequest, RequestMatch> {
  constructor() {
    super((match, req) => (!match.method || match.method === req.method) && (!match.path || match.path.test(req.path)));
  }

  /** Fails the next matching request once: a number is an HTTP status, 'offline' a lost connection. */
  override fail(match: RequestMatch, error: Error | number | 'offline'): void {
    super.fail(match, error === 'offline' ? new OfflineError() : typeof error === 'number' ? deckHttpError(error) : error);
  }
}

/** A memory Deck server with a request gate attached (`server.gate`). */
export function gatedDeckServer(options: MemoryDeckOptions = {}): MemoryDeckServer & { gate: DeckGate } {
  const gate = new DeckGate();
  return Object.assign(new MemoryDeckServer({ ...options, beforeRequest: gate.beforeRequest }), { gate });
}
