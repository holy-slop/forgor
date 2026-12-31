import { HttpError } from '../account';
import { PreconditionFailedError } from '../caldav';
import { AuthError, ConflictError, isRefusal, NoAnswerError, OfflineError, toAppError } from '../errors';

it.each([[401, AuthError], [412, ConflictError], [503, HttpError]] as const)(
  'classifies HTTP %i', (status, type) => {
    for (const failure of [new Response(null, { status }), new HttpError('failed', status)]) {
      expect(toAppError(failure)).toBeInstanceOf(type);
      expect(toAppError(failure)).toMatchObject({ status });
    }
  },
);

it('retains existing conflict details', () => {
  const error = new PreconditionFailedError('/task');
  expect(error).toBeInstanceOf(ConflictError);
  expect(toAppError(error)).toBe(error);
});

it.each([new TypeError('fetch failed'), new TypeError('Network request failed'),
  Object.assign(new Error(), { code: 'ECONNRESET' }),
  Object.assign(new Error(), { name: 'TimeoutError' })])('recognizes transport failures', error => {
  expect(toAppError(error)).toBeInstanceOf(OfflineError);
});

it.each([
  [Object.assign(new Error(), { name: 'TimeoutError' }), true], [Object.assign(new Error(), { code: 'ECONNRESET' }), true],
  [Object.assign(new Error(), { code: 'ETIMEDOUT' }), true], [new TypeError('Network request timed out'), true],
  [Object.assign(new Error(), { code: 'ENOTFOUND' }), false], [new TypeError('Network request failed'), false],
])('a timeout or a reset without the system’s text (%s): %s', (error, noAnswer) => {
  expect(toAppError(error) instanceof NoAnswerError).toBe(noAnswer);
});

it('preserves unrelated errors and safely wraps unknown values', () => {
  const error = new TypeError('invalid data');
  expect(toAppError(error)).toBe(error);
  expect(toAppError(null)).toBeInstanceOf(Error);
});

it.each([
  new Error('invalid network configuration'),
  Object.assign(new TypeError('Network request failed'), { name: 'AbortError' }),
])('preserves %s without reporting offline', error => {
  expect(toAppError(error)).toBe(error);
});

/**
 * What `fetch` rejects with in the app (expo/fetch, SDK 58): `start` failing gives a `FetchError`, an
 * `Error` whose message is "fetch failed: " and the system's text; reading the body gives that text
 * without the prefix. Android's is the exception with its class, iOS's its description.
 */
