import type { DeckBoard, DeckCard, DeckLabel, DeckStack } from './types';

/**
 * Deck board writes as plain, JSON-serializable data (backlog G2): no functions, no class
 * instances. `transforms.ts` applies an op optimistically, `executor.ts` sends it. Ids may be
 * temporary (negative) until their creation ran; `resolveOp` maps them to server ids.
 *
 * `base` is what the user saw when the op was made: for `editCard` it is the version the edit is
 * based on (the confirmed card), also for label assign and unassign. Those are `editCard` with
 * `fields.labels`, the card's whole label set, relative to `shownLabels` (the labels the card showed,
 * queued changes included). So edits of one card can merge (`coalesceEdits`). Every `base` is the
 * item as shown when the op was made (queued changes included), so the merge at run time compares
 * the cloud with what the user saw (executor.ts).
 *
 * An op can wait for the user: `hold` (a conflict in the `ConflictCenter`, spec decision 12) or
 * `refused` (the server refused it, decision 10: Retry or Discard). Both are stored with the op.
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
  /** `order` (also `createStack`'s): the order at enqueue time, recorded for later; not used yet. */
  /** `column`: the column's name when queued (to recreate it if the cloud deleted it, #41). */
  | { kind: 'createCard'; tempId: number; stackId: number; title: string; order: number; fields: NewCardFields; column?: string }
  | {
    kind: 'editCard'; cardId: number; base: DeckCard; fields: EditCardFields;
    /** The description a description draft started from (counts as the description's base). */
    openedDescription?: string;
    /** With `fields.labels`: the label ids the card showed when they were set (the delta's start). */
    shownLabels?: number[];
    /** The card was archived in the cloud and the user chose Unarchive and Apply (#39). */
    unarchive?: boolean;
  }
  /**
   * `index` is the final index in the target stack, or 'end'. `at` stamps done in a done column.
   * `column`: the target's name when queued; `unarchive`: Unarchive and Apply was chosen (#39).
   */
  | {
    kind: 'moveCard'; cardId: number; base: DeckCard; stackId: number; index: number | 'end'; at: string;
    column?: string; unarchive?: boolean;
  }
  /** `force`: the user chose Delete Anyway over the cloud's edits (#40). */
  | { kind: 'archiveCard' | 'deleteCard'; cardId: number; base: DeckCard; force?: boolean }
  | { kind: 'createStack'; tempId: number; title: string; order: number }
  | { kind: 'renameStack'; stackId: number; base: string; title: string }
  | { kind: 'moveStack'; stackId: number; index: number }
  /** `force`: Delete Anyway over cards the cloud added to the column (#44). */
  | { kind: 'deleteStack'; stackId: number; base: DeckStack; force?: boolean }
  | { kind: 'createLabel'; tempId: number; title: string; color: string }
  /** `base` is null when the label was not shown (the write is still attempted). */
  | { kind: 'updateLabel'; labelId: number; base: DeckLabel | null; patch: Partial<Pick<DeckLabel, 'title' | 'color'>> }
  | { kind: 'deleteLabel'; labelId: number }
  | { kind: 'updateBoard'; base: DeckBoard; patch: Partial<Pick<DeckBoard, 'title' | 'color'>> }
  /** `cards`: the card ids shown (cards the cloud adds meanwhile ask first, #47); `force`: go ahead anyway. */
  | { kind: 'archiveBoard' | 'deleteBoard'; base: DeckBoard; cards?: number[]; force?: boolean }
  /** Queued by the board-list owner. */
  | { kind: 'createBoard'; tempId: number; title: string; color: string }
  | { kind: 'addComment'; cardId: number; message: string; draftRev: number }
  | { kind: 'editComment'; cardId: number; commentId: number; base: string; message: string }
  | { kind: 'deleteComment'; cardId: number; commentId: number };

/** Why an op waits on a conflict, and what its resolution needs (stored with the op). */
export interface OpHold {
  /** The conflict's id in the `ConflictCenter`. */
  conflict: string;
  /** The conflict is about the board itself (gone in the cloud): every later op waits too. */
  board?: boolean;
  /** `labelGone`: the tag to recreate. */
  label?: DeckLabel;
  /** `containerGone`: the column to recreate. */
  column?: { id: number; title: string };
  /** `moveClash`: the column the cloud moved the card to. */
  cloudStack?: number;
}

/**
 * A create's first attempt (spec decision 8): when it was sent and the ids its container had then.
 * A later run re-lists the container and adopts a new item with the same title instead of posting.
 * A comment's stamp (no ids) says its POST may have been sent: it is never posted again by itself.
 */
export interface SentStamp {
  at: string;
  known: number[];
}

export type DeckOp = OpBody & {
  opId: string;
  /** Transient failures so far (decision 10: the fifth refuses the op). */
  attempts: number;
  hold?: OpHold;
  /** The server refused it (the message to show): it waits for Retry or Discard. */
  refused?: string;
  sent?: SentStamp;
};

export type DeckOpKind = DeckOp['kind'];

