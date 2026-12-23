import type { AccountSnapshot } from '../../data/accountStore';
import { type TaskListInfo } from '../../data/caldav';
import { compareLists } from '../../data/listOrder';
import type { ListGroup, SmartListDefinition } from '../../data/local';
import type { DeckBoard } from '../../data/deck';
import { evaluateSmartList, foldText, homeCounts, tagIndex, type TagCount } from '../../model';
import { tagColor } from '../../ui/tagColor';

// Older LocalMeta snapshots only have array order. Position counts top-level rows.
export type Group = ListGroup & { position?: number };
type Row = { key: string; count: number } & (
  | { kind: 'group'; group: Group }
  | { kind: 'list'; list: TaskListInfo; accountIndex: number; parent?: string }
);

export function buildHome({ lists, tasks, dueItems }: Pick<AccountSnapshot, 'lists' | 'tasks' | 'dueItems'>,
  groups: Group[], definitions: SmartListDefinition[], now: Date) {
  const open = new Map<string, number>();
  for (const { listUrl, task } of tasks) {
    if (!task.completed && task.title.trim()) open.set(listUrl, (open.get(listUrl) ?? 0) + 1);
  }
  const children = new Map(groups.map(g => [g.id, [] as Row[]]));
  const parents = new Map(groups.flatMap(g => g.listUrls.map(url => [url, g.id] as const)));
  const roots: Row[] = [];
  for (const [accountIndex, list] of lists.entries()) {
    const parent = parents.get(list.url);
    const rows = parent === undefined ? roots : children.get(parent)!;
    rows.push({ kind: 'list', key: 'list:' + list.url, list, accountIndex, parent, count: open.get(list.url) ?? 0 });
  }
  for (const group of groups) {
    const count = children.get(group.id)!.reduce((sum, r) => sum + r.count, 0);
    roots.splice(group.position ?? roots.length, 0, { kind: 'group', key: 'group:' + group.id, group, count });
  }
  return {
    rows: roots.flatMap(row => row.kind === 'group' ? [row, ...children.get(row.group.id)!] : [row]),
    counts: { ...homeCounts(tasks, dueItems, { now }), all: tasks.filter(({ task }) => !task.completed).length },
    tags: tagIndex(tasks),
    smart: definitions.map(item => ({ ...item, count: evaluateSmartList(item.filter, tasks, { now }).count })),
  };
}

export function replaceGroup(groups: Group[], group: Group, remove = false): Group[] {
  if (remove) return groups.filter(g => g.id !== group.id);
  const next = groups.some(g => g.id === group.id) ? groups : [...groups, group];
  return next.map(g => g.id === group.id ? group : {
    ...g, listUrls: g.listUrls.filter(url => !group.listUrls.includes(url)),
  });
}

const parentOf = (r: Row) => r.kind === 'list' ? r.parent : undefined;

// SwiftUI reports a gap before removal. Moves the row among its siblings only,
// so group membership never changes. Undefined when the order would not change.
function reorderSiblings<R extends { key: string }>(rows: R[], source: number, destination: number,
  parent: (r: R) => string | undefined) {
  const item = rows[source];
  if (!item) return;
  const sibling = (r: R) => parent(r) === parent(item);
  const before = rows.filter(sibling);
  const after = before.filter(r => r !== item);
  after.splice(rows.slice(0, destination).filter(r => sibling(r) && r !== item).length, 0, item);
  if (after.indexOf(item) === before.indexOf(item)) return;
  return { item, before, after };
}

// The rows in the order SwiftUI shows after a drop: a group's children travel with it.
export function applyMove<R extends { key: string }>(rows: R[], source: number, destination: number): R[] {
  // Home rows are the only caller; the generic keeps the row type for the caller.
  const typed = rows as unknown as Row[];
  const moved = reorderSiblings(typed, source, destination, parentOf);
  if (!moved) return rows;
  const owner = parentOf(moved.item);
  const roots = owner === undefined ? moved.after : typed.filter(r => parentOf(r) === undefined);
  const flat = roots.flatMap(r => r.kind !== 'group' ? [r]
    : [r, ...(r.group.id === owner ? moved.after : typed.filter(c => parentOf(c) === r.group.id))]);
  return flat as unknown as R[];
}

