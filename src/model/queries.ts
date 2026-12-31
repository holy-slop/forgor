import { flattenVisible } from './flatten';
import {
  deckDueInfo,
  deviceTimeZone,
  localDayOf,
  shiftDay,
  taskDueInfo,
  type DueInfo,
  type QueryContext,
} from './queryDates';
import { taskItem, type ListTask, type TaskItem } from './queryItems';
import { tagKey } from './tags';
import type { Task, TaskMap } from './types';

/**
 * Smart lists, search and tags over the tasks of many lists. Pure: no I/O, no clock and no
 * implicit time zone. `now` and the time zone come in through `QueryContext`, so the same
 * functions run in the app (device zone) and in tests (fixed or IANA zones).
 *
 * Input order matters: lists appear in the order of their first task, and ties keep input order.
 * Not in Today and Scheduled: see `datedItems`.
 * The app passes the store's tasks as `selectListTasks` gives them.
 * Home tile counts are the `count` of the same results (`homeCounts`).
 */

/**
 * What the smart lists need from a Deck card with a due date. `DueCard` (src/data/store/selectors.ts)
 * satisfies it; results hand the caller's object back unchanged as `card`.
 */
export interface DeckDue {
  cardId: string;
  title: string;
  /** ISO instant, or YYYY-MM-DD for a date without a time. */
  due: string;
  /** Completion instant; null while open. */
  done: string | null;
}

export interface DeckItem<D extends DeckDue = DeckDue> {
  kind: 'deck';
  key: string;
  card: D;
  due: DueInfo;
}

export type SmartItem<D extends DeckDue = DeckDue> = TaskItem | DeckItem<D>;

export interface SmartListResult<G> {
  groups: G[];
  /** Number of items over all groups (the home tile count). */
  count: number;
}

export type TodayGroupId = 'overdue' | 'allDay' | 'morning' | 'afternoon' | 'tonight';

export interface TodayGroup<D extends DeckDue = DeckDue> {
  id: TodayGroupId;
  items: SmartItem<D>[];
}

export interface ScheduledGroup<D extends DeckDue = DeckDue> {
  /** 'overdue' or the local day. */
  id: string;
  kind: 'overdue' | 'today' | 'tomorrow' | 'day';
  /** Undefined for the overdue group. */
  day?: string;
  items: SmartItem<D>[];
}

export interface ByListGroup {
  id: string;
  listId: string;
  items: TaskItem[];
}

export interface CompletedDayGroup {
  /** The local completion day, or 'undated' when the task has no completion time. */
  id: string;
  day?: string;
  items: TaskItem[];
}

/**
 * The criteria of a custom smart list. Same shape as `SmartListDefinition['filter']` in
 * src/data/local (declared here so the model does not depend on the data layer).
 * Missing criteria, and empty tag or list selections, impose no restriction.
 */
export interface SmartListFilter {
  tags?: { mode: 'any' | 'all'; values: string[] };
  date?: { kind: 'today' | 'overdue' | 'scheduled' | 'hasTime' | 'noDate' }
    | { kind: 'next'; days: number } | { kind: 'range'; start: string; end: string };
  time?: 'hasTime' | 'noTime';
  listIds?: string[];
  includeCompleted: boolean;
}

export interface HomeCounts {
  today: number;
  scheduled: number;
  all: number;
  completed: number;
}

/** Earlier day first; on the same day all-day first, then by time. Stable otherwise. */
function compareDue(a: DueInfo, b: DueInfo): number {
  if (a.day !== b.day) return a.day < b.day ? -1 : 1;
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  return (a.instant ?? 0) - (b.instant ?? 0);
}

/**
 * The order of tasks that are due at the same time: by list (as `lists` names them, the others after in
 * the order they come), and in a list by its manual order, subtasks under their parents. An edit of
 * anything else never moves one. Worked out only for the lists that have such tasks.
 */
function placeOrder(tasks: readonly ListTask[], lists: readonly string[]) {
  let maps: Map<string, ListTask[]> | undefined;
  let ranks: Map<string, number>;
  const places = new Map<string, Map<string, number>>();
  const load = () => {
    maps = byList(tasks);
    ranks = new Map([...new Set([...lists, ...maps.keys()])].map((id, i) => [id, i]));
    return maps;
  };
  const placesIn = (listId: string) => {
    let found = places.get(listId);
    if (!found) {
      const map = Object.fromEntries((maps ?? load()).get(listId)!.map(({ task }) => [task.uid, task]));
      const rows = flattenVisible(map, { collapsed: new Set(), showCompleted: true });
      places.set(listId, (found = new Map(rows.map((row, i) => [row.uid, i]))));
    }
    return found;
  };
  return (a: TaskItem, b: TaskItem): number => {
    if (!maps) load();
    if (a.listId !== b.listId) return ranks.get(a.listId)! - ranks.get(b.listId)!;
    const inList = placesIn(a.listId);
    return inList.get(a.task.uid)! - inList.get(b.task.uid)!;
  };
}

