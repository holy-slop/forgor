import { flattenVisible, type ListTask, type TaskMap } from '../model';
import type { TaskListInfo } from './caldav';
import { OFFLINE_TEXT } from './errorText';
import { arriving, NO_LOCKS, withoutMoving, type MovingLocks } from './movingLocks';
import type { TaskListController } from './taskListController';
import type { TransferList } from './transfers';

/** One list of the account store: its controller and what the store tracks about it. */
export interface ListEntry extends TransferList {
  controller: TaskListController;
  unsubscribe: () => void;
  /** The controller's hydration (resolved at once without `records`). */
  hydrated: Promise<void>;
  /** Writes restored by hydration are resumed after the first successful refresh. */
  resume: boolean;
  /** The list existed and was shown when last checked: a change of either resumes its writes. */
  live: boolean;
  /** What the list-level conflicts depend on, when last reviewed. */
  reviewed?: string;
  /**
   * Cached pre-order of the controller's tasks (by identity of its task map and locks), without the
   * subtrees queued moves take away, and those subtrees per list they move to.
   */
  order?: { tasks: TaskMap; locks: MovingLocks; items: ListTask[]; leaving: Map<string, ListTask[]> };
}

/** Every task of a list in tree pre-order (completed included). */
function preorder(listUrl: string, tasks: TaskMap, moving = false): ListTask[] {
  const rows = flattenVisible(tasks, { collapsed: new Set(), showCompleted: true });
  return rows.map((r) => (moving ? { listUrl, task: r.task, moving } : { listUrl, task: r.task }));
}

/** A list's rows without the subtrees queued moves take away, and those subtrees per list they move to. */
function listView(url: string, tasks: TaskMap, locks: MovingLocks): NonNullable<ListEntry['order']> {
  if (locks === NO_LOCKS) return { tasks, locks, items: preorder(url, tasks), leaving: new Map() };
  const leaving = new Map([...arriving(tasks, locks)].map(([to, moving]) => [to, preorder(to, moving, true)]));
  return { tasks, locks, items: preorder(url, withoutMoving(tasks, locks)), leaving };
}

export interface ListsViewInput {
  /** The lists in display order (`entry` has each). */
  urls: readonly string[];
  entry(url: string): ListEntry;
  /** The list as listed; undefined: retained for its conflict only. */
  info(url: string): TaskListInfo | undefined;
  /** The list's last known name (for a list retained for its kept titles). */
  name(url: string): string | undefined;
  offline: boolean;
  /** The last view: unchanged parts keep their identity. */
  previous: { tasks?: readonly ListTask[]; listErrors?: Readonly<Record<string, string>> } | undefined;
}

export interface ListsView {
  /** See `AccountSnapshot.tasks`. */
  tasks: readonly ListTask[];
  /** See `AccountSnapshot.listErrors`. */
  listErrors: Readonly<Record<string, string>>;
  /** The lists' unsent work (kept titles included). */
  pending: number;
  /** The lists' kept titles. */
  kept: number;
  /** See `AccountSnapshot.keptLists`. */
  keptLists: { url: string; name: string; count: number }[];
}

/**
 * The account's lists merged for the account snapshot: every browseable list's tasks in display
 * order (a subtree a queued move takes away is listed at the end of its target, marked `moving`),
 * their error texts, and their counts. Caches each list's pre-order on its entry (`order`). Keeps
 * `tasks` and `listErrors` identical to `previous` while nothing in them changed.
 */
export function listsView({ urls, entry, info, name, offline, previous }: ListsViewInput): ListsView {
  const keptLists: { url: string; name: string; count: number }[] = [];
  const chunks = new Map<string, ListTask[]>();
  const arrivals = new Map<string, ListTask[]>();
  const listErrors: Record<string, string> = {};
  let pending = 0;
  let kept = 0;
  for (const url of urls) {
    const e = entry(url);
    const snap = e.controller.getSnapshot();
    if (e.order?.tasks !== snap.ui.tasks || e.order.locks !== snap.movingTo) e.order = listView(url, snap.ui.tasks, snap.movingTo);
    pending += snap.pending;
    kept += snap.kept.length;
    // Also from a list that is not shown (e.g. waiting to be deleted): its moves still arrive.
    for (const [to, rows] of e.order.leaving) arrivals.set(to, [...(arrivals.get(to) ?? []), ...rows]);
    if (!info(url)) {
      // Retained for its conflict only; its kept titles stay reachable.
      if (snap.kept.length) keptLists.push({ url, name: name(url) ?? 'List', count: snap.kept.length });
      continue;
    }
    chunks.set(url, e.order.items);
    // Display text (the controller never keeps raw messages). Offline, it is the status line's.
    if (snap.error && !(offline && snap.error === OFFLINE_TEXT)) listErrors[url] = snap.error;
  }
  const prev = previous?.tasks;
  const flat = [...chunks].flatMap(([url, items]) => [...items, ...(arrivals.get(url) ?? [])]);
  const same = prev && prev.length === flat.length && flat.every((t, i) => t === prev[i]);
  const prevErrors = previous?.listErrors;
  const errorsSame =
    prevErrors &&
    Object.keys(prevErrors).length === Object.keys(listErrors).length &&
    Object.entries(listErrors).every(([k, v]) => prevErrors[k] === v);
  return {
    tasks: same ? prev : flat,
    listErrors: errorsSame ? prevErrors : listErrors,
    pending,
    kept,
    keptLists,
  };
}
