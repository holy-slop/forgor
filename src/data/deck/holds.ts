import { errorCategory } from '../errorText';
import { conflictId, ownerKey, type ConflictCenter, type ConflictOwner, type ConflictResolver } from '../sync/conflicts';
import { liveFields, objectKey, type ConflictDraft } from './conflicts';
import { isComment, resolveOp, tempIds, type DeckOp } from './ops';
import { findCard, type BoardState } from './transforms';
import type { DeckBoard } from './types';

/**
 * Which queued ops wait for the user (decision 12, docs/conflicts.md) and the board's conflict records.
 *
 * An op waits when it is held on a conflict or refused (decision 10, docs/conflicts.md), or when it
 * depends on one that waits: a held op holds later ops on the same card, the deletion of the card's
 * column or of a tag it carries, and board archive or delete; ops on other cards keep running. An
 * op also waits for the creation of an item it names (a temporary id) while that creation is queued
 * after it or waits itself (a resolution can queue a creation behind the op that needs it).
 *
 * Comments stand apart from card changes (both ways): a comment op waits only for its card's
 * creation, for an earlier change of the same comment and for a board-wide hold.
 */

/** Both change the same posted comment. */
function sameComment(a: DeckOp, b: DeckOp): boolean {
  return 'commentId' in a && 'commentId' in b && a.commentId === b.commentId && a.cardId === b.cardId;
}

/** The card the op acts on (ids as given). */
export function cardOf(op: DeckOp): number | undefined {
  switch (op.kind) {
    case 'createCard':
      return op.tempId;
    case 'editCard':
    case 'moveCard':
    case 'archiveCard':
    case 'deleteCard':
    case 'addComment':
    case 'editComment':
    case 'deleteComment':
      return op.cardId;
    default:
      return undefined;
  }
}

function stackOf(op: DeckOp): number | undefined {
  switch (op.kind) {
    case 'createStack':
      return op.tempId;
    case 'renameStack':
    case 'moveStack':
    case 'deleteStack':
      return op.stackId;
    default:
      return undefined;
  }
}

function labelOf(op: DeckOp): number | undefined {
  switch (op.kind) {
    case 'createLabel':
      return op.tempId;
    case 'updateLabel':
    case 'deleteLabel':
      return op.labelId;
    default:
      return undefined;
  }
}

/** The columns a card op touches: where the card is, was and goes. */
function columnsOf(op: DeckOp, view: BoardState): Set<number> {
  const out = new Set<number>();
  const card = cardOf(op);
  const shown = card === undefined ? undefined : findCard(view, card);
  if (shown) out.add(shown.stackId);
  const base = 'base' in op && typeof op.base === 'object' && op.base && 'stackId' in op.base ? op.base : undefined;
  if (base) out.add(base.stackId);
  if (op.kind === 'moveCard' || op.kind === 'createCard') out.add(op.stackId);
  return out;
}

/** The tags a card op's card carries (shown, before and after the op). */
function labelsOf(op: DeckOp, view: BoardState): Set<number> {
  const out = new Set<number>();
  const card = cardOf(op);
  const shown = card === undefined ? undefined : findCard(view, card);
  for (const l of shown?.labels ?? []) out.add(l.id);
  const base = 'base' in op && typeof op.base === 'object' && op.base && 'stackId' in op.base ? op.base : undefined;
  for (const l of base?.labels ?? []) out.add(l.id);
  if (op.kind === 'editCard') for (const id of op.fields.labels ?? []) out.add(id);
  return out;
}

