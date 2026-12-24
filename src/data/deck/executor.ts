import { sameColor, tagKey } from '../../model';
import { errorCategory, errorText } from '../errorText';
import { AuthError, HttpError } from '../errors';
import { runInSession } from '../session';
import type { CommentChanged } from './comments';
import {
  BOARD_GONE, CARD_ARCHIVED, CARD_EDITED, CARD_GONE, COLUMN_GONE, COMMENT_CARD_GONE, COMMENT_GONE, DELETE_CHANGED, LABEL_GONE,
  MOVE_CLASH, OpConflict, RENAMED_GONE, wantedCard, type ConflictDraft, type OpProgress,
} from './conflicts';
import { cardFields, mergeCard, mergeComment, mergeNamed, type CardFields } from './merge';
import { nextOrder } from './order';
import { resolveOp, type DeckOp, type SentStamp } from './ops';
import {
  findCard,
  moveIndex,
  placeCard,
  removeBoardState,
  removeStackState,
  renameStackState,
  reorderStacks,
  sortStacks,
  withBoard,
  withCard,
  withLabel,
  type BoardState,
  type Commit,
} from './transforms';
import type { CardRead, CardRef, CardWriteFields, DeckApi, DeckBoard, DeckCard, DeckComment, DeckLabel, DeckStack } from './types';

/**
 * Sends one `DeckOp` and resolves with how its answer folds into the confirmed state. The caller
 * (the board controller's single FIFO worker) runs ops one at a time.
 *
 * Every op reads what it changes first and merges with it (spec "Deck: one serializable queue"):
 * the op's `base` is what the user saw, the fresh read is the cloud. Where both changed and no rule
 * decides, the op throws `OpConflict`, as a rule before writing anything (a tag deleted in the cloud
 * shows only in its assign's answer); the controller holds it. So an op that stopped part-way
 * (offline, signed out, held) runs again from the start without asking: what it wrote already is
 * the cloud's value now and equals its own. That is also how a sign-in resumes it: the whole op runs
 * in the write session and runs again from its reads, so a write is always built on a fresh read.
 * A missing item (Deck answers 403 or 404) is told apart from a forbidden one by reading its
 * container again; a gone item goes through the existence cases.
 *
 * A create that was sent before (`sent`, spec decision 8) lists its container first and adopts a new
 * item with its title (and colour, for a board) instead of posting a second one.
 */

export interface ExecContext {
  /** The server id for a temporary id once its creation ran (otherwise the id itself). */
  resolveId(id: number): number;
  /** The last confirmed server state of the board. */
  confirmed(): BoardState;
  now(): Date;
  /** A creation answered (or was adopted): `tempId` is now `id`. */
  created?(tempId: number, id: number): void;
  /** The id is already another temporary id's (an adoption must not take it twice). */
  taken?(id: number): boolean;
  /** The write landed but its readback failed: read the board again later. */
  refreshLater?(): void;
  /** A comment op's write landed: how the card's comment listing changed. */
  commented?(cardId: number, change: CommentChanged): void;
}

export type { Commit };

/** The op refers to an item whose creation failed: drop it without a notice. */
export class SkipOp extends Error {}

/** At run time: the server id (the creation ran before), or skip if the creation failed. */
function realId(ctx: ExecContext, id: number): number {
  const real = ctx.resolveId(id);
  if (real < 0) throw new SkipOp();
  return real;
}

/** The card's current route, from the confirmed state. */
export function cardRef(ctx: ExecContext, cardId: number): CardRef {
  const id = realId(ctx, cardId);
  const state = ctx.confirmed();
  const card = findCard(state, id);
  if (!card) throw new HttpError('The card no longer exists.', 404);
  return { boardId: state.board.id, stackId: card.stackId, cardId: id };
}

/** Deck's answer for an id it doesn't have (or won't show): 403, or 404. */
function missing(err: unknown): boolean {
  return err instanceof HttpError && !(err instanceof AuthError) && (err.status === 403 || err.status === 404);
}

/** A create's (or comment's) first attempt: now, and the ids its container has in `state` (spec decision 8). */
export function sentStamp(op: DeckOp, state: BoardState, now: Date, resolve: (id: number) => number, boards: number[] = []): SentStamp | undefined {
  const at = now.toISOString();
  switch (op.kind) {
    case 'createCard': {
      const stack = state.stacks.find((s) => s.id === resolve(op.stackId));
      return { at, known: stack?.cards.map((c) => c.id) ?? [] };
    }
    case 'createStack':
      return { at, known: state.stacks.map((s) => s.id) };
    case 'createBoard':
      return { at, known: boards };
    case 'addComment':
      return { at, known: [] };
    default:
      return undefined;
  }
}

/** The requests of one op, with the board's existence checks. */
class Run {
  readonly boardId: number;

