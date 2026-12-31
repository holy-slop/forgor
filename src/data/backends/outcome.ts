import { DeckRefusal } from '../deck/transport';
import { isRefusal, NoAnswerError, toAppError } from '../errors';
import { errorCategory, errorText } from '../errorText';
import type { Outcome, WriteResult } from './types';

/**
 * What a failed request means for the engine: offline and sign-in end the pass, a 412 is a changed
 * copy (`stale`), a 404 a missing one (`gone`), any other permanent 4xx a refusal, as are Deck's
 * readable 500s; the rest (server trouble, throttling, unknown failures) is worth trying again. A
 * timeout or a broken connection is offline here: one request can't tell. The engine makes it
 * worth trying again once the server answered another request of the pass (`engine/answers.ts`).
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
export function failure(error: unknown, outcome: Outcome = outcomeOf(error)): { ok: false; outcome: Outcome; message: string; noAnswer?: true } {
  const noAnswer = outcome === 'offline' && toAppError(error) instanceof NoAnswerError;
  return { ok: false, outcome, message: error instanceof DeckRefusal ? error.message : errorText(error), ...(noAnswer ? { noAnswer } : {}) };
}

export const ok = <T>(value: T): WriteResult<T> => ({ ok: true, value });