// Show a pending change before the server confirms it: the moved lists carry their new orders
// and groups their new positions, so a following drag computes against the pending state. The
// lists also get the account order those orders will give, which `placeGroups` places groups by.
export function applyChange<R extends { key: string }>(rows: R[], change: NonNullable<ReturnType<typeof moveRows>>): R[] {
  const orders = new Map(change.orders.map(o => [o.url, o.order]));
  const groups = new Map(change.groups.map(g => [g.id, g]));
  const next = (rows as unknown as Row[]).map(r => r.kind === 'group'
    ? { ...r, group: groups.get(r.group.id) ?? r.group }
    : orders.has(r.list.url) ? { ...r, list: { ...r.list, order: orders.get(r.list.url) } } : r);
  const account = next.flatMap(r => r.kind === 'list' ? [r.list] : []).sort(compareLists);
  return next.map(r => r.kind === 'list' && account.indexOf(r.list) !== r.accountIndex
    ? { ...r, accountIndex: account.indexOf(r.list) } : r) as unknown as R[];
}

// Reuse sibling calendar slots when possible, renumber ties or absent orders.
export function moveRows(rows: Row[], source: number, destination: number) {
  const moved = reorderSiblings(rows, source, destination, parentOf);
  if (!moved) return;
  const { item, before, after } = moved;
  const parent = parentOf;
  const roots = parent(item) === undefined ? after : rows.filter(r => parent(r) === undefined);
  const groups = roots.flatMap((r, position) => r.kind === 'group' ? [{ ...r.group, position }] : []);
  const calendars = (a: Row[]) => a.flatMap(r => r.kind === 'list' ? [r.list] : []);
  const old = calendars(before);
  const next = calendars(after);
  if (old.every((list, i) => list === next[i])) return { groups, orders: [] };
  const slots = old.map(l => l.order);
  const reuse = !slots.includes(undefined) && new Set(slots).size === slots.length;
  const orders = next.flatMap((list, i) => {
    const order = reuse ? slots[i]! : i;
    return list.order === order ? [] : [{ url: list.url, order }];
  });
  return { groups, orders };
}

// Keep each group before its next surviving root list. Newly released children
// rejoin in account order, even when their former group has disappeared.
export function placeGroups(rows: Row[], groups: Group[], deleted?: string): Group[] {
  const hidden = new Set(groups.flatMap(g => g.listUrls));
  const lists = rows.flatMap(r => r.kind === 'list' && r.list.url !== deleted && !hidden.has(r.list.url)
    ? [r] : []);
  // Flattening groups loses the snapshot's tie order. Restore it before indexing roots.
  lists.sort((a, b) => a.accountIndex - b.accountIndex);
  const indices = new Map(lists.map((r, i) => [r.list.url, i]));
  const anchors = new Map<string, number>();
  let next = lists.length;
  for (const row of [...rows].reverse()) {
    if (row.kind === 'group') anchors.set(row.group.id, next);
    else if (!row.parent) next = indices.get(row.list.url) ?? next;
  }
  return groups.map((group, i) => ({ ...group, position: (anchors.get(group.id) ?? lists.length) + i }));
}

/** Task tags and Deck label titles in one list: one entry per trimmed lower-case key, deck spelling first. */
export function myTags(tags: readonly TagCount[], boards: readonly DeckBoard[]) {
  const labels = boards.flatMap(b => b.labels);
  const spelled = new Map<string, string>();
  for (const { title } of labels) if (title.trim() && !spelled.has(title.trim().toLowerCase())) spelled.set(title.trim().toLowerCase(), title.trim());
  for (const { tag } of tags) if (tag.trim() && !spelled.has(tag.trim().toLowerCase())) spelled.set(tag.trim().toLowerCase(), tag.trim());
  return [...spelled].map(([key, tag]) => ({ key, tag, color: tagColor(tag, labels) }))
    .sort((a, b) => { const x = foldText(a.tag), y = foldText(b.tag); return x < y ? -1 : x > y ? 1 : 0; });
}
