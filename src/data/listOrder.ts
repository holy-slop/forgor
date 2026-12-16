import type { TaskListInfo } from './caldav/types';

/** Account order, shared by discovery and snapshots. Missing orders come last. */
export function compareLists(a: TaskListInfo, b: TaskListInfo) {
  return (a.order ?? Infinity) - (b.order ?? Infinity)
    || a.displayName.localeCompare(b.displayName)
    || a.url.localeCompare(b.url);
}

export function nextOrder(lists: readonly TaskListInfo[]) {
  const orders = lists.flatMap(list => list.order === undefined ? [] : [list.order]);
  return orders.length ? Math.max(...orders) + 1 : 1;
}