describe('expo/fetch', () => {
  const failed = (text: string) => [new Error(`fetch failed: ${text}`), new Error(text)];

  it.each([
    'java.net.UnknownHostException: Unable to resolve host "cloud.test": No address associated with hostname',
    'java.net.ConnectException: Failed to connect to cloud.test/192.0.2.1:443',
    'java.net.SocketTimeoutException: timeout',
    'java.net.NoRouteToHostException: No route to host',
    'java.net.SocketException: Software caused connection abort',
    'java.net.SocketException: Connection reset',
    'java.io.IOException: unexpected end of stream on https://cloud.test/...',
    'java.net.ProtocolException: unexpected end of stream',
    'java.io.EOFException: source exhausted prematurely',
    'okhttp3.internal.http2.ConnectionShutdownException',
    'javax.net.ssl.SSLException: Read error: ssl=0x7a: I/O error during system call, Connection reset by peer',
    'javax.net.ssl.SSLHandshakeException: Connection closed by peer',
    'javax.net.ssl.SSLHandshakeException: I/O error during system call, Connection reset by peer',
    'javax.net.ssl.SSLHandshakeException: Read error: ssl=0x7a: I/O error during system call, Connection reset by peer',
    'The Internet connection appears to be offline.',
    'The network connection was lost.',
    'The request timed out.',
    'Could not connect to the server.',
    'A server with the specified hostname could not be found.',
    'A data connection is not currently allowed.',
  ])('a lost connection is offline, also halfway through the body: %s', (text) => {
    for (const error of failed(text)) expect(toAppError(error)).toBeInstanceOf(OfflineError);
  });

  it.each([
    ['java.net.SocketTimeoutException: timeout', true],
    ['java.io.InterruptedIOException: timeout', true],
    ['java.net.SocketException: Software caused connection abort', true],
    ['java.net.SocketException: Connection reset', true],
    ['java.io.IOException: unexpected end of stream on https://cloud.test/...', true],
    ['java.io.EOFException: source exhausted prematurely', true],
    ['okhttp3.internal.http2.ConnectionShutdownException', true],
    ['javax.net.ssl.SSLException: Read error: ssl=0x7a: I/O error during system call, Connection reset by peer', true],
    ['javax.net.ssl.SSLHandshakeException: Connection closed by peer', true],
    ['The network connection was lost.', true],
    ['The request timed out.', true],
    ['java.net.UnknownHostException: Unable to resolve host "cloud.test": No address associated with hostname', false],
    ['java.net.ConnectException: Failed to connect to cloud.test/192.0.2.1:443', false],
    ['java.net.NoRouteToHostException: No route to host', false],
    ['java.net.SocketException: Network is unreachable', false],
    ['The Internet connection appears to be offline.', false],
    ['Could not connect to the server.', false],
  ])('a request the server got but never answered is told apart: %s (%s)', (text, noAnswer) => {
    for (const error of failed(text)) expect(toAppError(error) instanceof NoAnswerError).toBe(noAnswer);
  });

  it.each([
    ['refused redirect', "Redirect is not allowed when redirect mode is 'error'"],
    ['too many redirects', 'java.net.ProtocolException: Too many follow-up requests: 21'],
    ['cancelled', 'Fetch request has been canceled'],
    ['cancelled on iOS', 'cancelled'],
    ['aborted', 'The operation was aborted.'],
    ['closed by us', 'java.net.SocketException: Socket closed'],
    ['certificate', 'javax.net.ssl.SSLHandshakeException: java.security.cert.CertPathValidatorException: Trust anchor for certification path not found.'],
    ['wrong name', 'javax.net.ssl.SSLPeerUnverifiedException: Hostname cloud.test not verified'],
    ['no common TLS', 'javax.net.ssl.SSLHandshakeException: Read error: ssl=0x7a: Failure in SSL library, usually a protocol error'],
    ['TLS on iOS', 'An SSL error has occurred and a secure connection to the server cannot be made.'],
    ['certificate on iOS', 'The certificate for this server is invalid. You might be connecting to a server that is pretending to be “cloud.test” which could put your confidential information at risk.'],
    ['http', 'java.net.UnknownServiceException: CLEARTEXT communication to cloud.test not permitted by network security policy'],
    ['http on iOS', 'The resource could not be loaded because the App Transport Security policy requires the use of a secure connection.'],
    ['stream refused by the server', 'okhttp3.internal.http2.StreamResetException: stream was reset: PROTOCOL_ERROR'],
    ['unknown', 'Unknown error'],
  ])('anything else stays an error to see (%s)', (_name, text) => {
    for (const error of failed(text)) expect(toAppError(error)).toBe(error);
  });
});

describe('isRefusal', () => {
  it('is a 4xx other than sign-in, 408, 412 and 429; offline and 5xx are not', () => {
    expect([400, 403, 404, 405, 409, 410, 413].map((s) => isRefusal(new HttpError('x', s)))).toEqual(Array(7).fill(true));
    expect([401, 408, 412, 429, 500, 503].map((s) => isRefusal(new HttpError('x', s)))).toEqual(Array(6).fill(false));
    expect(isRefusal(new AuthError())).toBe(false);
    expect(isRefusal(new ConflictError())).toBe(false);
    expect(isRefusal(new TypeError('Network request failed'))).toBe(false);
  });

  it('leaves out the statuses a caller handles otherwise (the lists: 404, the list is gone)', () => {
    expect(isRefusal(new HttpError('x', 404), [404])).toBe(false);
    expect(isRefusal(new HttpError('x', 403), [404])).toBe(true);
  });
});
