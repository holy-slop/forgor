import type { NextcloudAccount } from './account';
import { AuthError, toAppError } from './errors';

export type SessionAction = 'sign-in' | 'continue';

export function sessionAction(error: unknown): SessionAction {
  return toAppError(error) instanceof AuthError ? 'sign-in' : 'continue';
}

/** Only signed-in requests use this transport. tsdav may otherwise consume the HTTP status. */
export function accountFetch(account: NextcloudAccount, request?: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      const response = await (request ?? account.request ?? globalThis.fetch)(input, init);
      if (response.status === 401) throw new AuthError();
      return response;
    } catch (error) {
      account.report?.(error);
      throw error;
    }
  };
}
