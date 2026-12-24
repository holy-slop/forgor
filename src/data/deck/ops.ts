import type { DeckBoard, DeckCard, DeckLabel, DeckStack } from './types';

/**
 * Deck board writes as plain, JSON-serializable data (backlog G2): no functions, no class
 * instances. `transforms.ts` applies an op optimistically, `executor.ts` sends it. Ids may be
 * temporary (negative) until their creation ran; `resolveOp` maps them to server ids.
 *
 * `base` is what the user saw when the op was made: for `editCard` it is the version the edit is
 * based on (the confirmed card). Label assign and unassign are `editCard` with `fields.labels`, the
 * card's whole label set, relative to `base` (the card as shown).
 */

/** The card fields an `editCard` op changes. `done` is the completion instant, or null to reopen. */
export type EditCardFields = Partial<{
  title: string;
  description: string;
  duedate: string | null;
  done: string | null;
  labels: number[];
}>;

export type NewCardFields = Partial<Pick<DeckCard, 'description' | 'duedate'>>;

type OpBody =
  | { kind: 'createCard'; tempId: number; stackId: number; title: string; order: number; fields: NewCardFields }
  | {
    kind: 'editCard'; cardId: number; base: DeckCard; fields: EditCardFields;
    /** The description a description draft started from (counts as the description's base). */
    openedDescription?: string;
  }
  /** `index` is the final index in the target stack, or 'end'. `at` stamps done in a done column. */
  | { kind: 'moveCard'; cardId: number; base: DeckCard; stackId: number; index: number | 'end'; at: string }
  | { kind: 'archiveCard' | 'deleteCard'; cardId: number; base: DeckCard }
  | { kind: 'createStack'; tempId: number; title: string; order: number }
  | { kind: 'renameStack'; stackId: number; base: string; title: string }
  | { kind: 'moveStack'; stackId: number; index: number }
  | { kind: 'deleteStack'; stackId: number; base: DeckStack }
  | { kind: 'createLabel'; tempId: number; title: string; color: string }
  /** `base` is null when the label was not shown (the write is still attempted). */
  | { kind: 'updateLabel'; labelId: number; base: DeckLabel | null; patch: Partial<Pick<DeckLabel, 'title' | 'color'>> }
  | { kind: 'deleteLabel'; labelId: number }
  | { kind: 'updateBoard'; base: DeckBoard; patch: Partial<Pick<DeckBoard, 'title' | 'color'>> }
  | { kind: 'archiveBoard' | 'deleteBoard'; base: DeckBoard }
  /** Queued by the board-list owner. */
  | { kind: 'createBoard'; tempId: number; title: string; color: string }
  | { kind: 'addComment'; cardId: number; message: string; draftRev: number }
  | { kind: 'editComment'; cardId: number; commentId: number; base: string; message: string }
  | { kind: 'deleteComment'; cardId: number; commentId: number };

export type DeckOp = OpBody & { opId: string; attempts: number };

export type DeckOpKind = DeckOp['kind'];

/** An op as built, before the queue gives it an id. */
export type NewDeckOp = OpBody;

export function withOpId(op: NewDeckOp, opId: string): DeckOp {
  return { ...op, opId, attempts: 0 };
}

/** The op with every id it refers to mapped through `resolve` (temporary ids to server ids). */
export function resolveOp(op: DeckOp, resolve: (id: number) => number): DeckOp {
  const card = (c: DeckCard): DeckCard => ({
    ...c, id: resolve(c.id), stackId: resolve(c.stackId), labels: c.labels.map((l) => ({ ...l, id: resolve(l.id) })),
  });
  switch (op.kind) {
    case 'createCard':
      return { ...op, stackId: resolve(op.stackId) };
    case 'editCard':
      return {
        ...op, cardId: resolve(op.cardId), base: card(op.base),
        fields: op.fields.labels ? { ...op.fields, labels: op.fields.labels.map(resolve) } : op.fields,
      };
    case 'moveCard':
      return { ...op, cardId: resolve(op.cardId), base: card(op.base), stackId: resolve(op.stackId) };
    case 'archiveCard':
    case 'deleteCard':
      return { ...op, cardId: resolve(op.cardId), base: card(op.base) };
    case 'renameStack':
    case 'moveStack':
    case 'deleteStack':
      return { ...op, stackId: resolve(op.stackId) };
    case 'updateLabel':
    case 'deleteLabel':
      return { ...op, labelId: resolve(op.labelId) };
    case 'addComment':
    case 'editComment':
    case 'deleteComment':
      return { ...op, cardId: resolve(op.cardId) };
    default:
      return op;
  }
}

/** The labels an `editCard` op adds and removes, relative to its base. */
export function labelDelta(op: { base: DeckCard; fields: EditCardFields }): { added: number[]; removed: number[] } {
  const wanted = op.fields.labels;
  if (!wanted) return { added: [], removed: [] };
  const before = new Set(op.base.labels.map((l) => l.id));
  const after = new Set(wanted);
  return {
    added: wanted.filter((id) => !before.has(id)),
    removed: [...before].filter((id) => !after.has(id)),
  };
}
