import { DeckRefusal } from '../deck/transport';
import { isRefusal } from '../errors';
import { errorCategory, errorText } from '../errorText';
import type { Outcome, WriteResult } from './types';

/**
 * What a failed request means for the engine: offline and sign-in end the pass, a 412 is a changed
 * copy (`stale`), a 404 a missing one (`gone`), any other permanent 4xx a refusal, as are Deck's
 * readable 500s; the rest
 * (server trouble, timeouts, throttling, unknown failures) is worth trying again.
 */
export function outcomeOf(error: unknown): Outcome {
  const category = errorCategory(error);
  if (category === 'offline') return 'offline';
  if (category === 'auth') return 'auth';
  if (category === 'conflict') return 'stale';
  if (category === 'http 404') return 'gone';
  if (error instanceof DeckRefusal || isRefusal(error)) return 'refused';
  return 'transient';
}

/** A failed write: its outcome and a short, safe sentence (never the raw message; a `DeckRefusal`'s is fixed wording). */
export function failure(error: unknown, outcome: Outcome = outcomeOf(error)): { ok: false; outcome: Outcome; message: string } {
  return { ok: false, outcome, message: error instanceof DeckRefusal ? error.message : errorText(error) };
}

export const ok = <T>(value: T): WriteResult<T> => ({ ok: true, value });
