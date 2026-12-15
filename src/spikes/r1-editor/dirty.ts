/**
 * R1 spike: the "user really edited" rule.
 *
 * The editor never compares against the server's original text, because loading Markdown into
 * TipTap and serializing it again normalizes it (bullets, emphasis markers, escaping...). Instead:
 *
 * - `baseline` = the editor's own serialization right after loading (no user input yet);
 * - `current` = its serialization after the latest user transaction;
 * - the card is dirty only if `current !== baseline`.
 *
 * Saving an untouched (or edited-then-reverted) description writes nothing, so opening a card
 * never rewrites a description written in the web app. Pure TypeScript, no platform imports.
 */
export type SaveDecision =
  | { write: false; reason: 'not-loaded' | 'untouched'; markdown: string }
  | { write: true; reason: 'edited'; markdown: string };

export function isDirty(baseline: string | null, current: string | null): boolean {
  return baseline !== null && current !== null && current !== baseline;
}

export function decideSave(original: string, baseline: string | null, current: string | null): SaveDecision {
  if (baseline === null || current === null) return { write: false, reason: 'not-loaded', markdown: original };
  if (current === baseline) return { write: false, reason: 'untouched', markdown: original };
  return { write: true, reason: 'edited', markdown: current };
}