/** `later` waits for `held` (ids resolved), which waits for the user or for an op that does. */
export function dependsOn(held: DeckOp, later: DeckOp, view: BoardState): boolean {
  if (held.hold?.board) return true;
  if (later.kind === 'archiveBoard' || later.kind === 'deleteBoard') return true;
  // `held` waits for this creation (a restore queues the card after the edit that needs it).
  if ('tempId' in later && tempIds(held).includes(later.tempId)) return false;
  // A creation that waits holds everything naming its item.
  const creates = 'tempId' in held && held.tempId < 0 && tempIds(later).includes(held.tempId);
  if (isComment(held) || isComment(later)) return creates || sameComment(held, later);
  const card = cardOf(held);
  if (card !== undefined) {
    if (cardOf(later) === card) return true;
    if (later.kind === 'deleteStack' && columnsOf(held, view).has(later.stackId)) return true;
    if (later.kind === 'deleteLabel' && labelsOf(held, view).has(later.labelId)) return true;
  }
  // A held column or tag op: later ops on it, cards put into it, edits assigning it (a Recreate
  // carries them over to the new one).
  const stack = stackOf(held);
  if (stack !== undefined && (stackOf(later) === stack || ((later.kind === 'createCard' || later.kind === 'moveCard') && later.stackId === stack))) {
    return true;
  }
  const label = labelOf(held);
  if (label !== undefined && (labelOf(later) === label || (later.kind === 'editCard' && !!later.fields.labels?.includes(label)))) return true;
  if (held.kind === 'updateBoard' && later.kind === 'updateBoard') return true;
  return creates;
}

/** The ids of the queued ops that wait (in queue order: the first op not listed runs next). */
export function waitingOps(queue: readonly DeckOp[], resolve: (id: number) => number, view: BoardState): Set<string> {
  const out = new Set<string>();
  const stuck: DeckOp[] = [];
  const creators = new Map<number, number>();
  queue.forEach((op, i) => {
    if ('tempId' in op) creators.set(op.tempId, i);
  });
  queue.forEach((raw, i) => {
    const op = resolveOp(raw, resolve);
    const own = 'tempId' in raw ? raw.tempId : undefined;
    const wait = !!raw.hold || raw.refused !== undefined ||
      tempIds(raw).some((t) => {
        if (t === own || resolve(t) > 0) return false;
        const at = creators.get(t);
        return at !== undefined && (at > i || out.has(queue[at].opId));
      }) ||
      stuck.some((held) => dependsOn(held, op, view));
    if (!wait) return;
    out.add(raw.opId);
    stuck.push(op);
  });
  return out;
}

export interface DeckHoldsHost {
  center?: ConflictCenter;
  boardId: number;
  /** Where a conflict's object lives when the draft doesn't say: the board's name. */
  boardTitle(): string;
  /** The queued op with this id as it is now. */
  op(opId: string): DeckOp | undefined;
  resolve: ConflictResolver;
  log(message: string): void;
}

/**
 * The board's conflicts in the `ConflictCenter` (owner `{ kind: 'board', id }`). A conflict is
 * stored before the hold that names it, so a crash leaves at most a conflict without a hold; holds
 * whose conflict is missing are released after a restart (`orphans`).
 */
export class DeckHolds {
  private owner: ConflictOwner;
  private writes: Promise<void> = Promise.resolve();
  private unregister: (() => void) | undefined;

  constructor(private readonly host: DeckHoldsHost) {
    this.owner = { kind: 'board', id: host.boardId };
    this.unregister = host.center?.register(ownerKey(this.owner), host.resolve);
  }

  /**
   * The board (made here) got its server id `boardId`: its conflicts are resolved under it as soon
   * as they move there, so it is registered now, before they do. `done` (they moved) ends the old
   * registration and records new ones under the server id; `undo` (they didn't) ends the new one.
   */
  handOver(boardId: number): { done(): void; undo(): void } {
    const owner: ConflictOwner = { kind: 'board', id: boardId };
    const unregister = this.host.center?.register(ownerKey(owner), this.host.resolve);
    return {
      done: () => {
        this.unregister?.();
        this.owner = owner;
        this.unregister = unregister;
      },
      undo: () => unregister?.(),
    };
  }

  get recordable(): boolean {
    return this.host.center !== undefined;
  }