  constructor(readonly api: DeckApi, readonly ctx: ExecContext) {
    this.boardId = ctx.confirmed().board.id;
  }

  ref(card: Pick<DeckCard, 'id' | 'stackId'>): CardRef {
    return { boardId: this.boardId, stackId: card.stackId, cardId: card.id };
  }

  /** "Board › Column" for a card's conflict. */
  where(stackId: number): string {
    const state = this.ctx.confirmed();
    const column = state.stacks.find((s) => s.id === stackId)?.title;
    return column ? `${state.board.title} › ${column}` : state.board.title;
  }

  /** #47: the board is gone in the cloud while changes wait. */
  boardGone(): OpConflict {
    const board = this.ctx.confirmed().board;
    return new OpConflict({
      kind: 'containerGone', object: { type: 'board', id: board.id, title: board.title, where: 'Boards' },
      options: BOARD_GONE, hold: { board: true },
    });
  }

  /** The board as the cloud has it now (also archived), or undefined when it is deleted. */
  async fetchBoard(): Promise<DeckBoard | undefined> {
    try {
      return await this.api.getBoard(this.boardId);
    } catch (err) {
      if (missing(err)) return undefined;
      throw err;
    }
  }

  /** The board as the cloud has it now, its tags included; archived or deleted it is gone (#47). */
  async board(): Promise<DeckBoard> {
    const board = await this.fetchBoard();
    if (!board || board.archived) throw this.boardGone();
    return board;
  }

  async stacks(): Promise<DeckStack[]> {
    try {
      return await this.api.listStacks(this.boardId);
    } catch (err) {
      if (missing(err)) await this.board();
      throw err;
    }
  }

  /** The card as the cloud has it now (also archived), or null when it is gone. */
  async read(id: number, stackHint: number): Promise<CardRead | null> {
    const stackId = findCard(this.ctx.confirmed(), id)?.stackId ?? stackHint;
    try {
      return await this.api.readCard(this.ref({ id, stackId }));
    } catch (err) {
      if (!missing(err)) throw err;
    }
    // Deleted, or the route was stale: the listing says (a card still listed is read at its place).
    const listed = findCard({ stacks: await this.stacks() }, id);
    if (!listed) return null;
    return this.api.readCard(this.ref(listed));
  }

  /** The column's name: from the op, else as last confirmed. */
  columnTitle(id: number, named?: string): string {
    return named ?? this.ctx.confirmed().stacks.find((s) => s.id === id)?.title ?? 'Column';
  }

  /** #41: the column the op puts a card in is gone in the cloud. */
  columnGone(id: number, named: string | undefined, card: { id: number; title: string }): OpConflict {
    const title = this.columnTitle(id, named);
    return new OpConflict({
      kind: 'containerGone', object: { type: 'card', id: card.id, title: card.title, where: `${this.ctx.confirmed().board.title} › ${title}` },
      options: COLUMN_GONE, detail: { texts: [card.title] }, hold: { column: { id, title } },
    });
  }
}

export async function runOp(api: DeckApi, op: DeckOp, ctx: ExecContext): Promise<Commit> {
  if ('tempId' in op && ctx.resolveId(op.tempId) > 0) {
    // It was created before (its id was stored, then the app stopped before the op was done):
    // adopt that item instead of creating a second one, and read the board to show it.
    ctx.refreshLater?.();
    return (s) => s;
  }
  if (op.kind === 'addComment' || op.kind === 'editComment' || op.kind === 'deleteComment') return comment(api, op, ctx);
  // After a sign-in the whole op runs again, from its reads (see above).
  return runInSession(api.session, () => send(new Run(api, ctx), op));
}

function send(run: Run, op: Exclude<DeckOp, CommentOp>): Promise<Commit> {
  switch (op.kind) {
    case 'createCard':
      return createCard(run, op);
    case 'editCard':
      return editCard(run, op);
    case 'moveCard':
      return moveCard(run, op);
    case 'archiveCard':
    case 'deleteCard':
      return removeCard(run, op);
    case 'createStack':
      return createStack(run, op);
    case 'renameStack':
      return renameStack(run, op);
    case 'moveStack':
      return moveStack(run, op);
    case 'deleteStack':
      return deleteStack(run, op);
    case 'createLabel':
      return createLabel(run, op);
    case 'updateLabel':
      return updateLabel(run, op);
    case 'deleteLabel':
      return deleteLabel(run, op);
    case 'updateBoard':
      return updateBoard(run, op);
    case 'archiveBoard':
    case 'deleteBoard':
      return removeBoard(run, op);
    case 'createBoard':
      return createBoard(run, op);
  }
}

type Op<K extends DeckOp['kind']> = Extract<DeckOp, { kind: K }>;

/**
 * How far this device's clock may be off the server's. The stamp is device time and `lastModified`
 * server time: the `known` and `taken` exclusions are the main guard, the recency check only rules
 * out items much older than the POST.
 */
