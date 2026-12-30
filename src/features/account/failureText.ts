/** What a failed sign-in or sign-out says (nothing for a sign-in the user cancelled). */
export function failureText(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  return message === 'Login cancelled' ? undefined : message;
}
