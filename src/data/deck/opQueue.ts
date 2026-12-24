import { HttpError, OfflineError, toAppError } from '../errors';
import { errorCategory, errorText, isTransient } from '../errorText';
import { OpConflict, type ConflictDraft, type OpProgress, type ResolutionPlan } from './conflicts';
import { sentStamp, SkipOp, UncertainPost } from './executor';
import { cardOf, opsOnCard, remapOp, waitingOps, withDependents } from './holds';
import { coalesceEdits, isComment, tempIds, withOpId, type DeckOp, type NewDeckOp, type OpHold } from './ops';
import type { BoardState } from './transforms';
import { DeckRefusal } from './transport';

/**
 * A board's queue of `DeckOp`s and the states an op goes through (decisions 8, 10 and 12 in
 * docs/conflicts.md): queued → (stamped, for a create) → sent → done; or held on a conflict, or
 * refused. Held and refused ops, and those depending on them (holds.ts), wait; the rest of the
 * queue runs.
 *
 * The board controller owns the worker, the conflicts and the snapshot; this module owns the ops,
 * their notice wording and every change to the queue. It doesn't publish: the controller does after
 * each change.
 */

/** Transient failures an op may have before it is refused (decision 10, docs/conflicts.md). */
export const MAX_ATTEMPTS = 5;

export interface OpMeta {
  /** For notices, e.g. `save "Title"` (stored with the op). */
  what: string;
}

export interface OpQueueHost {
  resolveId(id: number): number;
  /** The op changed or left the queue: its record is written (or deleted) with the next batch. */
  stored(opId: string): void;
  /** A held op left the queue: its conflict ends. */
  dropConflict(conflictId: string): void;
  /** The op failed or left the queue: its description draft is no longer pending. */
  draftFailed(op: DeckOp): void;
  /** The card has a description draft (a refused description save goes back to it). */
  hasDraft(cardId: number): boolean;
}

type EditOp = Extract<DeckOp, { kind: 'editCard' }>;

/** A random op id part: op ids stay unique across restarts. */
const randomId = () => Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);

/** A failure for the user, worded as the task list does (a readable Deck refusal says why). */
export function userMessage(err: unknown): string {
  const e = toAppError(err);
  if (e instanceof DeckRefusal) return e.message;
  if (e instanceof HttpError || e instanceof OfflineError || e.name === 'AbortError') return errorText(e);
  return e.message;
}

/** What a failed op does next (decision 10 in docs/conflicts.md; a conflict holds it). */
export type Failure =
  | { kind: 'conflict'; draft: ConflictDraft; progress?: OpProgress }
  /** An item it names was never created: it goes without a notice. */
  | { kind: 'skip' }
  /** It stays queued and the worker stops; `attempts` is its new count (counted failures only). */
  | { kind: 'wait'; reason: string; category: string; attempts: number }
  | { kind: 'refuse'; reason: string; category: string; attempts: number };

export function classifyFailure(op: DeckOp, err: unknown): Failure {
  if (err instanceof OpConflict) return { kind: 'conflict', draft: err.draft, ...(err.progress ? { progress: err.progress } : {}) };
  if (err instanceof SkipOp) return { kind: 'skip' };
  // A comment that may already be posted is never sent again by itself (only Retry sends it).
  if (err instanceof UncertainPost) return { kind: 'refuse', reason: err.message, category: 'uncertain', attempts: op.attempts };
  const category = errorCategory(err);
  const reason = userMessage(err);
  // Not sent: no attempt is counted.
  if (category === 'offline' || category === 'auth' || category === 'cancelled') {
    return { kind: 'wait', reason, category, attempts: op.attempts };
  }
  const attempts = op.attempts + 1;
  const transient = !(toAppError(err) instanceof DeckRefusal) && isTransient(err);
  return transient && attempts < MAX_ATTEMPTS
    ? { kind: 'wait', reason, category, attempts }
    : { kind: 'refuse', reason, category, attempts };
}

/** The notice wording of a new op. */
export function describe(op: NewDeckOp): string {
  switch (op.kind) {
    case 'createCard': return `add "${op.title}"`;
    case 'createStack': return `add the column "${op.title}"`;
    case 'createLabel': return `add the tag "${op.title}"`;
    case 'editCard': return `save "${op.fields.title ?? op.base.title}"`;
    case 'updateLabel': return op.base ? `update the tag "${op.base.title}"` : 'update the tag';
    case 'deleteLabel': return 'delete the tag';
    case 'addComment': return 'add a comment';
    case 'editComment': return 'edit a comment';
    case 'deleteComment': return 'delete a comment';
    default: return 'save a change';
  }
}

/**
 * A board removal that waits (refused, held, or behind an op that is: `waiting`, see holds.ts) is
 * not shown: the board stays usable for Retry and Discard. It shows once it can run.
 */
export function shownOp(op: DeckOp, waiting: ReadonlySet<string>): boolean {
  return !((op.kind === 'archiveBoard' || op.kind === 'deleteBoard') && waiting.has(op.opId));
}

