import { sameColor, tagKey } from '../../model';
import { DELETE_CHANGED, OpConflict, RENAMED_GONE, type ConflictDraft } from './conflicts';
import { missing, realId, sinceStamp, type Op, type Run } from './executorRun';
import { mergeNamed } from './merge';
import { nextOrder } from './order';
import { removeStackState, renameStackState, reorderStacks, sortStacks, withLabel, type Commit } from './transforms';
import type { DeckLabel, DeckStack } from './types';

/** The column and tag ops (executor.ts). */

// -- columns -------------------------------------------------------------------------------------

export async function createStack(run: Run, op: Op<'createStack'>): Promise<Commit> {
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
export async function renameStack(run: Run, op: Op<'renameStack'>): Promise<Commit> {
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
export async function moveStack(run: Run, op: Op<'moveStack'>): Promise<Commit> {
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
export async function deleteStack(run: Run, op: Op<'deleteStack'>): Promise<Commit> {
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
export async function createLabel(run: Run, op: Op<'createLabel'>): Promise<Commit> {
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
export async function updateLabel(run: Run, op: Op<'updateLabel'>): Promise<Commit> {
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

export async function deleteLabel(run: Run, op: Op<'deleteLabel'>): Promise<Commit> {
  const id = realId(run.ctx, op.labelId);
  try {
    await run.api.deleteLabel(run.boardId, id);
  } catch (err) {
    // Deleted in the cloud too: done.
    if (!missing(err) || (await run.board()).labels.some((l) => l.id === id)) throw err;
  }
  return (s) => withLabel(s, id);
}
