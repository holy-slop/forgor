/**
 * Deck ordering, shared by the memory server (to behave like the server), the local store's board
 * edits and the sync engine (to number cards and columns as the server would). Order values in real boards have gaps, ties
 * and negative numbers, so lists are always sorted by `order`, then `id`.
 */

import { compareById } from '../../model/entities';

interface Ordered<I extends string | number = string | number> {
  id: I;
  order: number;
}

export function byOrder(a: Ordered, b: Ordered): number {
  return a.order - b.order || compareById(a, b);
}

/**
 * New order values after moving `movedId` to index `order` of a stack, as Deck's
 * `CardService::reorder` computes them: the moved card gets exactly `order`; the stack's other
 * cards (in their current sort order) get 0, 1, 2, ... with the value `order` skipped. `items` is
 * the target stack; it may or may not contain the moved card (a card from another stack).
 * The source stack of a cross-stack move keeps its values (and its gap).
 */
export function reorderValues<I extends string | number>(
  items: readonly Ordered<I>[],
  movedId: I,
  order: number,
): Map<I, number> {
  const values = new Map<I, number>([[movedId, order]]);
  let i = 0;
  for (const item of [...items].filter((it) => it.id !== movedId).sort(byOrder)) {
    if (i === order) i++;
    values.set(item.id, i++);
  }
  return values;
}

/** The order for a new card at the bottom: one past the largest value (0 when empty). */
export function nextOrder(items: readonly Ordered[]): number {
  return items.length === 0 ? 0 : Math.max(...items.map((it) => it.order)) + 1;
}
