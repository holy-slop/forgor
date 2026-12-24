/**
 * The comment composer's draft per card: its text, whether it is being sent, and a revision that
 * counts every change (kept for empty drafts and across composer remounts), so a send clears only
 * the text it sent. Card ids may be temporary: `resolve` maps them, and `move` follows a creation.
 */
interface Draft {
  text: string;
  sending: boolean;
  revision: number;
}

export class CommentDrafts {
  private readonly drafts = new Map<number, Draft>();
  private readonly changed = new Set<(id: number) => void>();
  private readonly cleared = new Set<(id: number, submitted: string) => void>();

  constructor(private readonly resolve: (id: number) => number) {}

  /** `changed` runs when the card's draft text changes. Returns the unsubscribe. */
  onChange(cardId: number, changed: () => void) {
    const listener = (id: number) => {
      if (this.resolve(cardId) === id) changed();
    };
    this.changed.add(listener);
    return () => { this.changed.delete(listener); };
  }

  /** `clear` runs with the sent text when a send cleared the card's draft. Returns the unsubscribe. */
  onClear(cardId: number, clear: (submitted: string) => void) {
    const listener = (id: number, submitted: string) => {
      if (this.resolve(cardId) === id) clear(submitted);
    };
    this.cleared.add(listener);
    return () => { this.cleared.delete(listener); };
  }

  text(id: number) {
    return this.drafts.get(this.resolve(id))?.text ?? '';
  }

  sending(id: number) {
    return this.drafts.get(this.resolve(id))?.sending ?? false;
  }

  revision(id: number) {
    return this.drafts.get(this.resolve(id))?.revision ?? 0;
  }

  set(id: number, text: string) {
    id = this.resolve(id);
    this.drafts.set(id, { text, sending: this.sending(id), revision: this.revision(id) + 1 });
    for (const listener of this.changed) listener(id);
  }

  /** A send of the current text starts: returns the revision it sends. */
  begin(id: number): number {
    const revision = this.revision(id);
    this.drafts.set(this.resolve(id), { text: this.text(id), sending: true, revision });
    return revision;
  }

  /** The send ended; a confirmed one clears the draft unless it changed meanwhile. */
  finish(cardId: number, revision: number, confirmed: boolean) {
    const id = this.resolve(cardId);
    const current = this.drafts.get(id)!;
    current.sending = false;
    if (!confirmed || current.revision !== revision) return;
    const sent = current.text;
    current.text = '';
    for (const listener of this.changed) listener(id);
    for (const clear of this.cleared) clear(id, sent);
  }

  /** A card's temporary id got its server id. */
  move(from: number, to: number) {
    const draft = this.drafts.get(from);
    if (!draft) return;
    this.drafts.delete(from);
    this.drafts.set(to, draft);
  }
}
