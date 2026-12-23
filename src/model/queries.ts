import { isAllDay } from './due';
import { flattenVisible } from './flatten';
import type { Task, TaskMap } from './types';

/**
 * Smart lists, search and tags over the tasks of many lists. Pure: no I/O, no clock and no
 * implicit time zone. `now` and the time zone come in through `QueryContext`, so the same
 * functions run in the app (device zone) and in tests (fixed or IANA zones).
 *
 * Input order matters: lists appear in the order of their first task, and ties keep input order.
 * The account store supplies tasks list by list, each list in tree pre-order (sibling order).
 * Home tile counts are the `count` of the same results (`homeCounts`).
 */

/** A task and the list (CalDAV collection URL) that owns it. UIDs are unique only per list. */
export interface ListTask {
  listUrl: string;
  task: Task;
}

/** A local calendar date and wall-clock time. `month` is 1-12. */
export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export interface QueryTimeZone {
  parts(instant: Date): LocalParts;
}

export interface QueryContext {
  now: Date;
  /** Defaults to the device's time zone. */
  timeZone?: QueryTimeZone;
}

/**
 * What the smart lists need from a Deck card with a due date. `DueItem` (src/data/dueItems.ts)
 * satisfies it; results hand the caller's object back unchanged as `card`.
 */
export interface DeckDue {
  cardId: number;
  title: string;
  /** ISO instant, or YYYY-MM-DD for a date without a time. */
  due: string;
  /** Completion instant; null while open. */
  done: string | null;
}

export interface DueInfo {
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  allDay: boolean;
  /** Like Reminders: an all-day item from the next day on, a timed one from its time. */
  overdue: boolean;
  /** Timed only: local minutes after midnight. */
  minutes?: number;
  /** Timed only: epoch milliseconds. */
  instant?: number;
}

export interface TaskItem {
  kind: 'task';
  /** Unique across lists: see `taskKey`. */
  key: string;
  listUrl: string;
  task: Task;
  /** Tree depth in All (0 = top level); 0 in every flat result. */
  depth: number;
  /** All only: the task has open subtasks. */
  hasChildren?: boolean;
  /** Today and Scheduled only. */
  due?: DueInfo;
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
  listUrl: string;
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
  listUrls?: string[];
  includeCompleted: boolean;
}

export interface TagCount {
  /** The first spelling met in input order. */
  tag: string;
  /** Open tasks carrying the tag (tags only on completed tasks count 0). */
  count: number;
}

export interface SearchResult {
  open: TaskItem[];
  completed: TaskItem[];
  count: number;
}

export interface HomeCounts {
  today: number;
  scheduled: number;
  all: number;
  completed: number;
}

// -- time zones and days -------------------------------------------------------------------------

export const deviceTimeZone: QueryTimeZone = {
  parts: (d) => ({
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    hour: d.getHours(),
    minute: d.getMinutes(),
  }),
};

/** A zone with a constant UTC offset in minutes (east positive). */
export function fixedOffsetTimeZone(offsetMinutes: number): QueryTimeZone {
  return {
    parts(instant) {
      const d = new Date(instant.getTime() + offsetMinutes * 60_000);
      return {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth() + 1,
        day: d.getUTCDate(),
        hour: d.getUTCHours(),
        minute: d.getUTCMinutes(),
      };
    },
  };
}

/** An IANA zone through Intl (Node and tests; the app uses `deviceTimeZone`). */
export function ianaTimeZone(name: string): QueryTimeZone {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: name,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  });
  return {
    parts(instant) {
      const out: Record<string, number> = {};
      for (const p of format.formatToParts(instant)) {
        if (p.type !== 'literal') out[p.type] = Number(p.value);
      }
      return { year: out.year, month: out.month, day: out.day, hour: out.hour % 24, minute: out.minute };
    },
  };
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

