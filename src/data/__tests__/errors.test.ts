import { HttpError } from '../account';
import { PreconditionFailedError } from '../caldav';
import { AuthError, ConflictError, isRefusal, OfflineError, toAppError } from '../errors';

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
