import { AuthError, ConflictError, HttpError, OfflineError, toAppError } from './errors';

/**
 * Safe descriptions of failures for logs and for text shown to the user. Raw exception messages
 * can carry resource URLs (the server host, the login name in the path) or response details, so
 * they never leave through here: only a fixed category and, for HTTP failures, the status code.
 */

/** A log-safe category: auth, offline, conflict, http <status>, cancelled or error. */
export function errorCategory(err: unknown): string {
  const e = toAppError(err);
  if (e instanceof AuthError) return 'auth';
  if (e instanceof OfflineError) return 'offline';
  if (e instanceof ConflictError) return 'conflict';
  if (e instanceof HttpError) return `http ${e.status}`;
  if (e.name === 'AbortError') return 'cancelled';
  return 'error';
}

/** Offline, sign-in, server trouble, timeouts and throttling (and unknown failures): worth trying again later. */
export function isTransient(err: unknown): boolean {
  const e = toAppError(err);
  return e instanceof OfflineError || e instanceof AuthError || !(e instanceof HttpError) || e.status >= 500 ||
    e.status === 408 || e.status === 429;
}

/** What `errorText` says for an offline failure (screens show the offline status line instead). */
export const OFFLINE_TEXT = 'Could not reach the server.';

/** A short, safe sentence for the user. */
export function errorText(err: unknown): string {
  const e = toAppError(err);
  if (e instanceof AuthError) return 'Sign in again.';
  if (e instanceof OfflineError) return OFFLINE_TEXT;
  if (e instanceof ConflictError) return 'The task was changed on the server.';
  if (e instanceof HttpError) return `The server refused the request (HTTP ${e.status}).`;
  if (e.name === 'AbortError') return 'The request was cancelled.';
  return 'Something went wrong.';
}
