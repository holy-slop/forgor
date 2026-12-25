import type { TaskRecord } from '../../model';
import type { LocalStore } from '../store/localStore';
import type { Row, Tables } from '../store/types';

/**
 * The task table grouped for the engine's steps, so a pass looks at the whole table a few times
 * instead of once per list and step. The groups of a committed table are built once and kept
 * while that table is the store's (every write makes a new one); a table being written in a
 * transaction is grouped afresh each time, as it changes in place.
 */

/** A task row with its id. */
export type TaskEntry = [string, Row<TaskRecord>];

/** Test-only: how many task rows the engine went through looking at the whole table. */
export const __taskScans = { count: 0 };

interface Groups {
  /** By `data.listId`, tombstones included, in table order. */
  byList: Map<string, TaskEntry[]>;
  /** By the list of the row's server copy or claim (`sync.remote.list`). */
  byRemote: Map<string, TaskEntry[]>;
  /** By the list a MOVE or copy may have landed in (`sync.remote.moving.list`). */
  byMoving: Map<string, TaskEntry[]>;
  /** Each row's place in the table. */
  order: Map<string, number>;
  /** `strays` by backend, for the list addresses it was made against. */
  strays: Map<string, { hrefs: string; rows: TaskEntry[] }>;
}

const NONE: readonly TaskEntry[] = [];
const memo = new WeakMap<ReadonlyMap<string, Row<TaskRecord>>, Groups>();

/** Every task row, tombstones included, in table order. */
export function allTasks(tables: Tables): TaskEntry[] {
  __taskScans.count += tables.tasks.size;
  return [...tables.tasks];
}

function push(map: Map<string, TaskEntry[]>, key: string | undefined, entry: TaskEntry): void {
  if (key === undefined) return;
  const rows = map.get(key);
  if (rows) rows.push(entry);
  else map.set(key, [entry]);
}

function build(tables: Tables): Groups {
  const groups: Groups = { byList: new Map(), byRemote: new Map(), byMoving: new Map(), order: new Map(), strays: new Map() };
  let i = 0;
  for (const entry of allTasks(tables)) {
    const remote = entry[1].sync?.remote as { list?: string; moving?: { list?: string } } | undefined;
    groups.order.set(entry[0], i++);
    push(groups.byList, entry[1].data.listId, entry);
    push(groups.byRemote, remote?.list, entry);
    push(groups.byMoving, remote?.moving?.list, entry);
  }
  return groups;
}

function groupsOf(store: LocalStore, tables: Tables): Groups {
  const committed = tables.tasks === store.getState().tables.tasks;
  const known = committed ? memo.get(tables.tasks) : undefined;
  if (known) return known;
  const groups = build(tables);
  if (committed) memo.set(tables.tasks, groups);
  return groups;
}

/** The task rows in the list, tombstones included, in table order. */
export function rowsIn(store: LocalStore, tables: Tables, listId: string): readonly TaskEntry[] {
  return groupsOf(store, tables).byList.get(listId) ?? NONE;
}

/** The task rows whose server copy (or claim) is in the list at `href`, wherever they are now. */
export function rowsFrom(store: LocalStore, tables: Tables, href: string): readonly TaskEntry[] {
  return groupsOf(store, tables).byRemote.get(href) ?? NONE;
}

/** The task rows a MOVE or copy may have landed for in the list at `href`. */
export function rowsMovingTo(store: LocalStore, tables: Tables, href: string): readonly TaskEntry[] {
  return groupsOf(store, tables).byMoving.get(href) ?? NONE;
}

/** The entries of several groups once each, in table order. */
export function inTableOrder(store: LocalStore, tables: Tables, ...lists: readonly (readonly TaskEntry[])[]): TaskEntry[] {
  const order = groupsOf(store, tables).order;
  const seen = new Map<string, TaskEntry>();
  for (const list of lists) for (const entry of list) seen.set(entry[0], entry);
  return [...seen.values()].sort((a, b) => order.get(a[0])! - order.get(b[0])!);
}

/**
 * The backend's live rows with a server copy in another list than the one they are in (moving, or
 * moved in the cloud's view): a read of any list matches its cloud copies against them by uid.
 */
export function strays(store: LocalStore, tables: Tables, backendId: string): readonly TaskEntry[] {
  const groups = groupsOf(store, tables);
  // Only the lists' addresses matter (a list's token changes on every read of it).
  const hrefs = [...tables.lists].map(([id, row]) => `${id} ${(row.sync?.remote as { href?: string } | undefined)?.href ?? ''}`).join('\n');
  const known = groups.strays.get(backendId);
  if (known && known.hrefs === hrefs) return known.rows;
  const rows: TaskEntry[] = [];
  for (const [href, entries] of groups.byRemote) {
    for (const entry of entries) {
      const sync = entry[1].sync;
      if (!sync || sync.backend !== backendId || sync.deleted || !(sync.remote as { etag?: string }).etag) continue;
      const list = tables.lists.get(entry[1].data.listId)?.sync?.remote as { href?: string } | undefined;
      if (list?.href !== href) rows.push(entry);
    }
  }
  groups.strays.set(backendId, { hrefs, rows });
  return rows;
}
