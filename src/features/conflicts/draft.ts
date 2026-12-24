import type { FieldConflict } from '../../model/merge';
import { joinHunks, type TextHunk } from '../../model/textMerge';
import type { Conflict, Resolution } from '../../data/sync/conflicts';

export type HunkChoice = 'mine' | 'cloud' | 'both';

/** The user's choices for one field: a scalar's side, or a text's hunk choices and hand edit. */
export interface FieldDraft {
  choice?: 'mine' | 'cloud';
  /** By conflicting hunk, in order. */
  hunks?: (HunkChoice | undefined)[];
  /** The merged text as edited by hand; from then on hunk choices no longer regenerate it. */
  text?: string;
}

/** The choices made in one section, kept until Done applies them (or the conflict changes). */
export interface ConflictDraft {
  fields: Record<string, FieldDraft>;
  option?: string;
}

export const EMPTY_DRAFT: ConflictDraft = { fields: {} };

/**
 * Identifies what the user chose against: a draft is dropped when the conflict's sides change
 * (a new "mine", another cloud version), so a choice never applies to values it wasn't made for.
 */
export function draftKey(conflict: Conflict): string {
  return conflict.id + '\u0000' + JSON.stringify([conflict.fields, conflict.options]);
}

/** A text field's hunks; a record without them is one conflict over the whole text. */
export function hunksOf(field: FieldConflict): TextHunk[] {
  return field.hunks ?? [
    { kind: 'conflict', base: String(field.base ?? ''), mine: String(field.mine ?? ''), cloud: String(field.cloud ?? '') },
  ];
}

const conflictCount = (hunks: readonly TextHunk[]) => hunks.filter((h) => h.kind === 'conflict').length;

/** The text the hunk choices give (unchosen hunks keep mine). */
export function generatedText(field: FieldConflict, draft: FieldDraft | undefined): string {
  const choices = (draft?.hunks ?? []).map((c) => c ?? 'mine');
  return joinHunks(hunksOf(field), choices, field.unit ?? 'words');
}

/** The field's resulting text: the hand edit, else what the hunk choices give. */
export function mergedText(field: FieldConflict, draft: FieldDraft | undefined): string {
  return draft?.text ?? generatedText(field, draft);
}

/** A hunk choice: the merged text follows it unless it was edited by hand. */
export function chooseHunk(field: FieldConflict, draft: FieldDraft | undefined, index: number, choice: HunkChoice): FieldDraft {
  const hunks = [...(draft?.hunks ?? [])];
  while (hunks.length < conflictCount(hunksOf(field))) hunks.push(undefined);
  hunks[index] = choice;
  return { ...draft, hunks };
}

/** A hand edit of the merged text; typing back exactly what the choices give is no edit. */
export function editText(field: FieldConflict, draft: FieldDraft | undefined, text: string): FieldDraft {
  const { text: _old, ...rest } = draft ?? {};
  return text === generatedText(field, rest) ? rest : { ...rest, text };
}

function fieldChoice(field: FieldConflict, draft: FieldDraft | undefined): 'mine' | 'cloud' | { text: string } | undefined {
  if (field.type !== 'text') return draft?.choice;
  const count = conflictCount(hunksOf(field));
  const chosen = (draft?.hunks ?? []).filter((c) => c !== undefined).length;
  if (draft?.text === undefined && chosen < count) return undefined;
  return { text: mergedText(field, draft) };
}

/** What Done applies for the section, or undefined while something is still undecided. */
export function resolutionOf(conflict: Conflict, draft: ConflictDraft): Resolution | undefined {
  if (conflict.kind !== 'fields') {
    const known = conflict.options?.some((o) => o.id === draft.option);
    return known && draft.option ? { kind: 'option', option: draft.option } : undefined;
  }
  const fields = conflict.fields ?? [];
  if (!fields.length) return undefined;
  const choices: Record<string, 'mine' | 'cloud' | { text: string }> = {};
  for (const field of fields) {
    const choice = fieldChoice(field, draft.fields[field.field]);
    if (choice === undefined) return undefined;
    choices[field.field] = choice;
  }
  return { kind: 'fields', choices };
}