export const CLOCK_SKEW_SECONDS = 15 * 60;

/** An item made at or after the stamp (by the server's clock, within the skew): it may be the lost one. */
const sinceStamp = (sent: SentStamp) => (lastModified: number | undefined) =>
  lastModified === undefined || lastModified >= Math.floor(Date.parse(sent.at) / 1000) - CLOCK_SKEW_SECONDS;

// -- cards ---------------------------------------------------------------------------------------

async function createCard(run: Run, op: Op<'createCard'>): Promise<Commit> {
  const { ctx } = run;
  const sid = realId(ctx, op.stackId);
  let stacks: DeckStack[] | undefined;
  if (op.sent) {
    // A POST went out before and its answer may be lost: a new card with the title is that one.
    stacks = await run.stacks();
    const known = new Set(op.sent.known);
    const recent = sinceStamp(op.sent);
    const found = stacks.find((s) => s.id === sid)?.cards.find((c) =>
      !known.has(c.id) && !ctx.taken?.(c.id) && c.title === op.title && recent(c.lastModified));
    if (found) {
      ctx.created?.(op.tempId, found.id);
      return (s) => placeCard(s, found);
    }
  }
  let stack = (stacks ?? ctx.confirmed().stacks).find((x) => x.id === sid);
  if (!stack && !stacks) stack = (await run.stacks()).find((x) => x.id === sid);
  const gone = () => run.columnGone(sid, op.column, { id: op.tempId, title: op.title });
  if (!stack) throw gone();
  const order = nextOrder(stack.cards);
  let created: DeckCard;
  try {
    created = await run.api.createCard(run.boardId, sid, { title: op.title, order, ...op.fields });
  } catch (err) {
    if (missing(err) && !(await run.stacks()).some((x) => x.id === sid)) throw gone();
    throw err;
  }
  ctx.created?.(op.tempId, created.id);
  return (s) => placeCard(s, created);
}

/** The card as shown to the user for a conflict: its id, title and "Board › Column". */
function cardObject(run: Run, card: DeckCard): ConflictDraft['object'] {
  return { type: 'card', id: card.id, title: card.title, where: run.where(card.stackId) };
}

/** Reads the card for an edit or a move: gone (#40) and archived (#39) ask first. */
async function editable(run: Run, op: Op<'editCard' | 'moveCard'>, id: number): Promise<CardRead> {
  const read = await run.read(id, op.base.stackId);
  const mine = op.kind === 'editCard' ? wantedCard(op) : op.base;
  const object = cardObject(run, { ...mine, id });
  if (!read) throw new OpConflict({ kind: 'editedDeleted', object, options: CARD_GONE, detail: { texts: texts(mine) } });
  if (!read.card.archived) return read;
  if (!op.unarchive) throw new OpConflict({ kind: 'editedDeleted', object, options: CARD_ARCHIVED });
  await run.api.setArchived(read.ref, false);
  return run.api.readCard(read.ref);
}

/** A card's texts to Copy before a choice that drops them. */
function texts(card: Pick<DeckCard, 'title' | 'description'>): string[] {
  return [card.title, card.description].filter((t) => t.trim() !== '');
}

/**
 * #32-#36, #42: three-way merge of the fields Forgor edits (`mergeCard`), then the tag set by assign
 * and remove calls and one full PUT of the merged text, due and done over the read (fields Forgor
 * doesn't edit go back as read). Nothing unchanged is written.
 */
async function editCard(run: Run, raw: Op<'editCard'>): Promise<Commit> {
  const { ctx, api } = run;
  const op = resolveOp(raw, ctx.resolveId) as Op<'editCard'>;
  const id = realId(ctx, op.cardId);
  const read = await editable(run, op, id);
  const fresh = read.card;
  const base: CardFields = {
    ...cardFields(op.base), description: op.openedDescription ?? op.base.description,
    ...(op.shownLabels ? { labels: op.shownLabels } : {}),
  };
  const { labels: _, ...changed } = op.fields;
  const mine: Partial<CardFields> = { ...changed };
  // The whole wanted set, relative to the tags shown when it was made.
  if (op.fields.labels) mine.labels = op.fields.labels;
  const { value, conflicts } = mergeCard(base, mine, cardFields(fresh));
  if (conflicts.length) throw new OpConflict({ kind: 'fields', object: cardObject(run, fresh), fields: conflicts });

  const cloudLabels = fresh.labels.map((l) => l.id);
  const labelIds = value.labels.map((l) => realId(ctx, l));
  const landed: number[] = [];
  for (const l of labelIds.filter((x) => !cloudLabels.includes(x))) {
    try {
      await api.assignLabel(read.ref, l);
      landed.push(l);
    } catch (err) {
      // #36: a tag assigned here that the cloud deleted (Deck refuses the assign).
      if (err instanceof HttpError && !(err instanceof AuthError) && !(await run.board()).labels.some((x) => x.id === l)) {
        const label = labelInfo(ctx, op, l);
        const draft: ConflictDraft = {
          kind: 'labelGone', object: cardObject(run, fresh), options: LABEL_GONE, detail: { affected: [label.title] }, hold: { label },
        };
        throw new OpConflict(draft, landed.length ? assigned(run, raw, read, landed) : undefined);
      }
      throw err;
    }
  }
  for (const l of cloudLabels.filter((x) => !labelIds.includes(x))) await api.removeLabel(read.ref, l);
  const { title, description, duedate, done } = value;
  const write: CardWriteFields = { title, description, duedate, done };
  const same = (Object.keys(write) as (keyof CardWriteFields)[]).every((f) => write[f] === fresh[f]);
  const saved = same ? fresh : await api.updateCard(read, write);
  const labels = await savedLabels(run, op.base, read, labelIds);
  return (s) => placeCard(s, { ...saved, labels });
}