export class OpQueue {
  /** Oldest first. Read-only outside: change it through the methods. */
  readonly ops: DeckOp[] = [];
  private readonly meta = new Map<string, OpMeta>();
  private seq = 0;
  private readonly prefix = randomId();

  constructor(private readonly host: OpQueueHost) {}

  get length(): number {
    return this.ops.length;
  }

  get(opId: string): DeckOp | undefined {
    return this.ops.find((op) => op.opId === opId);
  }

  what(opId: string): string {
    return this.meta.get(opId)?.what ?? 'save a change';
  }

  /** Stored ops come back in front of anything queued since. */
  restore(stored: readonly { op: DeckOp; what: string }[]) {
    for (const { op, what } of stored) this.meta.set(op.opId, { what });
    this.ops.unshift(...stored.map((s) => s.op));
  }

  /** Takes restored ops back out (they can't be shown). */
  unrestore(count: number) {
    for (const op of this.ops.splice(0, count)) this.meta.delete(op.opId);
  }

  push(body: NewDeckOp, meta: OpMeta = { what: describe(body) }): DeckOp {
    const op = withOpId(body, `${this.prefix}-${++this.seq}`);
    this.ops.push(op);
    this.meta.set(op.opId, meta);
    this.host.stored(op.opId);
    return op;
  }

  /** Replaces a queued op (same id) and stores it. */
  replace(op: DeckOp) {
    const i = this.ops.findIndex((o) => o.opId === op.opId);
    if (i < 0) return;
    this.ops[i] = op;
    this.host.stored(op.opId);
  }

  /** Takes ops out of the queue (their effect rolls back); a held one's conflict goes too. */
  remove(ids: ReadonlySet<string>) {
    for (let i = this.ops.length - 1; i >= 0; i--) {
      const op = this.ops[i];
      if (!ids.has(op.opId)) continue;
      this.ops.splice(i, 1);
      this.meta.delete(op.opId);
      this.host.stored(op.opId);
      this.host.draftFailed(op);
      if (op.hold) this.host.dropConflict(op.hold.conflict);
    }
  }

  /** The op committed: it leaves the queue (its record is deleted with the commit). */
  finish(opId: string) {
    const i = this.ops.findIndex((op) => op.opId === opId);
    if (i >= 0) this.ops.splice(i, 1);
    this.meta.delete(opId);
    this.host.stored(opId);
  }

  /** The ops that wait (held, refused, or behind one of those: holds.ts). */
  waiting(view: BoardState): Set<string> {
    return waitingOps(this.ops, this.host.resolveId, view);
  }

  /** The first op that may be sent now. */
  next(view: BoardState): DeckOp | undefined {
    const waiting = this.waiting(view);
    return this.ops.find((op) => !waiting.has(op.opId));
  }

  /**
   * Merges an edit into the card's last queued op when that is an edit not yet running (also one
   * held on a conflict: its "mine" side follows), and no op after it creates an item the edit names
   * (a tag or column made since must exist first). A refused one is sent again with it (as Retry).
   * Returns the merged op (`retried`: it was refused), or undefined when the edit is an op of its own.
   */
  coalesce(
    body: Omit<EditOp, 'opId' | 'attempts'>, running: string | undefined, cardTitle: string,
  ): { op: EditOp; retried: boolean } | undefined {
    const { resolveId } = this.host;
    const id = resolveId(body.cardId);
    const named = new Set(tempIds({ ...body, opId: '', attempts: 0 }));
    for (let i = this.ops.length - 1; i >= 0; i--) {
      const op = this.ops[i];
      if ('tempId' in op && named.has(op.tempId)) return undefined;
      const card = cardOf(op);
      // Comments stand apart from the card's fields (holds.ts): an edit merges past them.
      if (card === undefined || resolveId(card) !== id || isComment(op)) continue;
      if (op.kind !== 'editCard' || op.opId === running) return undefined;
      let merged = coalesceEdits(op, { ...body, opId: op.opId, attempts: op.attempts });
      const retried = merged.refused !== undefined;
      if (retried) {
        const { refused: _, ...again } = merged;
        merged = { ...again, attempts: 0 };
      }
      this.ops[i] = merged;
      // Several actions: the notice names the card.
      this.meta.set(op.opId, { what: `save "${merged.fields.title ?? cardTitle}"` });
      this.host.stored(op.opId);
      return { op: merged, retried };
    }
    return undefined;
  }

  /**
   * The op waits for Retry or Discard. A refused description save leaves its text to the
   * description draft (the card sheet offers Resume and Discard): the op keeps its other fields, or
   * leaves the queue.
   */
  refuse(op: DeckOp, message: string, attempts: number) {
    this.host.draftFailed(op);
    const kept = this.withoutDraft(op);
    if (kept) this.replace({ ...kept, attempts, refused: message });
    else this.remove(new Set([op.opId]));
  }

