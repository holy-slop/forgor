import { Task, TaskMap, PRIORITY_HIGH, PRIORITY_NONE, SORT_ORDER_STEP } from './types';

// ---------------------------------------------------------------------------
// uid generation
// ---------------------------------------------------------------------------

let _counter = 0;

/**
 * Default uid generator: timestamp + counter + random, base36.
 * No crypto needed (Hermes has no crypto.randomUUID by default).
 * Tests can inject their own deterministic generator.
 */
export function defaultNewUid(): string {
  const t = Date.now().toString(36);
  const c = (_counter++).toString(36);
  const r = Math.random().toString(36).slice(2, 8);
  return `${t}-${c}-${r}`;
}

export type NewUid = () => string;

// ---------------------------------------------------------------------------
// internal helpers
// ---------------------------------------------------------------------------

/** True when a task behaves as top level (no parent, or parent missing). */
function isTopLevel(tasks: TaskMap, t: Task): boolean {
  return !t.parentUid || !tasks[t.parentUid];
}

/** The effective parent key of a task (undefined for top level). */
export function effectiveParent(tasks: TaskMap, t: Task): string | undefined {
  return isTopLevel(tasks, t) ? undefined : t.parentUid;
}

/** Stable sibling comparison: ascending sortOrder, ties broken by uid. */
export function compareSiblings(a: Task, b: Task): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  return a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0;
}

/** Direct children of parentUid (undefined = top level), in sibling order. */
export function childrenOf(tasks: TaskMap, parentUid?: string): Task[] {
  const out: Task[] = [];
  for (const uid in tasks) {
    const t = tasks[uid];
    if (effectiveParent(tasks, t) === parentUid) out.push(t);
  }
  out.sort(compareSiblings);
  return out;
}

/** All descendant uids of uid (depth-first, sibling order), excluding uid. */
export function descendantsOf(tasks: TaskMap, uid: string): string[] {
  const out: string[] = [];
  const walk = (parent: string) => {
    for (const child of childrenOf(tasks, parent)) {
      out.push(child.uid);
      walk(child.uid);
    }
  };
  walk(uid);
  return out;
}

/**
 * Given the final ordered sibling list with the target item already at `pos`,
 * return the sortOrder updates needed. Prefers a single midpoint write; falls
 * back to renumbering the whole sibling list only when there is no integer gap.
 */
function positionOrders(ordered: Task[], pos: number): Record<string, number> {
  const left = pos > 0 ? ordered[pos - 1].sortOrder : undefined;
  const right = pos < ordered.length - 1 ? ordered[pos + 1].sortOrder : undefined;
  const target = ordered[pos];

  let candidate: number | undefined;
  if (left === undefined && right === undefined) {
    candidate = SORT_ORDER_STEP;
  } else if (left === undefined) {
    candidate = (right as number) - SORT_ORDER_STEP;
  } else if (right === undefined) {
    candidate = left + SORT_ORDER_STEP;
  } else if (right - left >= 2) {
    candidate = Math.floor((left + right) / 2);
  }

  if (candidate !== undefined && candidate !== target.sortOrder) {
    return { [target.uid]: candidate };
  }
  if (candidate !== undefined && candidate === target.sortOrder) {
    return {};
  }

  // No integer gap: renumber the whole sibling list.
  const orders: Record<string, number> = {};
  ordered.forEach((t, i) => {
    const v = (i + 1) * SORT_ORDER_STEP;
    if (t.sortOrder !== v) orders[t.uid] = v;
  });
  return orders;
}

/** Apply sortOrder updates, creating new Task objects only for changed uids. */
function applyOrders(tasks: TaskMap, orders: Record<string, number>): TaskMap {
  const keys = Object.keys(orders);
  if (keys.length === 0) return tasks;
  const next: Record<string, Task> = { ...tasks };
  for (const uid of keys) {
    next[uid] = { ...next[uid], sortOrder: orders[uid] };
  }
  return next;
}

// ---------------------------------------------------------------------------
// creation
// ---------------------------------------------------------------------------