/** The tags an edit can name by id: its base card's, the board's as confirmed, the card's as read. */
function knownLabels(run: Run, base: DeckCard, read: CardRead): Map<number, DeckLabel> {
  const known = new Map<number, DeckLabel>();
  for (const l of [...base.labels, ...run.ctx.confirmed().board.labels, ...read.card.labels]) {
    const id = run.ctx.resolveId(l.id);
    known.set(id, { ...l, id });
  }
  return known;
}

/** The card's tags after the edit: from the tags known here, or read back when one is new to the app. */
async function savedLabels(run: Run, base: DeckCard, read: CardRead, ids: number[]): Promise<DeckLabel[]> {
  const known = knownLabels(run, base, read);
  const labels = ids.map((id) => known.get(id));
  if (labels.every((l) => l !== undefined)) return labels as DeckLabel[];
  return (await run.api.getCard(read.ref)).labels;
}

/**
 * #36 found after other assigns landed: the op's shown tags take them in (so the re-run reads a
 * later removal of one as a removal, not as the cloud's add), and the confirmed card has them.
 */
function assigned(run: Run, raw: Op<'editCard'>, read: CardRead, landed: number[]): OpProgress {
  const shown = raw.shownLabels ?? raw.base.labels.map((l) => l.id);
  const known = knownLabels(run, raw.base, read);
  const add = landed.map((id) => known.get(id)).filter((l): l is DeckLabel => l !== undefined);
  return {
    op: { ...raw, shownLabels: [...new Set([...shown, ...landed])] },
    commit: (s) => withCard(s, read.card.id, (c) => ({ ...c, labels: [...c.labels, ...add.filter((l) => !c.labels.some((x) => x.id === l.id))] })),
  };
}

/** A tag's name and colour as last known (to recreate it). */
function labelInfo(ctx: ExecContext, op: Op<'editCard'>, id: number): DeckLabel {
  const known = [...ctx.confirmed().board.labels, ...op.base.labels];
  return known.find((l) => ctx.resolveId(l.id) === id) ?? { id, title: '', color: '' };
}

/**
 * #37, #38, #41: the card moves when the cloud left it where it was (or it is there already); the
 * index is taken in the target as the cloud has it (local order wins).
 */
async function moveCard(run: Run, raw: Op<'moveCard'>): Promise<Commit> {
  const { ctx } = run;
  const op = resolveOp(raw, ctx.resolveId) as Op<'moveCard'>;
  const id = realId(ctx, op.cardId);
  const sid = realId(ctx, op.stackId);
  const read = await editable(run, op, id);
  const fresh = read.card;
  const stacks = await run.stacks();
  const target = stacks.find((s) => s.id === sid);
  if (!target) throw run.columnGone(sid, op.column, fresh);
  const base = op.base.stackId;
  if (fresh.stackId !== base && fresh.stackId !== sid) {
    const cloud = stacks.find((s) => s.id === fresh.stackId)?.title ?? '';
    throw new OpConflict({
      kind: 'moveClash', object: cardObject(run, fresh), options: MOVE_CLASH(target.title, cloud), hold: { cloudStack: fresh.stackId },
    });
  }
  const index = moveIndex(op.index)(target.cards, id);
  // There already (the cloud made the same move, or this op ran before): only the index is applied (#38).
  if (target.cards.findIndex((c) => c.id === id) === index) return (s) => ({ ...s, stacks: sortStacks(stacks) });
  await run.api.moveCard(read.ref, { stackId: sid, order: index });
  // Deck renumbered the target stack and bumped every card in it: take its answer.
  const after = await run.api.listStacks(run.boardId);
  return (s) => ({ ...s, stacks: sortStacks(after) });
}

