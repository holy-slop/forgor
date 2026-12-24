import { sameColor, tagKey } from '../../model';
import { errorCategory, errorText } from '../errorText';
import { AuthError, HttpError } from '../errors';
import { runInSession } from '../session';
import {
  BOARD_GONE, CARD_ARCHIVED, CARD_EDITED, CARD_GONE, COLUMN_GONE, DELETE_CHANGED, LABEL_GONE, MOVE_CLASH, OpConflict,
  RENAMED_GONE, wantedCard, type ConflictDraft,
} from './conflicts';
import { cardFields, mergeCard, mergeNamed, type CardFields } from './merge';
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
import type { CardFieldsWrite, CardRef, DeckApi, DeckBoard, DeckCard, DeckLabel, DeckStack } from './types';

/**
 * Sends one `DeckOp` and resolves with how its answer folds into the confirmed state. The caller
 * (the board controller's single FIFO worker) runs ops one at a time; each request runs in the
 * write session on its own, so a sign-in in the middle never repeats a write that already landed.
 *
 * Every op reads what it changes first and merges with it (spec "Deck: one serializable queue"):
 * the op's `base` is what the user saw, the fresh read is the cloud. Where both changed and no rule
 * decides, the op throws `OpConflict` before writing anything; the controller holds it. So an op that
 * stopped part-way (offline) runs again from the start without asking: what it wrote already is the
 * cloud's value now and equals its own. A missing item (Deck answers 403 or 404) is told apart from
 * a forbidden one by listing the board again; a gone item goes through the existence cases.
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

/** A create's first attempt: now, and the ids its container has in `state` (spec decision 8). */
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

  call<T>(request: () => Promise<T>): Promise<T> {
    return runInSession(this.api.session, request);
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

  /** The board as the cloud has it now (its tags included). */
  async board(): Promise<DeckBoard> {
    const boards = await this.call(() => this.api.listBoards());
    const board = boards.find((b) => b.id === this.boardId);
    if (!board) throw this.boardGone();
    return board;
  }

  async stacks(): Promise<DeckStack[]> {
    try {
      return await this.call(() => this.api.listStacks(this.boardId));
    } catch (err) {
      if (missing(err)) await this.board();
      throw err;
    }
  }

  /** The card as the cloud has it now (also archived), or null when it is gone. */
  async card(id: number, stackHint: number): Promise<DeckCard | null> {
    const stackId = findCard(this.ctx.confirmed(), id)?.stackId ?? stackHint;
    try {
      return await this.call(() => this.api.getCard(this.ref({ id, stackId })));
    } catch (err) {
      if (!missing(err)) throw err;
    }
    // Deleted, or the route was stale: the listing says (a card still listed is read at its place).
    const listed = findCard({ stacks: await this.stacks() }, id);
    if (!listed) return null;
    return this.call(() => this.api.getCard(this.ref(listed)));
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
  const run = new Run(api, ctx);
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
    case 'addComment':
    case 'editComment':
    case 'deleteComment':
      return comment(api, op, ctx);
  }
}

type Op<K extends DeckOp['kind']> = Extract<DeckOp, { kind: K }>;

/** The second the stamp was made, as Deck's `lastModified`. */
const stampSeconds = (sent: SentStamp) => Math.floor(Date.parse(sent.at) / 1000);

// -- cards ---------------------------------------------------------------------------------------

