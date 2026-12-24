import type { DescriptionDraft } from './boardTypes';
import type { DeckOp } from './ops';

/**
 * The card descriptions being edited on one board, kept by the board controller (owned by the
 * signed-in account, so a draft outlives the card's screen). A saved draft is `pending` while its
 * edit is queued: it can't be saved again or discarded until the edit lands (the draft is done)
 * or fails (it stays, no longer pending). Cards are named by any id (temporary ids too).
 */
export class DescriptionDrafts {
  private readonly drafts = new Map<number, DescriptionDraft & { pending: boolean }>();

  constructor(private readonly resolveId: (id: number) => number) {}

  get(cardId: number) {
    return this.drafts.get(this.resolveId(cardId));
  }

  has(cardId: number): boolean {
    return this.drafts.has(this.resolveId(cardId));
  }

  set(cardId: number, draft: DescriptionDraft, pending: boolean) {
    this.drafts.set(this.resolveId(cardId), { ...draft, pending });
  }

  delete(cardId: number) {
    this.drafts.delete(this.resolveId(cardId));
  }

  /** The op's draft stays, no longer pending, so it can be saved again. */
  failed(op: DeckOp) {
    if (op.kind !== 'editCard' || op.openedDescription === undefined) return;
    const id = this.resolveId(op.cardId);
    const draft = this.drafts.get(id);
    if (draft) this.drafts.set(id, { ...draft, pending: false });
  }

  /** The op's edit landed: a description draft it saved is done. */
  landed(op: DeckOp) {
    if (op.kind === 'editCard' && op.openedDescription !== undefined) this.drafts.delete(this.resolveId(op.cardId));
  }

  /** A card created here got its server id. */
  moved(tempId: number, id: number) {
    const draft = this.drafts.get(tempId);
    if (draft) {
      this.drafts.delete(tempId);
      this.drafts.set(id, draft);
    }
  }
}
