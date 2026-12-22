import type { CardEdit } from './boardController';
import type { DeckCard } from './types';

/** What the card details sheet edits locally before Done. */
export interface CardDraft {
  title: string;
  description: string;
  duedate: string | null;
  labelIds: number[];
  stackId: number;
  done: boolean;
}

export type CardWrite =
  | { kind: 'fields'; patch: CardEdit }
  | { kind: 'description'; markdown: string }
  | { kind: 'label'; labelId: number; on: boolean }
  | { kind: 'done'; done: boolean }
  | { kind: 'move'; stackId: number };

export function cardDraftOf(card: DeckCard): CardDraft {
  return {
    title: card.title,
    description: card.description,
    duedate: card.duedate,
    labelIds: card.labels.map((l) => l.id),
    stackId: card.stackId,
    done: card.done !== null,
  };
}

/** The writes to send on Done, in order. An unchanged field is never written. */
export function cardWrites(base: CardDraft, draft: CardDraft): CardWrite[] {
  const writes: CardWrite[] = [];
  const title = draft.title.trim();
  const patch: CardEdit = {};
  if (draft.title !== base.title && title !== '' && title !== base.title) patch.title = title;
  if (draft.duedate !== base.duedate) patch.duedate = draft.duedate;
  if (Object.keys(patch).length > 0) writes.push({ kind: 'fields', patch });
  if (draft.description !== base.description) writes.push({ kind: 'description', markdown: draft.description });
  const before = new Set(base.labelIds);
  const after = new Set(draft.labelIds);
  for (const labelId of before) if (!after.has(labelId)) writes.push({ kind: 'label', labelId, on: false });
  for (const labelId of after) if (!before.has(labelId)) writes.push({ kind: 'label', labelId, on: true });
  if (draft.done !== base.done) writes.push({ kind: 'done', done: draft.done });
  if (draft.stackId !== base.stackId) writes.push({ kind: 'move', stackId: draft.stackId });
  return writes;
}
