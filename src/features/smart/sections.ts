import type { DueCard } from '../../data/store/selectors';
import {
  todayList,
  scheduledList,
  allList,
  completedList,
  searchTasks,
  evaluateSmartList,
  localDayOf,
  type ListTask,
  type SmartItem,
  type SmartListFilter,
  type TaskList,
} from '../../model';
import { completedContext } from '../tasks/listLogic';
import { dayLabel, todayLabels } from './logic';

/** Deck items are the store's dated cards (`selectDueCards`). */
export type Item = SmartItem<DueCard>;
export type Section = { id: string; title?: string; listId?: string; day?: string; items: Item[] };

export function sectionsFor(
  route: string,
  {
    tasks,
    dueItems,
    lists,
  }: { tasks: readonly ListTask[]; dueItems: readonly DueCard[]; lists?: readonly TaskList[] },
  now: Date,
  show: boolean,
  filter?: SmartListFilter,
  tags: string[] = [],
  lingering?: ReadonlySet<string>,
): Section[] {
  const today = localDayOf(now);
  const key = route.slice(route.indexOf(':') + 1);
  const listOrder = lists?.map(({ id }) => id);
  switch (route) {
    case 'smart:Today':
      return todayList(tasks, dueItems, { now }, listOrder).groups.map((g) => ({
        ...g,
        title: todayLabels[g.id],
        day: today,
      }));
    case 'smart:Scheduled':
      return scheduledList(tasks, dueItems, { now }, listOrder).groups.map((g) => ({
        ...g,
        title: g.day ? dayLabel(g.day, today) : 'Overdue',
      }));
    case 'smart:Completed':
      return completedList(tasks, { now }, 'date').groups.map((g) => ({
        id: g.id,
        items: g.items,
        title: g.day ? dayLabel(g.day, today) : 'Unknown Date',
      }));
    case 'smart:All': {
      const groups = allList(tasks, true).groups.flatMap(group => {
        if (show) return [group];
        const map = Object.fromEntries(group.items.map(({ task }) => [task.uid, task]));
        const pending = group.items.filter(item => lingering?.has(item.key)).map(item => item.task.uid);
        const keep = completedContext(map, new Set(pending));
        const items = group.items.filter(({ task }) => !task.completed || keep.has(task.uid));
        return items.length ? [{ ...group, items: items.map((item, i) => ({
          ...item, hasChildren: items[i + 1]?.depth > item.depth,
        })) }] : [];
      });
      if (!lists) return groups;
      const byId = new Map(groups.map((g) => [g.listId, g]));
      return lists.flatMap<Section>(
        ({ id, readOnly }) => byId.get(id) ?? (readOnly ? [] : { id, listId: id, items: [] }),
      );
    }
  }
  if (route.startsWith('search:')) {
    const { open, completed } = searchTasks(tasks, key);
    const groups = new Map<string, Section>();
    for (const item of [...open, ...completed]) {
      const id = item.listId;
      const group = groups.get(id) ?? { id, listId: id, items: [] };
      group.items.push(item);
      groups.set(id, group);
    }
    return [...groups.values()];
  }
  if (route.startsWith('tag:'))
    filter = { tags: { mode: 'all', values: [key, ...tags] }, includeCompleted: true };
  return filter ? evaluateSmartList(filter, tasks, { now }).groups : [];
}

export type Pin = {
  precedingSections?: ReadonlySet<string>;
  section: Omit<Section, 'items'>;
  item: Extract<Item, { kind: 'task' }>;
  after?: string;
  /** The rows of the section down to `after`. Android: if that one has left, the pin follows the next one up. */
  above?: readonly string[];
};
export function pinRows(
  groups: Section[],
  pins: Pin[],
  lookup: (listId: string, uid: string) => Pin['item']['task'] | undefined,
) {
  if (!pins.length) return groups;
  const result = groups.map((g) => ({ ...g, items: g.items.slice() }));
  for (const { section, precedingSections, item, after, above } of pins) {
    const task = lookup(item.listId, item.task.uid);
    if (!task) continue;
    for (const g of result) g.items = g.items.filter((i) => i.key !== item.key);
    let target = result.find((g) => g.id === section.id);
    if (!target) {
      target = { ...section, items: [] };
      // Scheduled date IDs stay sortable even when earlier days merge into Overdue at midnight.
      // Other sections keep their original neighbors across temporary date groups.
      const before = precedingSections && section.id !== section.day
        ? result.reduce((position, g, i) => precedingSections.has(g.id) ? i + 1 : position, 0)
        : result.findIndex(g => section.day && g.day && g.day > section.day);
      result.splice(before < 0 ? result.length : before, 0, target);
    }
    let index = target.items.findIndex((i) => i.key === after);
    let isFirst = after === '';
    if (index < 0 && above) {
      const { items } = target;
      index = items.findIndex((i) => i.key === above.findLast((key) => items.some((other) => other.key === key)));
      isFirst = index < 0;
    }
    target.items.splice(isFirst ? 0 : index < 0 ? target.items.length : index + 1, 0, { ...item, task });
  }
  return result.filter(
    (g) => g.items.length || groups.some((source) => source.id === g.id && !source.items.length),
  );
}
