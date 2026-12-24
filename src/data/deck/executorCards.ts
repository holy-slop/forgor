import { AuthError, HttpError } from '../errors';
import {
  CARD_ARCHIVED, CARD_EDITED, CARD_GONE, LABEL_GONE, MOVE_CLASH, OpConflict, wantedCard, type ConflictDraft, type OpProgress,
} from './conflicts';
import { missing, realId, sinceStamp, type ExecContext, type Op, type Run } from './executorRun';
import { cardFields, mergeCard, type CardFields } from './merge';
import { nextOrder } from './order';
import { resolveOp } from './ops';
import { moveIndex, placeCard, sortStacks, withCard, type Commit } from './transforms';
import type { CardRead, CardWriteFields, DeckCard, DeckLabel, DeckStack } from './types';

/** The card ops (executor.ts): create, edit, move, archive and delete. */

export async function createCard(run: Run, op: Op<'createCard'>): Promise<Commit> {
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
export async function editCard(run: Run, raw: Op<'editCard'>): Promise<Commit> {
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
export async function moveCard(run: Run, raw: Op<'moveCard'>): Promise<Commit> {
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

export async function removeCard(run: Run, op: Op<'archiveCard' | 'deleteCard'>): Promise<Commit> {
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