  /** Stores the conflict; resolves with its id, or undefined when it couldn't be stored. */
  async record(draft: ConflictDraft): Promise<string | undefined> {
    const center = this.host.center;
    if (!center) return undefined;
    const { kind, object, fields, options, detail } = draft;
    const id = conflictId(this.owner, objectKey(object.type, object.id), kind);
    try {
      await center.record({
        id, owner: this.owner, kind,
        object: { type: object.type, key: String(object.id), title: object.title, where: object.where ?? this.host.boardTitle() },
        ...(fields ? { fields } : {}), ...(options ? { options } : {}), ...(detail ? { detail } : {}),
      });
      this.host.log(`conflict: held (${kind})`);
      return id;
    } catch (err) {
      this.host.log(`conflict record failed: ${errorCategory(err)}`);
      return undefined;
    }
  }

  /** The conflict is in the center. */
  has(id: string): boolean {
    return this.host.center?.has(id) ?? false;
  }

  /**
   * A held op changed (a later edit merged into it): its conflict's "mine" side is written as the
   * op has it when the write runs. The conflict stays the same one (a resolve in progress still ends it).
   */
  noteEdit(opId: string) {
    const center = this.host.center;
    if (!center) return;
    this.queue(async () => {
      const op = this.host.op(opId);
      const conflict = op?.hold && center.getSnapshot().conflicts.find((c) => c.id === op.hold!.conflict);
      if (!op || !conflict?.fields) return;
      const fields = liveFields(conflict.fields, op);
      if (JSON.stringify(fields) !== JSON.stringify(conflict.fields)) await center.update(conflict.id, { fields });
    });
  }

  /** The conflict ends without a resolution (its op was discarded). */
  drop(id: string) {
    const center = this.host.center;
    if (center) this.queue(() => center.drop(id));
  }

  /** Every conflict of the board ends (its changes were discarded). */
  dropAll() {
    const center = this.host.center;
    if (center) this.queue(() => center.dropOwner(this.owner));
  }

  /** Resolves when the conflict writes made so far have finished. */
  settled(): Promise<void> {
    return this.writes;
  }

  dispose() {
    this.unregister?.();
  }

  private queue(write: () => Promise<void>) {
    this.writes = this.writes.then(write).catch((err) => this.host.log(`conflict write failed: ${errorCategory(err)}`));
  }
}

/**
 * #48: some queued op needs a right the board (as listed) no longer gives. Deck changes cards with
 * edit rights, and columns, tags and the board itself only with manage rights; comments need
 * neither.
 */
export function lacksRights(queue: readonly DeckOp[], board: Pick<DeckBoard, 'canEdit' | 'canManage'>): boolean {
  const edit = board.canEdit !== false;
  return queue.some((op) => !isComment(op) && (cardOf(op) !== undefined ? !edit : !edit || !board.canManage));
}

// -- queue changes for discards and resolutions --------------------------------------------------

/**
 * The ops that go with `dropped` (op ids): those naming an item a dropped op creates, and so on
 * (a card added to a discarded column, an edit of a discarded card). Comments stay: one on a card
 * never created asks on its own (#50), so its text can be copied.
 */
export function withDependents(queue: readonly DeckOp[], dropped: ReadonlySet<string>, resolve: (id: number) => number): Set<string> {
  const out = new Set(dropped);
  const lost = new Set<number>();
  for (const op of queue) {
    if (!out.has(op.opId) && !isComment(op) && tempIds(op).some((t) => lost.has(t) && resolve(t) < 0)) out.add(op.opId);
    if (out.has(op.opId) && 'tempId' in op && resolve(op.tempId) < 0) lost.add(op.tempId);
  }
  return out;
}

/**
 * The ops (but `except`) changing card `card` (resolved): a card gone for good takes them along.
 * Its comments stay: each asks on its own (#50), so its text can be copied.
 */
export function opsOnCard(queue: readonly DeckOp[], card: number, resolve: (id: number) => number, except: string): Set<string> {
  return new Set(queue.filter((op) => op.opId !== except && !isComment(op) && cardOf(op) !== undefined && resolve(cardOf(op)!) === card)
    .map((op) => op.opId));
}

/** `op` naming `to` wherever it named `from` (ids compared resolved). */
export function remapOp(op: DeckOp, from: number, to: number, resolve: (id: number) => number): DeckOp {
  return resolveOp(op, (id) => (resolve(id) === from ? to : id));
}
