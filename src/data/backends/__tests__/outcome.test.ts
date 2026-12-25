import { PreconditionFailedError } from '../../caldav';
import { deckHttpError } from '../../deck/transport';
import { AuthError, HttpError, OfflineError } from '../../errors';
import { failure, outcomeOf } from '../outcome';

describe('outcomeOf', () => {
  it('outcomeOf maps offline, auth, 412, 404, 403, 500, 429 and unknown errors', () => {
    expect(outcomeOf(new TypeError('Network request failed'))).toBe('offline');
    expect(outcomeOf(new OfflineError())).toBe('offline');
    expect(outcomeOf(new AuthError())).toBe('auth');
    expect(outcomeOf(new HttpError('x', 401))).toBe('auth');
    expect(outcomeOf(new PreconditionFailedError('memory://x'))).toBe('stale');
    expect(outcomeOf(new HttpError('x', 412))).toBe('stale');
    expect(outcomeOf(new HttpError('x', 404))).toBe('gone');
    expect(outcomeOf(new HttpError('x', 403))).toBe('refused');
    expect(outcomeOf(new HttpError('x', 409))).toBe('refused');
    expect(outcomeOf(new HttpError('x', 500))).toBe('transient');
    expect(outcomeOf(new HttpError('x', 507))).toBe('transient');
    expect(outcomeOf(new HttpError('x', 429))).toBe('transient');
    expect(outcomeOf(new HttpError('x', 408))).toBe('transient');
    expect(outcomeOf(new Error('boom'))).toBe('transient');
    expect(outcomeOf('nope')).toBe('transient');
  });

  it('a readable Deck 500 is refused with its fixed message', () => {
    const refusal = deckHttpError(500, 'Operation not allowed. This board is archived.');
    expect(outcomeOf(refusal)).toBe('refused');
    expect(failure(refusal)).toEqual({ ok: false, outcome: 'refused', message: 'This board is archived.' });
    expect(outcomeOf(deckHttpError(500, 'database went away'))).toBe('transient');
  });
});
