import type { TaskListInfo } from '../../data/caldav';
import type { DueItem } from '../../data/dueItems';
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
} from '../../model';
import { completedContext } from '../tasks/listLogic';
import { dayLabel, todayLabels } from './logic';

/** Deck items are the old due feed's cards until Task 11 reads them from the store. */
export type Item = SmartItem<DueItem>;
export type Section = { id: string; title?: string; listUrl?: string; day?: string; items: Item[] };

export function sectionsFor(
  route: string,
  {
    tasks,
    dueItems,
    lists,
  }: { tasks: readonly ListTask[]; dueItems: readonly DueItem[]; lists?: readonly TaskListInfo[] },
  now: Date,
  show: boolean,
  filter?: SmartListFilter,
  tags: string[] = [],
  lingering?: ReadonlySet<string>,
): Section[] {
  const today = localDayOf(now);
  const key = route.slice(route.indexOf(':') + 1);
  switch (route) {
    case 'smart:Today':
      return todayList(tasks, dueItems, { now }).groups.map((g) => ({
        ...g,
        title: todayLabels[g.id],
        day: today,
      }));
    case 'smart:Scheduled':
      return scheduledList(tasks, dueItems, { now }).groups.map((g) => ({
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
      const byUrl = new Map(groups.map((g) => [g.listUrl, g]));
      return lists.flatMap<Section>(
        ({ url, readOnly }) => byUrl.get(url) ?? (readOnly ? [] : { id: url, listUrl: url, items: [] }),
      );
    }
  }
  if (route.startsWith('search:')) {
    const { open, completed } = searchTasks(tasks, key);
    const groups = new Map<string, Section>();
    for (const item of [...open, ...completed]) {
      const id = item.listUrl;
      const group = groups.get(id) ?? { id, listUrl: id, items: [] };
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
};
export function pinRows(
  groups: Section[],
  pins: Pin[],
  lookup: (url: string, uid: string) => Pin['item']['task'] | undefined,
) {
  if (!pins.length) return groups;
  const result = groups.map((g) => ({ ...g, items: g.items.slice() }));
  for (const { section, precedingSections, item, after } of pins) {
    const task = lookup(item.listUrl, item.task.uid);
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
    const index = target.items.findIndex((i) => i.key === after);
    target.items.splice(after === '' ? 0 : index < 0 ? target.items.length : index + 1, 0, { ...item, task });
  }
  return result.filter(
    (g) => g.items.length || groups.some((source) => source.id === g.id && !source.items.length),
  );
}
