import type { NextcloudAccount } from './account';
import { AuthError, toAppError } from './errors';
import { withLimit } from './requestLimit';

export type SessionAction = 'sign-in' | 'continue';

export function sessionAction(error: unknown): SessionAction {
  return toAppError(error) instanceof AuthError ? 'sign-in' : 'continue';
}

/**
 * Only signed-in requests use this transport. tsdav may otherwise consume the HTTP status. Every request
 * settles: a server that stays silent is given up (`requestLimit.ts`).
 */
export function accountFetch(account: NextcloudAccount, request?: typeof fetch): typeof fetch {
  const send = withLimit((input, init) => (request ?? account.request ?? globalThis.fetch)(input, init));
  return async (input, init) => {
    try {
      const response = await send(input, init);
      if (response.status === 401) throw new AuthError();
      return response;
    } catch (error) {
      account.report?.(error);
      throw error;
    }
  };
}

/** Workers wait between attempts. Requests themselves always settle (`accountFetch`). */
export class WriteSession {
  private paused?: { ready: Promise<void>; wake: () => void };
  private readonly lifetime = new AbortController();
  generation = 0;

  constructor(private readonly expire: () => void) {}

  get signal() { return this.lifetime.signal; }
  get blocked() { return this.signal.aborted || !!this.paused; }

  rejectLogin(generation: number) {
    if (generation !== this.generation || this.blocked) return;
    let wake!: () => void;
    const ready = new Promise<void>(resolve => { wake = resolve; });
    this.paused = { ready, wake };
    this.expire();
  }

  renew() {
    if (this.signal.aborted || !this.paused) return false;
    this.generation++;
    this.paused.wake();
    this.paused = undefined;
    return true;
  }

  stop() {
    this.lifetime.abort();
    this.paused?.wake();
    this.paused = undefined;
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    while (!this.signal.aborted) {
      if (this.paused) {
        await this.paused.ready;
        continue;
      }
      const generation = this.generation;
      try {
        return await operation();
      } catch (error) {
        if (sessionAction(error) !== 'sign-in' || (!this.blocked && generation === this.generation)) throw error;
      }
    }
    throw new AuthError();
  }
}

export function runInSession<T>(session: WriteSession | undefined, operation: () => Promise<T>) {
  return session ? session.run(operation) : operation();
}
