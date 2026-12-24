export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** Sign-in expired or the app password was revoked. */
export class AuthError extends HttpError {
  constructor(message = 'Sign in again (HTTP 401)') {
    super(message, 401);
    this.name = 'AuthError';
  }
}

export class ConflictError extends HttpError {
  constructor(message = 'Resource changed on the server (HTTP 412)') {
    super(message, 412);
    this.name = 'ConflictError';
  }
}

export class OfflineError extends Error {
  constructor(message = 'Could not reach the server') {
    super(message);
    this.name = 'OfflineError';
  }
}

/** Classify failed responses and fetch rejections without copying response bodies or URLs. */
export function toAppError(err: unknown): Error {
  if (err instanceof AuthError || err instanceof ConflictError || err instanceof OfflineError) return err;
  if (err instanceof HttpError || (typeof Response !== 'undefined' && err instanceof Response)) {
    if (err.status === 401) return new AuthError();
    if (err.status === 412) return new ConflictError();
    return err instanceof HttpError ? err : new HttpError(`Request failed (HTTP ${err.status})`, err.status);
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError') return err;
    const transportCode = 'code' in err && typeof err.code === 'string' &&
      /^(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)$/.test(err.code);
    const fetchFailure = err instanceof TypeError &&
      /network|fetch failed|failed to fetch|timed? ?out|ENOTFOUND|EAI_AGAIN|ECONN|DNS/i.test(err.message);
    if (err.name === 'TimeoutError' || err.name === 'NetworkError' || transportCode || fetchFailure) {
      return new OfflineError();
    }
    return err;
  }
  return new Error('Unknown failure');
}

/**
 * A permanent refusal: a 4xx other than sign-in (401), 408, 412 (a changed copy, merged instead)
 * and 429. `notRefusals`: statuses the caller handles otherwise (the lists' 404: the list is gone).
 */
export function isRefusal(err: unknown, notRefusals: readonly number[] = []): boolean {
  const e = toAppError(err);
  if (!(e instanceof HttpError) || e instanceof AuthError || e instanceof ConflictError) return false;
  return e.status >= 400 && e.status < 500 && ![408, 412, 429, ...notRefusals].includes(e.status);
}