async function createCard(run: Run, op: Op<'createCard'>): Promise<Commit> {
  const { ctx } = run;
  const sid = realId(ctx, op.stackId);
  let stacks: DeckStack[] | undefined;
  if (op.sent) {
    // A POST went out before and its answer may be lost: a new card with the title is that one.
    stacks = await run.stacks();
    const known = new Set(op.sent.known);
    const since = stampSeconds(op.sent);
    const found = stacks.find((s) => s.id === sid)?.cards.find((c) =>
      !known.has(c.id) && !ctx.taken?.(c.id) && c.title === op.title && c.lastModified >= since);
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
    created = await run.call(() => run.api.createCard(run.boardId, sid, { title: op.title, order, ...op.fields }));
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
async function editable(run: Run, op: Op<'editCard' | 'moveCard'>, id: number): Promise<DeckCard> {
  const fresh = await run.card(id, op.base.stackId);
  const mine = op.kind === 'editCard' ? wantedCard(op) : op.base;
  const object = cardObject(run, { ...mine, id });
  if (!fresh) throw new OpConflict({ kind: 'editedDeleted', object, options: CARD_GONE, detail: { texts: texts(mine) } });
  if (!fresh.archived) return fresh;
  if (!op.unarchive) throw new OpConflict({ kind: 'editedDeleted', object, options: CARD_ARCHIVED });
  await run.call(() => run.api.setArchived(run.ref(fresh), false));
  return run.call(() => run.api.getCard(run.ref(fresh)));
}

/** A card's texts to Copy before a choice that drops them. */
function texts(card: Pick<DeckCard, 'title' | 'description'>): string[] {
  return [card.title, card.description].filter((t) => t.trim() !== '');
}

/**
 * #32-#36, #42: three-way merge of the fields Forgor edits (`mergeCard`), then one full PUT of the
 * merged text, due and done over the fresh card (fields Forgor doesn't edit stay the cloud's), and
 * the tag set by assign and remove calls. Nothing unchanged is written.
 */
async function editCard(run: Run, raw: Op<'editCard'>): Promise<Commit> {
  const { ctx } = run;
  const op = resolveOp(raw, ctx.resolveId) as Op<'editCard'>;
  const id = realId(ctx, op.cardId);
  const fresh = await editable(run, op, id);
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
  const add = value.labels.filter((l) => !cloudLabels.includes(l)).map((l) => realId(ctx, l));
  const remove = cloudLabels.filter((l) => !value.labels.includes(l));
  if (add.length) {
    // #36: a tag assigned here that the cloud deleted.
    const board = await run.board();
    const gone = add.find((l) => !board.labels.some((x) => x.id === l));
    if (gone !== undefined) {
      const label = labelInfo(ctx, op, gone);
      throw new OpConflict({
        kind: 'labelGone', object: cardObject(run, fresh), options: LABEL_GONE, detail: { affected: [label.title] }, hold: { label },
      });
    }
  }
  let saved = fresh;
  // Only what the merge changed: the client fills the rest from its own fresh read, so a cloud
  // change between the two reads (or before a replay after sign-in) is not overwritten.
  const write: CardFieldsWrite = {};
  for (const field of ['title', 'description', 'duedate', 'done'] as const) {
    if (value[field] !== fresh[field]) (write as Record<string, unknown>)[field] = value[field];
  }
  if (Object.keys(write).length) saved = await run.call(() => run.api.updateCard(run.ref(fresh), write));
  for (const l of add) await run.call(() => run.api.assignLabel(run.ref(fresh), l));
  for (const l of remove) await run.call(() => run.api.removeLabel(run.ref(fresh), l));
  if (add.length || remove.length) saved = await run.call(() => run.api.getCard(run.ref(fresh)));
  const card = saved;
  return (s) => placeCard(s, card);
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
  const fresh = await editable(run, op, id);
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
  if (fresh.stackId === sid && base !== sid) return (s) => ({ ...s, stacks: sortStacks(stacks) }); // moved already
  await run.call(() => run.api.moveCard(run.ref(fresh), { stackId: sid, order: moveIndex(op.index)(target.cards, id) }));
  // Deck renumbered the target stack and bumped every card in it: take its answer.
  const after = await run.call(() => run.api.listStacks(run.boardId));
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
  const fresh = await run.card(id, op.base.stackId);
  if (!fresh) return gone; // gone on both sides
  if (op.kind === 'archiveCard') {
    if (!fresh.archived) await run.call(() => run.api.setArchived(run.ref(fresh), true));
    return gone;
  }
  if (!op.force && shownChanged(op.base, fresh, ctx.resolveId)) {
    throw new OpConflict({ kind: 'deletedEdited', object: cardObject(run, fresh), options: CARD_EDITED });
  }
  await run.call(() => run.api.deleteCard(run.ref(fresh)));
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
    const found = stacks.find((x) => !known.has(x.id) && !ctx.taken?.(x.id) && x.title === op.title);
    if (found) {
      ctx.created?.(op.tempId, found.id);
      return add(found);
    }
  }
  const order = nextOrder(stacks ?? ctx.confirmed().stacks);
  const created = await run.call(() => run.api.createStack(run.boardId, op.title, order));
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
  if (value.title !== fresh.title) await run.call(() => run.api.updateStack(run.boardId, id, { title: value.title }));
  return (s) => renameStackState(s, id, value.title);
}

/** Column order never conflicts (#43): the move is made among the columns the cloud has now. */
async function moveStack(run: Run, op: Op<'moveStack'>): Promise<Commit> {
  const id = realId(run.ctx, op.stackId);
  const stacks = await run.stacks();
  if (!stacks.some((s) => s.id === id)) return (s) => s; // gone: nothing to order
  const before = new Map(stacks.map((x) => [x.id, x.order]));
  const changed = reorderStacks(stacks, id, op.index).filter((x) => before.get(x.id) !== x.order);
  for (const x of changed) await run.call(() => run.api.updateStack(run.boardId, x.id, { order: x.order }));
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
  await run.call(() => run.api.deleteStack(run.boardId, id));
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
  const label = await run.call(() => run.api.createLabel(run.boardId, { title: op.title, color: op.color }));
  run.ctx.created?.(op.tempId, label.id);
  return withBoardLabel(label);
}

/**
 * #46: name and colour three-way. #45: renamed to a name another tag has, it merges into that tag
 * (its cards get the other tag, then it is deleted, as in labels.ts). Only changed fields are sent.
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
  const label = await run.call(() => run.api.updateLabel(run.boardId, id, patch));
  return (s) => withLabel(s, id, label);
}

/** Every card carrying tag `id` gets `target` (a no-op where it has it), then `id` is deleted. */
async function mergeLabelInto(run: Run, id: number, target: DeckLabel): Promise<Commit> {
  const stacks = await run.stacks();
  for (const card of stacks.flatMap((s) => s.cards)) {
    if (card.labels.some((l) => l.id === id)) await run.call(() => run.api.assignLabel(run.ref(card), target.id));
  }
  await run.call(() => run.api.deleteLabel(run.boardId, id));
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
    await run.call(() => run.api.deleteLabel(run.boardId, id));
  } catch (err) {
    // Deleted in the cloud too: done.
    if (!missing(err) || (await run.board()).labels.some((l) => l.id === id)) throw err;
  }
  return (s) => withLabel(s, id);
}