/** The fields Forgor shows differ (title, description, due, done, tags): a delete asks first (#40). */
function shownChanged(base: DeckCard, fresh: DeckCard, resolve: (id: number) => number): boolean {
  const a = cardFields(base);
  const b = cardFields(fresh);
  const labels = new Set(a.labels.map(resolve));
  return a.title !== b.title || a.description !== b.description || a.duedate !== b.duedate || !!a.done !== !!b.done ||
    labels.size !== b.labels.length || b.labels.some((l) => !labels.has(l));
}

async function removeCard(run: Run, op: Op<'archiveCard' | 'deleteCard'>): Promise<Commit> {
  const { ctx } = run;
  const id = realId(ctx, op.cardId);
  const gone: Commit = (s) => withCard(s, id, () => null);
  const read = await run.read(id, op.base.stackId);
  if (!read) return gone; // gone on both sides
  const fresh = read.card;
  if (op.kind === 'archiveCard') {
    if (!fresh.archived) await run.api.setArchived(read.ref, true);
    return gone;
  }
  if (!op.force && shownChanged(op.base, fresh, ctx.resolveId)) {
    throw new OpConflict({ kind: 'deletedEdited', object: cardObject(run, fresh), options: CARD_EDITED });
  }
  await run.api.deleteCard(read.ref);
  return gone;
}

// -- stacks --------------------------------------------------------------------------------------

async function createStack(run: Run, op: Op<'createStack'>): Promise<Commit> {
  const { ctx } = run;
  const add = (created: DeckStack): Commit => (s) => ({
    ...s, stacks: sortStacks([...s.stacks.filter((x) => x.id !== created.id), created]),
  });
  let stacks: DeckStack[] | undefined;
  if (op.sent) {
    stacks = await run.stacks();
    const known = new Set(op.sent.known);
    const recent = sinceStamp(op.sent);
    const found = stacks.find((x) => !known.has(x.id) && !ctx.taken?.(x.id) && x.title === op.title && recent(x.lastModified));
    if (found) {
      ctx.created?.(op.tempId, found.id);
      return add(found);
    }
  }
  const order = nextOrder(stacks ?? ctx.confirmed().stacks);
  const created = await run.api.createStack(run.boardId, op.title, order);
  ctx.created?.(op.tempId, created.id);
  return add(created);
}

/** A column or tag as the subject of a conflict. */
function namedObject(run: Run, type: 'stack' | 'label', id: number, title: string): ConflictDraft['object'] {
  return { type, id, title, where: run.ctx.confirmed().board.title };
}

/** #43: the name three-way; a column deleted in the cloud asks first. */
async function renameStack(run: Run, op: Op<'renameStack'>): Promise<Commit> {
  const id = realId(run.ctx, op.stackId);
  const fresh = (await run.stacks()).find((s) => s.id === id);
  if (!fresh) {
    throw new OpConflict({ kind: 'editedDeleted', object: namedObject(run, 'stack', id, op.title), options: RENAMED_GONE('Column') });
  }
  const { value, conflicts } = mergeNamed({ title: op.base }, { title: op.title }, { title: fresh.title });
  if (conflicts.length) throw new OpConflict({ kind: 'fields', object: namedObject(run, 'stack', id, fresh.title), fields: conflicts });
  if (value.title !== fresh.title) await run.api.updateStack(run.boardId, id, { title: value.title });
  return (s) => renameStackState(s, id, value.title);
}

/** Column order never conflicts (#43): the move is made among the columns the cloud has now. */
async function moveStack(run: Run, op: Op<'moveStack'>): Promise<Commit> {
  const id = realId(run.ctx, op.stackId);
  const stacks = await run.stacks();
  if (!stacks.some((s) => s.id === id)) return (s) => s; // gone: nothing to order
  const before = new Map(stacks.map((x) => [x.id, x.order]));
  const changed = reorderStacks(stacks, id, op.index).filter((x) => before.get(x.id) !== x.order);
  for (const x of changed) await run.api.updateStack(run.boardId, x.id, { order: x.order });
  const orders = new Map(changed.map((x) => [x.id, x.order]));
  return (s) => ({
    ...s,
    stacks: sortStacks(stacks.map((x) => (orders.has(x.id) ? { ...x, order: orders.get(x.id)! } : x))),
  });
}

/** #44: cards the cloud added to (or moved into) the column ask first. */
async function deleteStack(run: Run, op: Op<'deleteStack'>): Promise<Commit> {
  const { ctx } = run;
  const id = realId(ctx, op.stackId);
  const fresh = (await run.stacks()).find((s) => s.id === id);
  const removed: Commit = (s) => removeStackState(s, id);
  if (!fresh) return removed; // deleted on both sides
  const known = new Set(op.base.cards.map((c) => ctx.resolveId(c.id)));
  const added = fresh.cards.filter((c) => !known.has(c.id));
  if (added.length && !op.force) {
    throw new OpConflict({
      kind: 'containerDeleteChanged', object: namedObject(run, 'stack', id, fresh.title), options: DELETE_CHANGED('Delete', 'Column'),
      detail: { affected: added.map((c) => c.title), keys: added.map((c) => String(c.id)) },
    });
  }
  await run.api.deleteStack(run.boardId, id);
  return removed;
}