/**
 * Open dated tasks and open Deck cards, sorted by due. Due at the same time: tasks first, by
 * `placeOrder`, then the cards in input order (`selectDueCards`: board, column, place in the column).
 */
function datedItems<D extends DeckDue>(
  tasks: readonly ListTask[],
  cards: readonly D[],
  ctx: QueryContext,
  lists: readonly string[]
): (SmartItem<D> & { due: DueInfo })[] {
  const out: (SmartItem<D> & { due: DueInfo })[] = [];
  for (const t of tasks) {
    if (t.task.completed || !t.task.due) continue;
    const due = taskDueInfo(t.task.due, ctx);
    if (due) out.push({ ...taskItem(t), due });
  }
  for (const card of cards) {
    if (card.done) continue;
    const due = deckDueInfo(card.due, ctx);
    if (due) out.push({ kind: 'deck', key: `deck:${card.cardId}`, card, due });
  }
  const inPlace = placeOrder(tasks, lists);
  return out.sort((a, b) => compareDue(a.due, b.due)
    || (a.kind === 'task' && b.kind === 'task' ? inPlace(a, b) : a.kind === b.kind ? 0 : a.kind === 'task' ? -1 : 1));
}

function groupBy<I, K>(items: readonly I[], keyOf: (item: I) => K): Map<K, I[]> {
  const groups = new Map<K, I[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

const countOf = (groups: readonly { items: readonly unknown[] }[]) =>
  groups.reduce((n, g) => n + g.items.length, 0);

// -- smart lists ---------------------------------------------------------------------------------

const TODAY_ORDER: TodayGroupId[] = ['overdue', 'allDay', 'morning', 'afternoon', 'tonight'];

/**
 * Today: open items due today or earlier. Earlier days form "Overdue"; today's all-day items
 * "All-Day"; timed items fall into Morning (before 12:00), Afternoon (12:00-16:59) and Tonight
 * (from 17:00) by local time, also when their time has passed (`due.overdue` marks those).
 * `lists`: the lists' ids in Home's order, for items due at the same time.
 */
export function todayList<D extends DeckDue = DeckDue>(
  tasks: readonly ListTask[],
  cards: readonly D[],
  ctx: QueryContext,
  lists: readonly string[] = []
): SmartListResult<TodayGroup<D>> {
  const today = localDayOf(ctx.now, ctx.timeZone);
  const items = datedItems(tasks, cards, ctx, lists).filter((i) => i.due.day <= today);
  const byId = groupBy(items, (i): TodayGroupId => {
    if (i.due.day < today) return 'overdue';
    if (i.due.allDay) return 'allDay';
    const minutes = i.due.minutes ?? 0;
    return minutes < 12 * 60 ? 'morning' : minutes < 17 * 60 ? 'afternoon' : 'tonight';
  });
  const groups = TODAY_ORDER.filter((id) => byId.has(id)).map((id) => ({ id, items: byId.get(id)! }));
  return { groups, count: items.length };
}

/** Scheduled: open dated items; one "Overdue" group for past days, then one group per day. `lists` as in `todayList`. */
export function scheduledList<D extends DeckDue = DeckDue>(
  tasks: readonly ListTask[],
  cards: readonly D[],
  ctx: QueryContext,
  lists: readonly string[] = []
): SmartListResult<ScheduledGroup<D>> {
  const today = localDayOf(ctx.now, ctx.timeZone);
  const tomorrow = shiftDay(today, 1);
  const items = datedItems(tasks, cards, ctx, lists);
  const groups: ScheduledGroup<D>[] = [];
  for (const [key, list] of groupBy(items, (i) => (i.due.day < today ? 'overdue' : i.due.day))) {
    if (key === 'overdue') {
      groups.push({ id: 'overdue', kind: 'overdue', items: list });
    } else {
      const kind = key === today ? 'today' : key === tomorrow ? 'tomorrow' : 'day';
      groups.push({ id: key, kind, day: key, items: list });
    }
  }
  return { groups, count: items.length };
}

/** Per-list task maps, in order of first appearance. */
function byList(tasks: readonly ListTask[]): Map<string, ListTask[]> {
  return groupBy(tasks, (t) => t.listId);
}

/** All: open tasks grouped by list, as the list screen shows them (completed subtrees hidden). */
export function allList(tasks: readonly ListTask[], showCompleted = false): SmartListResult<ByListGroup> {
  const groups: ByListGroup[] = [];
  for (const [listId, list] of byList(tasks)) {
    const map: Record<string, Task> = {};
    for (const t of list) map[t.task.uid] = t.task;
    const rows = flattenVisible(map as TaskMap, { collapsed: new Set(), showCompleted });
    if (rows.length === 0) continue;
    groups.push({
      id: listId,
      listId,
      items: rows.map((r) =>
        taskItem({ listId, task: r.task }, { depth: r.depth, hasChildren: r.hasChildren })
      ),
    });
  }
  return { groups, count: countOf(groups) };
}

function completedAtOf(task: Task): number | undefined {
  const t = task.completedAt ? Date.parse(task.completedAt) : NaN;
  return Number.isNaN(t) ? undefined : t;
}

/** Newest completion first; tasks without a completion time last (stable). */
function compareCompletion(a: TaskItem, b: TaskItem): number {
  const ta = completedAtOf(a.task);
  const tb = completedAtOf(b.task);
  if (ta === undefined || tb === undefined) return ta === tb ? 0 : ta === undefined ? 1 : -1;
  return tb - ta;
}

/** Completed: by local completion day (newest first, 'undated' last) or by list. */
export function completedList(
  tasks: readonly ListTask[],
  ctx: QueryContext,
  groupByWhat: 'date'
): SmartListResult<CompletedDayGroup>;
export function completedList(
  tasks: readonly ListTask[],
  ctx: QueryContext,
  groupByWhat: 'list'
): SmartListResult<ByListGroup>;
export function completedList(
  tasks: readonly ListTask[],
  ctx: QueryContext,
  groupByWhat: 'date' | 'list'
): SmartListResult<CompletedDayGroup | ByListGroup> {
  const items = tasks.filter((t) => t.task.completed).map((t) => taskItem(t)).sort(compareCompletion);
  if (groupByWhat === 'list') {
    const groups = [...groupBy(items, (i) => i.listId)].map(([listId, list]) => ({ id: listId, listId, items: list }));
    return { groups, count: items.length };
  }
  const zone = ctx.timeZone ?? deviceTimeZone;
  const groups: CompletedDayGroup[] = [];
  for (const [key, list] of groupBy(items, (i) => {
    const t = completedAtOf(i.task);
    return t === undefined ? 'undated' : localDayOf(new Date(t), zone);
  })) {
    groups.push(key === 'undated' ? { id: key, items: list } : { id: key, day: key, items: list });
  }
  return { groups, count: items.length };
}

// -- custom smart lists, tags and search ---------------------------------------------------------

function matchesFilter(t: ListTask, filter: SmartListFilter, ctx: QueryContext): boolean {
  const { task } = t;
  if (!filter.includeCompleted && task.completed) return false;
  if (filter.listIds && filter.listIds.length > 0 && !filter.listIds.includes(t.listId)) return false;

  if (filter.tags && filter.tags.values.length > 0) {
    const have = new Set(task.tags.map(tagKey));
    const want = filter.tags.values.map(tagKey);
    const ok = filter.tags.mode === 'all' ? want.every((v) => have.has(v)) : want.some((v) => have.has(v));
    if (!ok) return false;
  }

  if (filter.date || filter.time) {
    const due = task.due ? taskDueInfo(task.due, ctx) : undefined;
    if (filter.time && (filter.time === 'hasTime') !== (!!due && !due.allDay)) return false;
    if (!filter.date) return true;
    if (filter.date.kind === 'noDate') return !due;
    if (!due) return false;
    switch (filter.date.kind) {
      case 'next': {
        const today = localDayOf(ctx.now, ctx.timeZone);
        return due.day >= today && due.day < shiftDay(today, filter.date.days);
      }
      case 'today':
        return due.day === localDayOf(ctx.now, ctx.timeZone);
      case 'overdue':
        return due.overdue && !task.completed;
      case 'scheduled':
        return true;
      case 'hasTime':
        return !due.allDay;
      case 'range':
        return due.day >= filter.date.start && due.day <= filter.date.end;
    }
  }
  return true;
}

/** A custom smart list (reminders only, no Deck cards), grouped by list, in input order. */
export function evaluateSmartList(
  filter: SmartListFilter,
  tasks: readonly ListTask[],
  ctx: QueryContext
): SmartListResult<ByListGroup> {
  const matching = tasks.filter((t) => matchesFilter(t, filter, ctx));
  const groups = [...byList(matching)].map(([listId, list]) => ({
    id: listId,
    listId,
    items: list.map((t) => taskItem(t)),
  }));
  return { groups, count: matching.length };
}

/** Counts for the Today, Scheduled, All and Completed tiles. */
export function homeCounts<D extends DeckDue>(
  tasks: readonly ListTask[],
  cards: readonly D[],
  ctx: QueryContext
): HomeCounts {
  return {
    today: todayList(tasks, cards, ctx).count,
    scheduled: scheduledList(tasks, cards, ctx).count,
    all: allList(tasks).count,
    completed: completedList(tasks, ctx, 'date').count,
  };
}