function makeTask(uid: string, parentUid: string | undefined, init: Partial<Task>): Task {
  return {
    title: '',
    completed: false,
    priority: PRIORITY_NONE,
    sortOrder: 0,
    ...init,
    uid,
    parentUid,
  };
}

/**
 * Create a new task as a sibling of afterUid, placed immediately after it.
 * Unknown afterUid is a no-op (returns the same map and a generated uid).
 */
export function insertAfter(
  tasks: TaskMap,
  afterUid: string,
  init: Partial<Task> = {},
  newUid: NewUid = defaultNewUid,
): { tasks: TaskMap; uid: string } {
  const uid = init.uid ?? newUid();
  const after = tasks[afterUid];
  if (!after) return { tasks, uid };

  const parentUid = effectiveParent(tasks, after);
  const siblings = childrenOf(tasks, parentUid);
  const afterIndex = siblings.findIndex((t) => t.uid === afterUid);

  const created = makeTask(uid, parentUid, init);
  const ordered = [...siblings];
  ordered.splice(afterIndex + 1, 0, created);

  const withTask: Record<string, Task> = { ...tasks, [uid]: created };
  const orders = positionOrders(ordered, afterIndex + 1);
  return { tasks: applyOrders(withTask, orders), uid };
}

/** Create a new task as the last child of parentUid (or last top-level task). */
export function appendChild(
  tasks: TaskMap,
  parentUid: string | undefined,
  init: Partial<Task> = {},
  newUid: NewUid = defaultNewUid,
): { tasks: TaskMap; uid: string } {
  const uid = init.uid ?? newUid();
  const siblings = childrenOf(tasks, parentUid);
  const last = siblings[siblings.length - 1];
  const sortOrder = last ? last.sortOrder + SORT_ORDER_STEP : SORT_ORDER_STEP;
  const created = makeTask(uid, parentUid, { ...init, sortOrder });
  return { tasks: { ...tasks, [uid]: created }, uid };
}

// ---------------------------------------------------------------------------
// mutation
// ---------------------------------------------------------------------------

/** Remove uid and all of its descendants. Unknown uid is a no-op. */
export function deleteTask(tasks: TaskMap, uid: string): TaskMap {
  if (!tasks[uid]) return tasks;
  const remove = new Set<string>([uid, ...descendantsOf(tasks, uid)]);
  const next: Record<string, Task> = {};
  for (const key in tasks) {
    if (!remove.has(key)) next[key] = tasks[key];
  }
  return next;
}

const PROTECTED_KEYS = new Set(['uid', 'parentUid', 'sortOrder']);

/** Shallow patch; uid/parentUid/sortOrder are never changed through here. */
export function updateTask(tasks: TaskMap, uid: string, patch: Partial<Task>): TaskMap {
  const t = tasks[uid];
  if (!t) return tasks;
  const clean: Partial<Task> = {};
  for (const key in patch) {
    if (!PROTECTED_KEYS.has(key)) {
      (clean as Record<string, unknown>)[key] = (patch as Record<string, unknown>)[key];
    }
  }
  return { ...tasks, [uid]: { ...t, ...clean } };
}

/**
 * Completion with the Reminders cascade rules.
 * true: mark uid + all not-yet-completed descendants done at nowIso.
 * false: clear uid + all of its completed ancestors.
 */
export function setCompleted(
  tasks: TaskMap,
  uid: string,
  completed: boolean,
  nowIso: string,
): TaskMap {
  if (!tasks[uid]) return tasks;
  const next: Record<string, Task> = { ...tasks };
  let changed = false;

  if (completed) {
    const targets = [uid, ...descendantsOf(tasks, uid)];
    for (const id of targets) {
      const t = next[id];
      if (!t.completed) {
        next[id] = { ...t, completed: true, completedAt: nowIso };
        changed = true;
      }
    }
  } else {
    // uid itself, then walk up clearing every completed ancestor.
    let cursor: string | undefined = uid;
    let first = true;
    while (cursor) {
      const t: Task | undefined = next[cursor];
      if (!t) break;
      if (first || t.completed) {
        if (t.completed || t.completedAt !== undefined) {
          const { completedAt: _drop, ...rest } = t;
          next[cursor] = { ...rest, completed: false };
          changed = true;
        }
      }
      first = false;
      cursor = t.parentUid && next[t.parentUid] ? t.parentUid : undefined;
    }
  }

  return changed ? next : tasks;
}

