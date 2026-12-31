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

/**
 * A request that went out and got no answer: a timeout, or a connection that broke off. On its own it
 * says nothing about the network: offline when nothing else is answered either, else that request's own
 * failure (`engine/answers.ts`, docs/conflicts.md decision 10).
 */
export class NoAnswerError extends OfflineError {
  constructor(message = 'The server did not answer') {
    super(message);
    this.name = 'NoAnswerError';
  }
}

/** A `NoAnswerError` while the server answered other requests: not offline, worth another try. */
export class UnansweredError extends Error {
  constructor() {
    super('The server did not answer this request');
    this.name = 'UnansweredError';
  }
}

/**
 * A missing or lost connection as the app's `fetch` (expo/fetch) puts it: an `Error` with the system's
 * text, after "fetch failed: " or, when the body breaks off, alone. There is no code to go by. Android
 * gives the exception with its class, iOS a sentence (in English: the app has no other language).
 * Only what is listed counts. Not listed, so that they show instead of passing for offline forever:
 * a refused redirect, a cancelled request ("Socket closed" is our own end), a certificate or TLS
 * failure (but a TLS connection that breaks off, also in its handshake, is a lost one) and a server
 * that refuses a stream.
 */
const NO_CONNECTION = new RegExp([
  String.raw`\bjava\.net\.(UnknownHost|Connect|NoRouteToHost|PortUnreachable)Exception\b`,
  String.raw`\bjava\.net\.SocketException: .*(is unreachable|No route to host)`,
  'The Internet connection appears to be offline',
  'Could not connect to the server',
  'A server with the specified hostname could not be found',
  'International roaming is currently off',
  'A data connection (is not currently allowed|cannot be established)',
].join('|'));

/** The same for a `NoAnswerError`. */
const NO_ANSWER = new RegExp([
  String.raw`\bjava\.net\.SocketTimeoutException\b`,
  String.raw`\bjava\.io\.InterruptedIOException: timeout`,
  String.raw`\bjava\.net\.SocketException\b(?!: Socket (is )?closed)`,
  String.raw`\bjava\.io\.EOFException\b`,
  String.raw`\bjava\.(io\.IO|net\.Protocol)Exception: unexpected end of stream`,
  String.raw`\bokhttp3\.internal\.http2\.ConnectionShutdownException\b`,
  String.raw`\bjavax\.net\.ssl\.SSL(Handshake)?Exception: ((Read|Write) error: .*)?I/O error during system call`,
  String.raw`\bjavax\.net\.ssl\.SSL(Handshake)?Exception: Connection closed by peer`,
  // A body is read as a stream (`requestLimit.ts`), and there Android gives the text without its class.
  String.raw`^(Connection (reset|timed out|closed by peer)|Software caused connection abort|Broken pipe|unexpected end of stream|timeout$|Read timed out)`,
  String.raw`^(recvfrom|sendto) failed: E(CONNRESET|TIMEDOUT|PIPE)\b`,
  String.raw`^(Read|Write) error: .*I/O error during system call`,
  'The network connection was lost',
  'The request timed out',
].join('|'));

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
    const code = 'code' in err && typeof err.code === 'string' ? err.code : '';
    const fetchFailure = err instanceof TypeError &&
      /network|fetch failed|failed to fetch|timed? ?out|ENOTFOUND|EAI_AGAIN|ECONN|DNS/i.test(err.message);
    if (/^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH)$/.test(code) || NO_CONNECTION.test(err.message)) return new OfflineError();
    if (/^(ECONNRESET|ECONNABORTED|ETIMEDOUT)$/.test(code) || err.name === 'TimeoutError' || NO_ANSWER.test(err.message)
      || (fetchFailure && /timed? ?out|ECONNRESET|ECONNABORTED/i.test(err.message))) return new NoAnswerError();
    if (err.name === 'NetworkError' || fetchFailure) return new OfflineError();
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
