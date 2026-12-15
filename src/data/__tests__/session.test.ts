import { type SessionAction, accountFetch, sessionAction } from '../session';
import { AuthError, HttpError, OfflineError } from '../errors';

it('requires sign-in only for an expired account', () => {
  for (const error of [new AuthError(), new HttpError('', 401)]) {
    const action: SessionAction = sessionAction(error);
    expect(action).toBe('sign-in');
  }
  for (const error of [new OfflineError(), new HttpError('', 403), new Error('401')]) {
    expect(sessionAction(error)).toBe('continue');
  }
});

it('reports revocation before a client can discard the status', async () => {
  const report = jest.fn();
  const request = accountFetch({ server: '', loginName: '', appPassword: '', report }, async () =>
    new Response(null, { status: 401 }));
  await expect(request('')).rejects.toBeInstanceOf(AuthError);
  expect(report).toHaveBeenCalledWith(expect.any(AuthError));
});