function dayOf(p: Pick<LocalParts, 'year' | 'month' | 'day'>): string {
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** The local calendar day (YYYY-MM-DD) of an instant. */
export function localDayOf(instant: Date, zone: QueryTimeZone = deviceTimeZone): string {
  return dayOf(zone.parts(instant));
}

/** Calendar arithmetic on YYYY-MM-DD (no time zone involved). */
export function shiftDay(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return dayOf({ year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() });
}

const zoneOf = (ctx: QueryContext) => ctx.timeZone ?? deviceTimeZone;
const todayOf = (ctx: QueryContext) => localDayOf(ctx.now, zoneOf(ctx));

function timedInfo(instant: number, ctx: QueryContext, p: LocalParts): DueInfo {
  return {
    day: dayOf(p),
    allDay: false,
    overdue: instant <= ctx.now.getTime(),
    minutes: p.hour * 60 + p.minute,
    instant,
  };
}

/** Day, kind and overdue state of a task's `due` (YYYY-MM-DD or an ISO instant). */
export function taskDueInfo(due: string, ctx: QueryContext): DueInfo | undefined {
  if (isAllDay(due)) return { day: due, allDay: true, overdue: due < todayOf(ctx) };
  const instant = Date.parse(due);
  if (Number.isNaN(instant)) return undefined;
  return timedInfo(instant, ctx, zoneOf(ctx).parts(new Date(instant)));
}

/**
 * Deck has no all-day dues: the web UI stores a date-only choice as local end of day, so a due
 * at local 23:59 counts as date-only on that day (docs/nextcloud-api.md Part D). A due already in the task format
 * (YYYY-MM-DD, how src/data/deck maps such dues) is all-day as it is.
 */
export function deckDueInfo(due: string, ctx: QueryContext): DueInfo | undefined {
  if (isAllDay(due)) return taskDueInfo(due, ctx);
  const instant = Date.parse(due);
  if (Number.isNaN(instant)) return undefined;
  const p = zoneOf(ctx).parts(new Date(instant));
  if (p.hour === 23 && p.minute === 59) {
    const day = dayOf(p);
    return { day, allDay: true, overdue: day < todayOf(ctx) };
  }
  return timedInfo(instant, ctx, p);
}

// -- items ---------------------------------------------------------------------------------------

/** Stable key of a task across lists (list URLs never contain a space). */
export function taskKey(listUrl: string, uid: string): string {
  return `${listUrl} ${uid}`;
}

function taskItem(t: ListTask, extra: Partial<TaskItem> = {}): TaskItem {
  return { kind: 'task', key: taskKey(t.listUrl, t.task.uid), listUrl: t.listUrl, task: t.task, depth: 0, ...extra };
}

/** Earlier day first; on the same day all-day first, then by time. Stable otherwise. */
function compareDue(a: DueInfo, b: DueInfo): number {
  if (a.day !== b.day) return a.day < b.day ? -1 : 1;
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  return (a.instant ?? 0) - (b.instant ?? 0);
}

/** Open dated tasks and open Deck cards, tasks first (ties keep this order), sorted by due. */
function datedItems<D extends DeckDue>(
  tasks: readonly ListTask[],
  cards: readonly D[],
  ctx: QueryContext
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
  return out.sort((a, b) => compareDue(a.due, b.due));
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
 */
export function todayList<D extends DeckDue = DeckDue>(
  tasks: readonly ListTask[],
  cards: readonly D[],
  ctx: QueryContext
): SmartListResult<TodayGroup<D>> {
  const today = todayOf(ctx);
  const items = datedItems(tasks, cards, ctx).filter((i) => i.due.day <= today);
  const byId = groupBy(items, (i): TodayGroupId => {
    if (i.due.day < today) return 'overdue';
    if (i.due.allDay) return 'allDay';
    const minutes = i.due.minutes ?? 0;
    return minutes < 12 * 60 ? 'morning' : minutes < 17 * 60 ? 'afternoon' : 'tonight';
  });
  const groups = TODAY_ORDER.filter((id) => byId.has(id)).map((id) => ({ id, items: byId.get(id)! }));
  return { groups, count: items.length };
}

/** Scheduled: open dated items; one "Overdue" group for past days, then one group per day. */
export function scheduledList<D extends DeckDue = DeckDue>(
  tasks: readonly ListTask[],
  cards: readonly D[],
  ctx: QueryContext
): SmartListResult<ScheduledGroup<D>> {
  const today = todayOf(ctx);
  const tomorrow = shiftDay(today, 1);
  const items = datedItems(tasks, cards, ctx);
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
  return groupBy(tasks, (t) => t.listUrl);
}

/** All: open tasks grouped by list, as the list screen shows them (completed subtrees hidden). */
export function allList(tasks: readonly ListTask[], showCompleted = false): SmartListResult<ByListGroup> {
  const groups: ByListGroup[] = [];
  for (const [listUrl, list] of byList(tasks)) {
    const map: Record<string, Task> = {};
    for (const t of list) map[t.task.uid] = t.task;
    const rows = flattenVisible(map as TaskMap, { collapsed: new Set(), showCompleted });
    if (rows.length === 0) continue;
    groups.push({
      id: listUrl,
      listUrl,
      items: rows.map((r) => taskItem({ listUrl, task: r.task }, { depth: r.depth, hasChildren: r.hasChildren })),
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
    const groups = [...groupBy(items, (i) => i.listUrl)].map(([listUrl, list]) => ({ id: listUrl, listUrl, items: list }));
    return { groups, count: items.length };
  }
  const zone = zoneOf(ctx);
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

/** Tag identity: case-insensitive, otherwise exact (diacritics count). */
const tagKey = (tag: string) => tag.trim().toLowerCase();

function matchesFilter(t: ListTask, filter: SmartListFilter, ctx: QueryContext): boolean {
  const { task } = t;
  if (!filter.includeCompleted && task.completed) return false;
  if (filter.listUrls && filter.listUrls.length > 0 && !filter.listUrls.includes(t.listUrl)) return false;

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
        const today = todayOf(ctx);
        return due.day >= today && due.day < shiftDay(today, filter.date.days);
      }
      case 'today':
        return due.day === todayOf(ctx);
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
  const groups = [...byList(matching)].map(([listUrl, list]) => ({
    id: listUrl,
    listUrl,
    items: list.map((t) => taskItem(t)),
  }));
  return { groups, count: matching.length };
}

/** Every tag in use, sorted case- and diacritic-insensitively, with its open-task count. */
export function tagIndex(tasks: readonly ListTask[]): TagCount[] {
  const index = new Map<string, TagCount>();
  for (const { task } of tasks) {
    const seen = new Set<string>();
    for (const tag of task.tags) {
      const key = tagKey(tag);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      let entry = index.get(key);
      if (!entry) {
        entry = { tag: tag.trim(), count: 0 };
        index.set(key, entry);
      }
      if (!task.completed) entry.count++;
    }
  }
  const sortKey = (t: TagCount) => foldText(t.tag);
  return [...index.values()].sort((a, b) => {
    const ka = sortKey(a);
    const kb = sortKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

/** Letters that Unicode decomposition does not split into base letter + mark. */
const SPECIAL_FOLDS: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

/** Lower case without diacritics, for matching ("Ærøskøbing Straße" -> "aeroskobing strasse"). */
export function foldText(text: string): string {
  let s = text.toLowerCase();
  if (typeof s.normalize === 'function') s = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
  return s.replace(/[ßæœøłđðþı]/g, (c) => SPECIAL_FOLDS[c] ?? c);
}

/**
 * Search over title, notes, tags and URL. Every word of the query must match somewhere; a word
 * starting with "#" matches tags only. Open tasks first, then completed ones, each in input order.
 */
export function searchTasks(tasks: readonly ListTask[], query: string): SearchResult {
  const words = foldText(query).split(/\s+/).filter((w) => w !== '' && w !== '#');
  const open: TaskItem[] = [];
  const completed: TaskItem[] = [];
  if (words.length === 0) return { open, completed, count: 0 };

  for (const t of tasks) {
    const { task } = t;
    const tags = task.tags.map(foldText);
    const text = [task.title, task.notes ?? '', task.url ?? ''].map(foldText);
    const hit = words.every((w) =>
      w.startsWith('#') ? tags.some((tag) => tag.includes(w.slice(1))) : tags.some((tag) => tag.includes(w)) || text.some((s) => s.includes(w))
    );
    if (hit) (task.completed ? completed : open).push(taskItem(t));
  }
  return { open, completed, count: open.length + completed.length };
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
