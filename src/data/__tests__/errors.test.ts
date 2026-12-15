import { HttpError } from '../account';
import { PreconditionFailedError } from '../caldav';
import { AuthError, ConflictError, OfflineError, toAppError } from '../errors';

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
