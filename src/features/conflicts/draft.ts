import type { Conflict, Resolution } from '../../data/sync/conflicts';

/**
 * The choice made in one row, kept until Done applies it (or the conflict changes): an option id,
 * or `'mine'` / `'cloud'` for a `fields` conflict (one side for all its fields).
 */
export interface ConflictDraft {
  choice?: string;
}

export const EMPTY_DRAFT: ConflictDraft = {};

/**
 * Identifies what the user chose against: a draft is dropped when the conflict's sides change
 * (a new "mine", another cloud version), when it asks something else under the same id (`reason`,
 * the items it names) and when it went and came back (`detectedAt`), so a choice never applies to
 * values or a question it wasn't made for.
 */
export function draftKey(conflict: Conflict): string {
  const { id, detectedAt, fields, options, detail } = conflict;
  return id + '\u0000' + JSON.stringify([detectedAt, fields, options, detail?.reason, detail?.keys, detail?.losses, detail?.unchecked]);
}

/** What Done applies for the row, or undefined while nothing (known) is chosen. */
export function resolutionOf(conflict: Conflict, { choice }: ConflictDraft): Resolution | undefined {
  if (conflict.kind !== 'fields') {
    return choice && conflict.options?.some((o) => o.id === choice) ? { kind: 'option', option: choice } : undefined;
  }
  const fields = conflict.fields ?? [];
  if (!fields.length || (choice !== 'mine' && choice !== 'cloud')) return undefined;
  return { kind: 'fields', choices: Object.fromEntries(fields.map((f) => [f.field, choice])) };
}