// -- the board -----------------------------------------------------------------------------------

/** #47: name and colour three-way; only changed fields are sent. */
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
  const board = await run.call(() => run.api.updateBoard(run.boardId, patch));
  return (s) => withBoard(s, board);
}

/** #47: cards the cloud added since (not in `cards`) ask first; a board gone already is done. */
async function removeBoard(run: Run, op: Op<'archiveBoard' | 'deleteBoard'>): Promise<Commit> {
  const archive = op.kind === 'archiveBoard';
  const done: Commit = (s) => removeBoardState(s, archive);
  const listed = (await run.call(() => run.api.listBoards())).find((b) => b.id === run.boardId);
  if (!listed && archive) return done; // archived or deleted in the cloud
  if (listed && op.cards && !op.force) {
    const known = new Set(op.cards.map(run.ctx.resolveId));
    const added = (await run.stacks()).flatMap((s) => s.cards).filter((c) => !known.has(c.id));
    if (added.length) {
      throw new OpConflict({
        kind: 'containerDeleteChanged', object: { type: 'board', id: listed.id, title: listed.title, where: 'Boards' },
        options: DELETE_CHANGED(archive ? 'Archive' : 'Delete', 'Board'),
        detail: { affected: added.map((c) => c.title), keys: added.map((c) => String(c.id)) },
      });
    }
  }
  try {
    if (archive) await run.call(() => run.api.updateBoard(run.boardId, { archived: true }));
    else await run.call(() => run.api.deleteBoard(run.boardId));
  } catch (err) {
    if (!missing(err) || listed) throw err;
  }
  return done;
}

/** Created by the board-list owner; a create sent before adopts a new board with its title and colour. */
async function createBoard(run: Run, op: Op<'createBoard'>): Promise<Commit> {
  const { ctx } = run;
  if (op.sent) {
    const known = new Set(op.sent.known);
    const boards = await run.call(() => run.api.listBoards());
    const found = boards.find((b) => !known.has(b.id) && !ctx.taken?.(b.id) && b.title === op.title && sameColor(b.color, op.color));
    if (found) {
      ctx.created?.(op.tempId, found.id);
      return (s) => s;
    }
  }
  const board = await run.call(() => run.api.createBoard({ title: op.title, color: op.color }));
  ctx.created?.(op.tempId, board.id);
  return (s) => s;
}

// -- comments (D4 moves them onto the merge) -----------------------------------------------------

type CommentOp = Op<'addComment' | 'editComment' | 'deleteComment'>;

async function comment(api: DeckApi, op: CommentOp, ctx: ExecContext): Promise<Commit> {
  const ref = cardRef(ctx, op.cardId);
  const call = <T>(request: () => Promise<T>) => runInSession(api.session, request);
  switch (op.kind) {
    case 'addComment': await postComment(api, ref, op.message); break;
    case 'editComment': await call(() => api.updateComment(ref, op.commentId, op.message)); break;
    case 'deleteComment': await call(() => api.deleteComment(ref, op.commentId)); break;
  }
  // A failed readback must never invite a duplicate POST.
  try {
    const fresh = await call(() => api.getCard(ref));
    return (state) => placeCard(state, fresh);
  } catch {
    ctx.refreshLater?.();
    return (state) => state;
  }
}

// The baseline excludes older identical posts, including ones in the same second.
async function postComment(api: DeckApi, ref: CardRef, message: string) {
  const comments = await runInSession(api.session, () => api.listComments(ref));
  const before = new Set(comments.map(c => c.id));
  try {
    await runInSession(api.session, () => api.createComment(ref, message));
  } catch (error) {
    const category = errorCategory(error);
    if (category === 'auth') throw error;
    const warning = `This comment may already be posted. ${errorText(error)}`;
    if (category === 'offline') {
      // Only verification can resume after an ambiguous POST. Even an empty
      // read can race a late commit, so it cannot rule out a duplicate.
      const after = await runInSession(api.session, () => api.listComments(ref)).catch(() => []);
      if (after.some(c => c.isOwn === true && c.message === message && !before.has(c.id))) {
        throw new Error(`${warning} A matching comment appeared.`);
      }
    }
    throw new Error(warning);
  }
}