// -- labels --------------------------------------------------------------------------------------

/** The board with `label` in its tags (replacing one with its id). */
const withBoardLabel = (label: DeckLabel): Commit => (s) => ({
  ...s, board: { ...s.board, labels: [...s.board.labels.filter((l) => l.id !== label.id), label] },
});

/** #45: a tag with the name (by `tagKey`) already on the board is adopted: no second tag. */
async function createLabel(run: Run, op: Op<'createLabel'>): Promise<Commit> {
  const board = await run.board();
  const same = board.labels.find((l) => tagKey(l.title) === tagKey(op.title));
  if (same) {
    run.ctx.created?.(op.tempId, same.id);
    return withBoardLabel(same);
  }
  const label = await run.api.createLabel(run.boardId, { title: op.title, color: op.color });
  run.ctx.created?.(op.tempId, label.id);
  return withBoardLabel(label);
}

/**
 * #46: name and colour three-way. #45: renamed to a name another tag has, it merges into that tag
 * (its cards get the other tag, then it is deleted, as in labels.ts). Only changed fields are sent
 * (the PUT takes the others from the read).
 */
async function updateLabel(run: Run, op: Op<'updateLabel'>): Promise<Commit> {
  const id = realId(run.ctx, op.labelId);
  const board = await run.board();
  const fresh = board.labels.find((l) => l.id === id);
  if (!fresh) {
    const title = op.patch.title ?? op.base?.title ?? '';
    throw new OpConflict({ kind: 'editedDeleted', object: namedObject(run, 'label', id, title), options: RENAMED_GONE('Tag') });
  }
  const { value, conflicts } = mergeNamed(op.base ?? fresh, op.patch, fresh);
  if (conflicts.length) throw new OpConflict({ kind: 'fields', object: namedObject(run, 'label', id, fresh.title), fields: conflicts });
  const renamed = value.title !== fresh.title;
  const other = renamed ? board.labels.find((l) => l.id !== id && tagKey(l.title) === tagKey(value.title)) : undefined;
  if (other) return mergeLabelInto(run, id, other);
  const patch = {
    ...(renamed ? { title: value.title } : {}),
    ...(!sameColor(value.color, fresh.color) ? { color: value.color } : {}),
  };
  if (!Object.keys(patch).length) return (s) => withLabel(s, id, fresh);
  const label = await run.api.updateLabel(run.boardId, id, patch, fresh);
  return (s) => withLabel(s, id, label);
}

/** Every card carrying tag `id` gets `target` (a no-op where it has it), then `id` is deleted. */
async function mergeLabelInto(run: Run, id: number, target: DeckLabel): Promise<Commit> {
  const stacks = await run.stacks();
  for (const card of stacks.flatMap((s) => s.cards)) {
    if (card.labels.some((l) => l.id === id)) await run.api.assignLabel(run.ref(card), target.id);
  }
  await run.api.deleteLabel(run.boardId, id);
  return (s) => {
    const merged = withLabel(withBoardLabel(target)(s), id);
    const carried = new Set(stacks.flatMap((x) => x.cards).filter((c) => c.labels.some((l) => l.id === id)).map((c) => c.id));
    return {
      ...merged,
      stacks: merged.stacks.map((x) => ({
        ...x,
        cards: x.cards.map((c) => (carried.has(c.id) && !c.labels.some((l) => l.id === target.id)
          ? { ...c, labels: [...c.labels, target] } : c)),
      })),
    };
  };
}

async function deleteLabel(run: Run, op: Op<'deleteLabel'>): Promise<Commit> {
  const id = realId(run.ctx, op.labelId);
  try {
    await run.api.deleteLabel(run.boardId, id);
  } catch (err) {
    // Deleted in the cloud too: done.
    if (!missing(err) || (await run.board()).labels.some((l) => l.id === id)) throw err;
  }
  return (s) => withLabel(s, id);
}

// -- the board -----------------------------------------------------------------------------------

/** #47: name and colour three-way; only changed fields are sent (the PUT takes the others from the read). */
async function updateBoard(run: Run, op: Op<'updateBoard'>): Promise<Commit> {
  const fresh = await run.board();
  const { value, conflicts } = mergeNamed(op.base, op.patch, fresh);
  if (conflicts.length) {
    throw new OpConflict({ kind: 'fields', object: { type: 'board', id: fresh.id, title: fresh.title, where: 'Boards' }, fields: conflicts });
  }
  const patch = {
    ...(value.title !== fresh.title ? { title: value.title } : {}),
    ...(!sameColor(value.color, fresh.color) ? { color: value.color } : {}),
  };
  if (!Object.keys(patch).length) return (s) => withBoard(s, fresh);
  const board = await run.api.updateBoard(run.boardId, patch, fresh);
  return (s) => withBoard(s, board);
}

