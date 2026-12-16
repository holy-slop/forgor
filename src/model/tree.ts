import { advance, normalizeDates } from './recurrence';
import { Task, TaskMap, SORT_ORDER_STEP } from './types';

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

// Task maps are immutable snapshots. Ignore one edge per cycle in the
// tree view only, preserving the original RELATED-TO for the codec.
const rootsByMap = new WeakMap<TaskMap, Set<string>>();

function cycleRoots(tasks: TaskMap): Set<string> {
  const cached = rootsByMap.get(tasks);
  if (cached) return cached;
  const roots = new Set<string>();
  const visited = new Set<string>();
  for (const uid in tasks) {
    if (visited.has(uid)) continue;
    const path = new Set<string>();
    let cursor: string | undefined = uid;
    while (cursor && tasks[cursor] && !visited.has(cursor)) {
      visited.add(cursor);
      path.add(cursor);
      cursor = tasks[cursor].parentUid;
    }
    if (!cursor || !path.has(cursor)) continue;
    let root = cursor;
    for (let p = tasks[cursor].parentUid; p && p !== cursor; p = tasks[p].parentUid) {
      if (p < root) root = p;
    }
    roots.add(root);
  }
  rootsByMap.set(tasks, roots);
  return roots;
}

export function effectiveParent(tasks: TaskMap, t: Task): string | undefined {
  return t.parentUid && tasks[t.parentUid] && !cycleRoots(tasks).has(t.uid) ? t.parentUid : undefined;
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
  const kids = indexChildren(tasks);
  const out: string[] = [];
  const pending = [uid];
  const seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (id !== uid) out.push(id);
    const children = kids.get(id) ?? [];
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i].uid);
  }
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
    sortOrder: 0,
    ...init,
    tags: init.tags ?? [],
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
export function updateTask(tasks: TaskMap, uid: string, patch: Partial<Task>, nowIso = new Date().toISOString()): TaskMap {
  const t = tasks[uid];
  if (!t) return tasks;
  const clean: Partial<Task> = {};
  for (const key in patch) {
    if (!PROTECTED_KEYS.has(key)) {
      (clean as Record<string, unknown>)[key] = (patch as Record<string, unknown>)[key];
    }
  }
  return { ...tasks, [uid]: normalizeDates(t, { ...t, ...clean }, nowIso, true) };
}

/**
 * Completion with the Reminders cascade rules.
 * true: advance or complete uid and each open descendant.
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
    const targets = [...descendantsOf(tasks, uid), uid];
    for (const id of targets) {
      const t = next[id];
      if (!t.completed) {
        next[id] = advance(t) ?? { ...t, completed: true, completedAt: nowIso };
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
      cursor = effectiveParent(tasks, t);
    }
  }

  return changed ? next : tasks;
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
  const parentUid = effectiveParent(tasks, t);
  const parent = parentUid ? tasks[parentUid] : undefined;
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

export function indexChildren(tasks: TaskMap, compare = compareSiblings) {
  const kids = new Map<string | undefined, Task[]>();
  for (const uid in tasks) {
    const t = tasks[uid];
    const parent = effectiveParent(tasks, t);
    const list = kids.get(parent);
    if (list) list.push(t);
    else kids.set(parent, [t]);
  }
  for (const list of kids.values()) list.sort(compare);

  return kids;
}
