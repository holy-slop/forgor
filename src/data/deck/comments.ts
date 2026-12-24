import type { DeckOp } from './ops';
import type { DeckComment } from './types';

/**
 * A board's comments on this device, per card (docs/architecture.md, "Local storage",
 * `comments/...`): the last listing, so comments read before show offline, and the composer's
 * unsent draft. Queued comment ops (adds, edits, deletes in the board's queue) show on top of the
 * listing (`view`).
 *
 * The draft keeps a revision that counts every change (kept for empty drafts and across composer
 * remounts), so a send clears only the text it took. Card ids may be temporary: `resolve` maps them,
 * and `move` follows a creation. Each change of a card's record calls `changed` (it is stored).
 */

/** A card's record as stored: the last listing (newest first, the server's order) and the draft. */
export interface StoredComments {
  listed?: DeckComment[];
  draft?: { text: string; revision: number };
}

/** A queued change of a comment: waiting to be sent, refused (`reason`: Retry or Discard) or held on a conflict. */
export interface QueuedComment {
  opId: string;
  state: 'waiting' | 'refused' | 'held';
  reason?: string;
}

export interface CommentRow {
  /** Stable: `c<id>` for a listed comment, the op id for one not posted yet. */
  key: string;
  /** The comment as listed; absent for one not posted yet. */
  comment?: DeckComment;
  /** The text shown: the listing's, or the queued edit's or new comment's. */
  message: string;
  queued?: QueuedComment;
}

export interface CommentView {
  /** The card's comments were listed (here, or before a restart). */
  listed: boolean;
  /** Oldest first; comments not posted yet come last. */
  rows: CommentRow[];
}

/** What a sent comment op changed in the listing. */
export type CommentChanged = { added: DeckComment } | { edited: DeckComment } | { deleted: number };

interface Draft {
  text: string;
  revision: number;
}

export interface BoardCommentsHost {
  resolve(id: number): number;
  /** The card's record changed: it is stored with the next batch. */
  changed(cardId: number): void;
}

function queued(op: DeckOp): QueuedComment {
  if (op.refused !== undefined) return { opId: op.opId, state: 'refused', reason: op.refused };
  return { opId: op.opId, state: op.hold ? 'held' : 'waiting' };
}

/** The card's comments as shown: the listing with the queued ops of the card on top. */
export function commentView(listed: readonly DeckComment[] | undefined, ops: readonly DeckOp[]): CommentView {
  const rows: CommentRow[] = [];
  for (const comment of [...(listed ?? [])].reverse()) {
    const own = ops.filter((op) => (op.kind === 'editComment' || op.kind === 'deleteComment') && op.commentId === comment.id);
    const removal = own.find((op) => op.kind === 'deleteComment');
    // A delete hides the comment until it is refused (then it shows, with Retry and Discard).
    if (removal && removal.refused === undefined) continue;
    const edit = own.filter((op) => op.kind === 'editComment').at(-1);
    const message = edit?.kind === 'editComment' ? edit.message : comment.message;
    const change = removal ?? edit;
    rows.push({ key: `c${comment.id}`, comment, message, ...(change ? { queued: queued(change) } : {}) });
  }
  for (const op of ops) {
    if (op.kind === 'addComment') rows.push({ key: op.opId, message: op.message, queued: queued(op) });
  }
  return { listed: listed !== undefined, rows };
}

export class BoardComments {
  private readonly drafts = new Map<number, Draft>();
  private readonly listings = new Map<number, DeckComment[]>();
  /** Per card: the latest listing request or sent change (an older listing's answer is stale). */
  private readonly generations = new Map<number, number>();
  private readonly changedListeners = new Set<(id: number) => void>();
  private readonly cleared = new Set<(id: number, submitted: string) => void>();
  private readonly views = new Map<number, { listed: unknown; ops: string; view: CommentView }>();

  constructor(private readonly host: BoardCommentsHost) {}

  // -- the draft ----------------------------------------------------------------------------------

  /** `changed` runs when the card's draft text changes. Returns the unsubscribe. */
  onChange(cardId: number, changed: () => void) {
    const listener = (id: number) => {
      if (this.host.resolve(cardId) === id) changed();
    };
    this.changedListeners.add(listener);
    return () => { this.changedListeners.delete(listener); };
  }

  /** `clear` runs with the sent text when a send cleared the card's draft. Returns the unsubscribe. */
  onClear(cardId: number, clear: (submitted: string) => void) {
    const listener = (id: number, submitted: string) => {
      if (this.host.resolve(cardId) === id) clear(submitted);
    };
    this.cleared.add(listener);
    return () => { this.cleared.delete(listener); };
  }

  text(id: number) {
    return this.drafts.get(this.host.resolve(id))?.text ?? '';
  }

  revision(id: number) {
    return this.drafts.get(this.host.resolve(id))?.revision ?? 0;
  }

  set(id: number, text: string) {
    id = this.host.resolve(id);
    this.drafts.set(id, { text, revision: this.revision(id) + 1 });
    this.host.changed(id);
    for (const listener of this.changedListeners) listener(id);
  }

