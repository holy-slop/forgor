import {
  childrenOf,
  compareSiblings,
  indexChildren,
  effectiveParent,
  moveWithinParent,
  reparent,
} from './tree';
import type { DropMode, FlattenOptions, Task, TaskMap, VisibleRow } from './types';

/**
 * Pre-order walk of the visible tree. Builds a parent -> children index once (O(n log n)).
 * Cycles are rooted by effectiveParent.
 */
export function flattenVisible(tasks: TaskMap, options: FlattenOptions, compare = compareSiblings): VisibleRow[] {
  const { collapsed, showCompleted, keepVisible } = options;
  const kids = indexChildren(tasks, compare);
  const isVisible = (t: Task) => showCompleted || !t.completed || (keepVisible?.has(t.uid) ?? false);

  const rows: VisibleRow[] = [];
  const pending: { task: Task; depth: number }[] = [];
  const pushChildren = (parent: string | undefined, depth: number) => {
    const children = kids.get(parent) ?? [];
    for (let i = children.length - 1; i >= 0; i--) pending.push({ task: children[i], depth });
  };
  pushChildren(undefined, 0);
  while (pending.length) {
    const { task, depth } = pending.pop()!;
    if (!isVisible(task)) continue;
    const hasChildren = (kids.get(task.uid) ?? []).some(isVisible);
    const isCollapsed = collapsed.has(task.uid);
    rows.push({ uid: task.uid, depth, hasChildren, isCollapsed, task });
    if (!isCollapsed) pushChildren(task.uid, depth + 1);
  }
  return rows;
}

/** Index in `siblings` (with `uid` removed) right after `afterUid`, or 0 when absent. */
function indexAfter(siblings: Task[], uid: string, afterUid: string | undefined): number {
  const others = siblings.filter((s) => s.uid !== uid);
  if (afterUid === undefined) return 0;
  return others.findIndex((s) => s.uid === afterUid) + 1;
}

/**
 * Maps SwiftUI `List.onMove(sourceIndices, destination)` over flattened rows to a tree move.
 * See CONTRACT.md for the exact rules. `destination` counts positions before removal.
 */
export function applyFlatMove(
  tasks: TaskMap,
  rows: readonly VisibleRow[],
  sourceIndex: number,
  destination: number,
  mode: DropMode
): TaskMap {
  const src = rows[sourceIndex];
  if (!src || !tasks[src.uid]) return tasks;

  // The moved block = the source row plus its visible descendants.
  let blockEnd = sourceIndex + 1;
  while (blockEnd < rows.length && rows[blockEnd].depth > src.depth) blockEnd++;
  if (destination >= sourceIndex && destination <= blockEnd) return tasks;

  const inBlock = (i: number) => i >= sourceIndex && i < blockEnd;
  let above: VisibleRow | undefined;
  for (let i = Math.min(destination, rows.length) - 1; i >= 0; i--) {
    if (!inBlock(i)) {
      above = rows[i];
      break;
    }
  }
  let below: VisibleRow | undefined;
  for (let i = destination; i < rows.length; i++) {
    if (!inBlock(i)) {
      below = rows[i];
      break;
    }
  }

  const srcTask = tasks[src.uid];

  if (mode === 'sameParent') {
    const parent = effectiveParent(tasks, srcTask);
    const siblings = childrenOf(tasks, parent);
    const visibleSiblingRows = rows
      .map((r, i) => ({ r, i }))
      .filter(({ r, i }) => !inBlock(i) && effectiveParent(tasks, r.task) === parent);
    // Last visible sibling that ends up above the drop point; none -> before the first visible one.
    const prev = [...visibleSiblingRows].reverse().find(({ i }) => i < destination);
    let toIndex: number;
    if (prev) {
      toIndex = indexAfter(siblings, src.uid, prev.r.uid);
    } else {
      const first = visibleSiblingRows[0];
      const others = siblings.filter((s) => s.uid !== src.uid);
      toIndex = first ? Math.max(0, others.findIndex((s) => s.uid === first.r.uid)) : 0;
    }
    return moveWithinParent(tasks, src.uid, toIndex);
  }

  // mode === 'reparent'
  // A cycle root's effective parent may differ from its raw RELATED-TO.
  const drop = (parent: string | undefined, index: number) =>
    parent === effectiveParent(tasks, srcTask)
      ? moveWithinParent(tasks, src.uid, index)
      : reparent(tasks, src.uid, parent, index);
  if (!above) return drop(undefined, 0);
  if (below && below.depth > above.depth) return drop(above.uid, 0);
  const newParent = effectiveParent(tasks, above.task);
  const siblings = childrenOf(tasks, newParent);
  return drop(newParent, indexAfter(siblings, src.uid, above.uid));
}

/**
 * For every visible row that can be indented, the uid of the row it would go under: its
 * nearest visible sibling above it (Reminders' swipe "Indent"). A first child has none.
 * Hidden tasks (completed ones while Show Completed is off) are never targets, so an indented
 * row stays in view.
 */
export function indentTargets(rows: readonly VisibleRow[]): Map<string, string> {
  const targets = new Map<string, string>();
  const lastAtDepth: string[] = [];
  for (const row of rows) {
    lastAtDepth.length = Math.min(lastAtDepth.length, row.depth + 1); // leave deeper subtrees
    const previousSibling = lastAtDepth[row.depth];
    if (previousSibling) targets.set(row.uid, previousSibling);
    lastAtDepth[row.depth] = row.uid;
  }
  return targets;
}