/** Toggle the "flag" (priority): any non-zero -> 0, zero -> PRIORITY_HIGH. */
export function toggleFlag(tasks: TaskMap, uid: string): TaskMap {
  const t = tasks[uid];
  if (!t) return tasks;
  const priority = t.priority !== PRIORITY_NONE ? PRIORITY_NONE : PRIORITY_HIGH;
  return { ...tasks, [uid]: { ...t, priority } };
}

// ---------------------------------------------------------------------------
// structural moves
// ---------------------------------------------------------------------------

/** Make uid the last child of its previous sibling. No-op without one. */
export function indent(tasks: TaskMap, uid: string): TaskMap {
  const t = tasks[uid];
  if (!t) return tasks;
  const parentUid = effectiveParent(tasks, t);
  const siblings = childrenOf(tasks, parentUid);
  const index = siblings.findIndex((s) => s.uid === uid);
  if (index <= 0) return tasks;

  const newParent = siblings[index - 1].uid;
  const newSiblings = childrenOf(tasks, newParent);
  const last = newSiblings[newSiblings.length - 1];
  const sortOrder = last ? last.sortOrder + SORT_ORDER_STEP : SORT_ORDER_STEP;
  return { ...tasks, [uid]: { ...t, parentUid: newParent, sortOrder } };
}

/** Make uid a sibling of its parent, placed immediately after the parent. */
export function outdent(tasks: TaskMap, uid: string): TaskMap {
  const t = tasks[uid];
  if (!t) return tasks;
  const parent = t.parentUid ? tasks[t.parentUid] : undefined;
  if (!parent) return tasks; // already top level

  const grandParent = effectiveParent(tasks, parent);
  const moved: Task = { ...t, parentUid: grandParent };

  const gpChildren = childrenOf(tasks, grandParent).filter((s) => s.uid !== uid);
  const parentIndex = gpChildren.findIndex((s) => s.uid === parent.uid);
  const ordered = [...gpChildren];
  ordered.splice(parentIndex + 1, 0, moved);

  const withMoved: Record<string, Task> = { ...tasks, [uid]: moved };
  const orders = positionOrders(ordered, parentIndex + 1);
  return applyOrders(withMoved, orders);
}

/** Reorder uid among its siblings to final index toIndex (clamped). */
export function moveWithinParent(tasks: TaskMap, uid: string, toIndex: number): TaskMap {
  const t = tasks[uid];
  if (!t) return tasks;
  const parentUid = effectiveParent(tasks, t);
  const siblings = childrenOf(tasks, parentUid);
  const from = siblings.findIndex((s) => s.uid === uid);
  if (from < 0) return tasks;

  const clamped = Math.max(0, Math.min(toIndex, siblings.length - 1));
  if (clamped === from) return tasks;

  const others = siblings.filter((s) => s.uid !== uid);
  others.splice(clamped, 0, t);
  const orders = positionOrders(others, clamped);
  return applyOrders(tasks, orders);
}

/** Move uid (with subtree) to child `index` of newParentUid. Cycle-safe. */
export function reparent(
  tasks: TaskMap,
  uid: string,
  newParentUid: string | undefined,
  index: number,
): TaskMap {
  const t = tasks[uid];
  if (!t) return tasks;
  if (newParentUid === uid) return tasks;
  if (newParentUid !== undefined) {
    if (!tasks[newParentUid]) return tasks;
    if (descendantsOf(tasks, uid).includes(newParentUid)) return tasks;
  }

  const moved: Task = { ...t, parentUid: newParentUid };
  const siblings = childrenOf(tasks, newParentUid).filter((s) => s.uid !== uid);
  const clamped = Math.max(0, Math.min(index, siblings.length));
  const ordered = [...siblings];
  ordered.splice(clamped, 0, moved);

  const withMoved: Record<string, Task> = { ...tasks, [uid]: moved };
  const orders = positionOrders(ordered, clamped);
  return applyOrders(withMoved, orders);
}