/** #47: cards the cloud added since (not in `cards`) ask first; a board gone already is done. */
async function removeBoard(run: Run, op: Op<'archiveBoard' | 'deleteBoard'>): Promise<Commit> {
  const archive = op.kind === 'archiveBoard';
  const done: Commit = (s) => removeBoardState(s, archive);
  const fresh = await run.fetchBoard();
  // Deleted in the cloud (or, for an archive, archived there): done.
  if (!fresh || (archive && fresh.archived)) return done;
  if (!fresh.archived && op.cards && !op.force) {
    const known = new Set(op.cards.map(run.ctx.resolveId));
    const added = (await run.stacks()).flatMap((s) => s.cards).filter((c) => !known.has(c.id));
    if (added.length) {
      throw new OpConflict({
        kind: 'containerDeleteChanged', object: { type: 'board', id: fresh.id, title: fresh.title, where: 'Boards' },
        options: DELETE_CHANGED(archive ? 'Archive' : 'Delete', 'Board'),
        detail: { affected: added.map((c) => c.title), keys: added.map((c) => String(c.id)) },
      });
    }
  }
  try {
    if (archive) await run.api.updateBoard(run.boardId, { archived: true }, fresh);
    else await run.api.deleteBoard(run.boardId);
  } catch (err) {
    if (!missing(err) || !fresh.archived) throw err;
  }
  return done;
}

/** Created by the board-list owner; a create sent before adopts a new board with its title and colour. */
async function createBoard(run: Run, op: Op<'createBoard'>): Promise<Commit> {
  const { ctx } = run;
  if (op.sent) {
    const known = new Set(op.sent.known);
    const boards = await run.api.listBoards();
    const recent = sinceStamp(op.sent);
    const found = boards.find((b) =>
      !known.has(b.id) && !ctx.taken?.(b.id) && b.title === op.title && sameColor(b.color, op.color) && recent(b.lastModified));
    if (found) {
      ctx.created?.(op.tempId, found.id);
      return (s) => s;
    }
  }
  const board = await run.api.createBoard({ title: op.title, color: op.color });
  ctx.created?.(op.tempId, board.id);
  return (s) => s;
}

// -- comments ------------------------------------------------------------------------------------

type CommentOp = Op<'addComment' | 'editComment' | 'deleteComment'>;

/**
 * A comment POST whose delivery is uncertain (it failed after it may have reached the server): the
 * op is refused with this warning, never sent again by itself nor adopted by its text (only the
 * user's Retry sends it again).
 */
export class UncertainPost extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UncertainPost';
  }
}

const UNCERTAIN = 'This comment may already be posted.';

/** Why a comment stamped before a restart (its POST cut short) is refused instead of sent. */
export const INTERRUPTED_POST = `${UNCERTAIN} Sending it was interrupted.`;

/**
 * #49, #50. Each request runs in the write session on its own, so a sign-in resumes that request,
 * never the op (a POST that landed is not sent again because its readback needed a sign-in).
 */
async function comment(api: DeckApi, op: CommentOp, ctx: ExecContext): Promise<Commit> {
  const run = new Run(api, ctx);
  switch (op.kind) {
    case 'addComment': return addComment(run, op);
    case 'editComment': return editComment(run, op, realId(ctx, op.cardId));
    case 'deleteComment': return deleteComment(run, op, realId(ctx, op.cardId));
  }
}

const inSession = <T>(run: Run, request: () => Promise<T>) => runInSession(run.api.session, request);

/** The comment's subject for a conflict: "Comment on “Card”", where the card is. */
function commentObject(run: Run, key: number | string, cardId: number): ConflictDraft['object'] {
  const card = findCard(run.ctx.confirmed(), cardId);
  const title = card ? `Comment on \u201c${card.title}\u201d` : 'Comment';
  return { type: 'comment', id: key, title, where: card ? run.where(card.stackId) : run.ctx.confirmed().board.title };
}

/** #50: the card a comment goes to is gone in the cloud (Copy the text, or Discard). */
function cardGone(run: Run, key: number | string, cardId: number, text: string): OpConflict {
  return new OpConflict({ kind: 'containerGone', object: commentObject(run, key, cardId), options: COMMENT_CARD_GONE, detail: { texts: [text] } });
}

/** The card's route as last confirmed (comment routes need only its id). */
function commentRef(run: Run, cardId: number): CardRef {
  return run.ref({ id: cardId, stackId: findCard(run.ctx.confirmed(), cardId)?.stackId ?? 0 });
}

