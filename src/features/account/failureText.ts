import { LOGIN_CANCELLED } from '../../data/loginFlow';

/** What a failed sign-in or sign-out says (nothing for a sign-in the user cancelled). */
export function failureText(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  return message === LOGIN_CANCELLED ? undefined : message;
}