/** A comment op: it stands apart from its card's other ops (holds.ts). */
export const isComment = (op: DeckOp): op is Extract<DeckOp, { kind: 'addComment' | 'editComment' | 'deleteComment' }> =>
  op.kind === 'addComment' || op.kind === 'editComment' || op.kind === 'deleteComment';

/** An op as built, before the queue gives it an id. */
export type NewDeckOp = OpBody;

export function withOpId(op: NewDeckOp, opId: string): DeckOp {
  return { ...op, opId, attempts: 0 };
}

/**
 * The op with every id it refers to mapped through `resolve` (temporary ids to server ids), a
 * create's own temporary id included once it has its server id.
 */
export function resolveOp(op: DeckOp, resolve: (id: number) => number): DeckOp {
  const card = (c: DeckCard): DeckCard => ({
    ...c, id: resolve(c.id), stackId: resolve(c.stackId), labels: c.labels.map((l) => ({ ...l, id: resolve(l.id) })),
  });
  switch (op.kind) {
    case 'createCard':
      return { ...op, tempId: resolve(op.tempId), stackId: resolve(op.stackId) };
    case 'createStack':
    case 'createLabel':
    case 'createBoard':
      return { ...op, tempId: resolve(op.tempId) };
    case 'editCard':
      return {
        ...op, cardId: resolve(op.cardId), base: card(op.base),
        fields: op.fields.labels ? { ...op.fields, labels: op.fields.labels.map(resolve) } : op.fields,
        ...(op.shownLabels ? { shownLabels: op.shownLabels.map(resolve) } : {}),
      };
    case 'moveCard':
      return { ...op, cardId: resolve(op.cardId), base: card(op.base), stackId: resolve(op.stackId) };
    case 'archiveCard':
    case 'deleteCard':
      return { ...op, cardId: resolve(op.cardId), base: card(op.base) };
    case 'renameStack':
    case 'moveStack':
      return { ...op, stackId: resolve(op.stackId) };
    case 'deleteStack':
      return { ...op, stackId: resolve(op.stackId), base: { ...op.base, cards: op.base.cards.map(card) } };
    case 'updateLabel':
    case 'deleteLabel':
      return { ...op, labelId: resolve(op.labelId) };
    case 'archiveBoard':
    case 'deleteBoard':
      return op.cards ? { ...op, cards: op.cards.map(resolve) } : op;
    case 'addComment':
    case 'editComment':
    case 'deleteComment':
      return { ...op, cardId: resolve(op.cardId) };
    default:
      return op;
  }
}

type EditOp = Extract<DeckOp, { kind: 'editCard' }>;

/** The labels an `editCard` op adds and removes, relative to the labels shown (else its base's). */
export function labelDelta(op: Pick<EditOp, 'base' | 'fields' | 'shownLabels'>): { added: number[]; removed: number[] } {
  const wanted = op.fields.labels;
  if (!wanted) return { added: [], removed: [] };
  const before = new Set(op.shownLabels ?? op.base.labels.map((l) => l.id));
  const after = new Set(wanted);
  return {
    added: wanted.filter((id) => !before.has(id)),
    removed: [...before].filter((id) => !after.has(id)),
  };
}

/** An edit with text or completion: sent against `base` as the card's version (labels alone are not). */
export function isVersioned(op: DeckOp): op is EditOp {
  if (op.kind !== 'editCard') return false;
  const { labels: _, ...versioned } = op.fields;
  return Object.keys(versioned).length > 0;
}

/**
 * A later edit of the same card merged into a queued one (spec "Coalescing"): the fields merge, the
 * earliest base and shown labels stay. Tags merge as deltas: the earlier set, plus what the later
 * edit added and minus what it removed, each relative to the tags it showed (a tag it didn't show,
 * such as one the board no longer lists, stays as the earlier edit wanted it). The description's
 * base stays the earlier op's when it had one: its draft's, or its `base` when it set the
 * description without a draft.
 */
export function coalesceEdits(earlier: EditOp, later: EditOp): EditOp {
  const shownLabels = earlier.shownLabels ?? later.shownLabels;
  const openedDescription = earlier.openedDescription ??
    (earlier.fields.description === undefined ? later.openedDescription : undefined);
  const fields = { ...earlier.fields, ...later.fields };
  if (earlier.fields.labels && later.fields.labels) {
    const { added, removed } = labelDelta(later);
    const kept = earlier.fields.labels.filter((id) => !removed.includes(id));
    fields.labels = [...kept, ...added.filter((id) => !kept.includes(id))];
  }
  return {
    ...earlier,
    fields,
    ...(shownLabels ? { shownLabels } : {}),
    ...(openedDescription !== undefined ? { openedDescription } : {}),
  };
}

/** Every temporary (negative) id the op refers to, its own creation's included. */
export function tempIds(op: DeckOp): number[] {
  const ids = new Set<number>();
  if ('tempId' in op) ids.add(op.tempId);
  resolveOp(op, (id) => {
    if (id < 0) ids.add(id);
    return id;
  });
  return [...ids];
}