  /** The unsent drafts' texts (to Copy before they go with the board). */
  draftTexts(): string[] {
    return [...this.drafts.values()].map((d) => d.text).filter((text) => text.trim());
  }

  /** The draft's text was queued as a comment: it is cleared unless it changed since `revision`. */
  sent(cardId: number, revision: number) {
    const id = this.host.resolve(cardId);
    const current = this.drafts.get(id);
    if (!current || current.revision !== revision || current.text === '') return;
    const sent = current.text;
    current.text = '';
    this.host.changed(id);
    for (const listener of this.changedListeners) listener(id);
    for (const clear of this.cleared) clear(id, sent);
  }

  // -- the listing --------------------------------------------------------------------------------

  /** The last listing (newest first), if the card's comments were listed. */
  listing(cardId: number): DeckComment[] | undefined {
    return this.listings.get(this.host.resolve(cardId));
  }

  /** A listing request starts: returns its generation, for `answered`. */
  asking(cardId: number): number {
    const id = this.host.resolve(cardId);
    const generation = (this.generations.get(id) ?? 0) + 1;
    this.generations.set(id, generation);
    return generation;
  }

  /**
   * A listing request (`generation`) answered: kept unless a later request or a sent change came
   * meanwhile and the card has a listing already. A late one is kept when there is none (better
   * than nothing); then `outdated`: list again, it may miss a change sent meanwhile. Returns the
   * card's listing now.
   */
  answered(cardId: number, generation: number, listed: DeckComment[]): { listing: DeckComment[]; outdated: boolean } {
    const id = this.host.resolve(cardId);
    const current = this.generations.get(id) === generation;
    const outdated = !current && !this.listings.has(id);
    if (current || outdated) this.setListing(id, listed);
    return { listing: this.listings.get(id) ?? listed, outdated };
  }

  private setListing(id: number, listed: DeckComment[]) {
    this.listings.set(id, listed);
    this.host.changed(id);
  }

  /** A sent op's answer, folded into the listing (when the card's comments were listed). */
  apply(cardId: number, change: CommentChanged) {
    const id = this.host.resolve(cardId);
    // A listing asked for before this change may not have it.
    this.asking(id);
    const listed = this.listings.get(id);
    if (!listed) return;
    let next: DeckComment[];
    if ('added' in change) next = [change.added, ...listed.filter((c) => c.id !== change.added.id)];
    else if ('edited' in change) next = listed.map((c) => (c.id === change.edited.id ? { ...c, ...change.edited } : c));
    else next = listed.filter((c) => c.id !== change.deleted);
    this.setListing(id, next);
  }

  /** The card is gone for good: its record goes. */
  forget(cardId: number) {
    const id = this.host.resolve(cardId);
    const had = this.listings.has(id) || this.drafts.has(id);
    this.listings.delete(id);
    this.drafts.delete(id);
    if (had) this.host.changed(id);
  }

  /** Every card's record goes (the board is gone). */
  forgetAll() {
    for (const id of new Set([...this.listings.keys(), ...this.drafts.keys()])) this.forget(id);
  }

  /**
   * The card's comments as shown (`commentView`, `ops`: the card's queued comment ops). The same
   * object while neither the listing nor those ops changed (for `useSyncExternalStore`).
   */
  view(cardId: number, ops: readonly DeckOp[]): CommentView {
    const id = this.host.resolve(cardId);
    const listed = this.listings.get(id);
    // Comment ops never change their text once queued: their ids and states say it all.
    const key = ops.map((op) => `${op.opId}:${op.hold ? 'held' : ''}:${op.refused ?? ''}`).join('|');
    const cached = this.views.get(id);
    if (cached && cached.listed === listed && cached.ops === key) return cached.view;
    const view = commentView(listed, ops);
    this.views.set(id, { listed, ops: key, view });
    return view;
  }

  // -- persistence --------------------------------------------------------------------------------

  /** The card's record to store (undefined: nothing to keep, the record goes). */
  stored(cardId: number): StoredComments | undefined {
    const listed = this.listings.get(cardId);
    const draft = this.drafts.get(cardId);
    if (!listed && !draft?.text) return undefined;
    return { ...(listed ? { listed } : {}), ...(draft?.text ? { draft: { text: draft.text, revision: draft.revision } } : {}) };
  }

  /** Records read at start; what changed here meanwhile wins. A draft that comes back is told to its composer. */
  restore(records: readonly [number, StoredComments][]) {
    for (const [id, record] of records) {
      if (record.listed && !this.listings.has(id)) this.listings.set(id, record.listed);
      if (record.draft && !this.drafts.has(id)) {
        this.drafts.set(id, { ...record.draft });
        for (const listener of this.changedListeners) listener(id);
      }
    }
  }

  /** A card's temporary id got its server id. */
  move(from: number, to: number) {
    const draft = this.drafts.get(from);
    const listed = this.listings.get(from);
    if (!draft && !listed) return;
    this.drafts.delete(from);
    this.listings.delete(from);
    if (draft) this.drafts.set(to, draft);
    if (listed) this.listings.set(to, listed);
    this.host.changed(from);
    this.host.changed(to);
  }
}