/** After a write: the card's comment count read back. A failed readback must never invite a duplicate POST. */
async function readBack(run: Run, ref: CardRef): Promise<Commit> {
  try {
    const fresh = await inSession(run, () => run.api.getCard(ref));
    return (state) => placeCard(state, fresh);
  } catch {
    run.ctx.refreshLater?.();
    return (state) => state;
  }
}

/** Never conflicts, unless the card is gone (#50), also when it was never created (its create was discarded). */
async function addComment(run: Run, op: Op<'addComment'>): Promise<Commit> {
  const id = run.ctx.resolveId(op.cardId);
  if (id < 0) throw cardGone(run, `new:${op.opId}`, id, op.message);
  const read = await inSession(run, () => run.read(id, commentRef(run, id).stackId));
  if (!read) throw cardGone(run, `new:${op.opId}`, id, op.message);
  const { posted, listed } = await postComment(run.api, read.ref, op.message);
  run.ctx.commented?.(id, { added: posted });
  // The listing accounts for the card's count: the card as read, with this comment counted.
  if (listed === read.card.commentsCount) return (state) => placeCard(state, { ...read.card, commentsCount: listed + 1 });
  return readBack(run, read.ref);
}

/** The card's comments now; a card gone in the cloud is #50 (its comments went with it). */
async function listedComments(run: Run, op: CommentOp, id: number, text: string): Promise<DeckComment[]> {
  const ref = commentRef(run, id);
  try {
    return await inSession(run, () => run.api.listComments(ref));
  } catch (err) {
    if (!missing(err) || (await inSession(run, () => run.read(id, ref.stackId)))) throw err;
    throw cardGone(run, 'commentId' in op ? op.commentId : `new:${op.opId}`, id, text);
  }
}

/**
 * #49: my edit three-way on words against the comment as the cloud has it now; an overlap records a
 * `text` conflict, and a comment deleted in the cloud asks (post my text as a new comment, or discard).
 */
async function editComment(run: Run, op: Op<'editComment'>, id: number): Promise<Commit> {
  const fresh = (await listedComments(run, op, id, op.message)).find((c) => c.id === op.commentId);
  if (!fresh) {
    throw new OpConflict({
      kind: 'editedDeleted', object: commentObject(run, op.commentId, id), options: COMMENT_GONE, detail: { texts: [op.message] },
    });
  }
  const { value, conflicts } = mergeComment(op.base, op.message, fresh.message);
  if (conflicts.length) throw new OpConflict({ kind: 'fields', object: commentObject(run, op.commentId, id), fields: conflicts });
  const saved = value === fresh.message ? fresh
    : await inSession(run, () => run.api.updateComment(commentRef(run, id), op.commentId, value));
  run.ctx.commented?.(id, { edited: { ...fresh, ...saved, message: value } });
  return (state) => state;
}

/** Deletes never conflict: a comment (or card) the cloud deleted too is done. */
async function deleteComment(run: Run, op: Op<'deleteComment'>, id: number): Promise<Commit> {
  const ref = commentRef(run, id);
  try {
    await inSession(run, () => run.api.deleteComment(ref, op.commentId));
  } catch (err) {
    if (!missing(err)) throw err;
    // Not the author's to delete, or gone: only gone is done.
    const listed = await listedComments(run, op, id, '').catch((e) => {
      if (e instanceof OpConflict) return [];
      throw e;
    });
    if (listed.some((c) => c.id === op.commentId)) throw err;
  }
  run.ctx.commented?.(id, { deleted: op.commentId });
  return findCard(run.ctx.confirmed(), id) ? readBack(run, ref) : (state) => state;
}

/**
 * Posts once. Any failure but a sign-in may have reached the server: the baseline (listed first)
 * tells a new matching comment, and the op is refused with the warning (`UncertainPost`). Returns
 * the comment and how many the baseline listed.
 */
async function postComment(api: DeckApi, ref: CardRef, message: string): Promise<{ posted: DeckComment; listed: number }> {
  const comments = await runInSession(api.session, () => api.listComments(ref));
  // The baseline excludes older identical posts, including ones in the same second.
  const before = new Set(comments.map(c => c.id));
  try {
    return { posted: await runInSession(api.session, () => api.createComment(ref, message)), listed: comments.length };
  } catch (error) {
    const category = errorCategory(error);
    if (category === 'auth') throw error;
    const warning = `${UNCERTAIN} ${errorText(error)}`;
    if (category === 'offline') {
      // Only verification can resume after an ambiguous POST. Even an empty
      // read can race a late commit, so it cannot rule out a duplicate.
      const after = await runInSession(api.session, () => api.listComments(ref)).catch(() => []);
      if (after.some(c => c.isOwn === true && c.message === message && !before.has(c.id))) {
        throw new UncertainPost(`${warning} A matching comment appeared.`);
      }
    }
    throw new UncertainPost(warning);
  }
}