  private withoutDraft(op: DeckOp): DeckOp | undefined {
    if (op.kind !== 'editCard' || op.openedDescription === undefined || !this.host.hasDraft(op.cardId)) return op;
    const { openedDescription: _, ...rest } = op;
    const { description: __, ...fields } = op.fields;
    return Object.keys(fields).length ? { ...rest, fields } : undefined;
  }

  /**
   * Retry: a refused op is sent again, its attempts starting over (a comment is posted again: the
   * user chose to). False: no such refused op.
   */
  retry(opId: string): boolean {
    const op = this.get(opId);
    if (!op || op.refused === undefined) return false;
    const { refused: _, ...again } = op.kind === 'addComment' ? this.unstamp(op) : op;
    this.replace({ ...again, attempts: 0 } as DeckOp);
    return true;
  }

  /** Discard: the op goes (its effect rolls back), and what needs its item goes with it. */
  discard(opId: string): boolean {
    if (!this.get(opId)) return false;
    this.remove(withDependents(this.ops, new Set([opId]), this.host.resolveId));
    return true;
  }

  /** The op waits on conflict `conflictId` (already stored in the center). */
  hold(opId: string, conflictId: string, hold: Omit<OpHold, 'conflict'> = {}) {
    const op = this.get(opId);
    if (op) this.replace({ ...op, attempts: 0, hold: { conflict: conflictId, ...hold } });
  }

  /** The op held on `conflictId`, if any. */
  heldOn(conflictId: string): DeckOp | undefined {
    return this.ops.find((op) => op.hold?.conflict === conflictId);
  }

  /** Ends the holds whose conflict `exists` doesn't know. Returns how many. */
  releaseOrphans(exists: (conflictId: string) => boolean): number {
    let released = 0;
    for (const op of this.ops) {
      if (!op.hold || exists(op.hold.conflict)) continue;
      const { hold: _, ...free } = op;
      this.replace(free as DeckOp);
      released++;
    }
    return released;
  }

  /**
   * A create or comment not sent before: it is stamped (and the stamp stored) before its POST
   * (decision 8, docs/conflicts.md). A stamped create adopts what its lost POST made; a stamped
   * comment is refused (it may already be posted).
   */
  unstamped(op: DeckOp): boolean {
    if (op.kind === 'addComment') return !op.sent;
    return (op.kind === 'createCard' || op.kind === 'createStack') && !op.sent && this.host.resolveId(op.tempId) < 0;
  }

  stamp(op: DeckOp, confirmed: BoardState, now: Date) {
    this.replace({ ...op, sent: sentStamp(op, confirmed, now, this.host.resolveId) } as DeckOp);
  }

  /** The op's POST was not sent after all (it failed before, or at sign-in): its stamp goes. */
  unstamp(op: DeckOp): DeckOp {
    const { sent: _, ...unsent } = op;
    this.replace(unsent as DeckOp);
    return unsent as DeckOp;
  }

  /**
   * A conflict's resolution (conflicts.ts `planResolution`) applied to the queue: the held op is
   * released (or replaced, or dropped), other ops follow a recreated item, new ops are queued.
   */
  applyPlan(held: DeckOp, plan: ResolutionPlan) {
    const { resolveId } = this.host;
    // Its conflict is the center's to end (when the op goes, only other holds' conflicts go with it).
    const { hold: _, ...free } = held;
    this.ops[this.ops.findIndex((op) => op.opId === held.opId)] = free as DeckOp;
    if (plan.dropAll) {
      this.remove(new Set(this.ops.map((o) => o.opId)));
      return;
    }
    if (plan.op) this.replace(plan.op);
    const dropped = new Set(plan.op ? [] : [held.opId]);
    if (plan.dropCard !== undefined) for (const id of opsOnCard(this.ops, resolveId(plan.dropCard), resolveId, held.opId)) dropped.add(id);
    this.remove(withDependents(this.ops, dropped, resolveId));
    if (plan.remap) {
      const { from, to } = plan.remap;
      for (const other of [...this.ops]) {
        if (other.opId === held.opId) continue;
        const moved = remapOp(other, from, to, resolveId);
        if (JSON.stringify(moved) !== JSON.stringify(other)) this.replace(moved);
      }
    }
    for (const body of plan.add ?? []) this.push(body);
  }

  /** The texts of the queued card and comment changes (to Copy before a Discard of the whole board). */
  queuedTexts(): string[] {
    return opTexts(this.ops);
  }
}

/** The texts of card and comment changes among `ops` (to Copy before they are discarded). */
export function opTexts(ops: readonly DeckOp[]): string[] {
  const texts = new Set<string>();
  for (const op of ops) {
    if (op.kind === 'createCard') texts.add(op.title);
    if (op.kind === 'editCard') for (const t of [op.fields.title, op.fields.description]) if (t?.trim()) texts.add(t);
    if (op.kind === 'addComment' || op.kind === 'editComment') texts.add(op.message);
  }
  return [...texts];
}
