import { compareById } from '../../model/entities';
import type { Card, Column, Comment, Label, TaskMap } from '../../model';
import type { Indexes, Row, TableName, Tables } from './types';

export function emptyTables(): Tables {
  return {
    lists: new Map(), tasks: new Map(), boards: new Map(), columns: new Map(),
    cards: new Map(), labels: new Map(), comments: new Map(), drafts: new Map(),
  };
}

export function emptyIndexes(): Indexes {
  return {
    tasksByList: new Map(), taskIdByUid: new Map(), columnsByBoard: new Map(),
    cardsByColumn: new Map(), labelsByBoard: new Map(), commentsByCard: new Map(),
  };
}

/** A row that exists and is not a tombstone. */
export function live<T>(row: Row<T> | undefined): Row<T> | undefined {
  return row && !row.sync?.deleted ? row : undefined;
}

const byOrder = (a: { order: number; id: string }, b: { order: number; id: string }) =>
  a.order - b.order || compareById(a, b);

type Cmp<T> = (a: T, b: T) => number;

/** Rebuilds one group of a sorted index by moving the changed ids out of and into it. */
function regroup<T extends { id: string }>(
  index: ReadonlyMap<string, readonly T[]>,
  rows: ReadonlyMap<string, Row<T>>,
  ids: ReadonlySet<string>,
  beforeRows: ReadonlyMap<string, Row<T>>,
  key: (item: T) => string | undefined,
  compare: Cmp<T>,
): ReadonlyMap<string, readonly T[]> {
  const touched = new Map<string, readonly T[]>();
  const groups = new Set<string>();
  const after = new Map<string, T>();
  for (const id of ids) {
    const b = live(beforeRows.get(id))?.data;
    const a = live(rows.get(id))?.data;
    if (a) after.set(id, a);
    const bk = b && key(b);
    const ak = a && key(a);
    if (bk !== undefined) groups.add(bk);
    if (ak !== undefined) groups.add(ak);
  }
  for (const group of groups) {
    const kept = (index.get(group) ?? []).filter((item) => !ids.has(item.id));
    for (const item of after.values()) if (key(item) === group) kept.push(item);
    kept.sort(compare);
    touched.set(group, kept);
  }
  if (touched.size === 0) return index;
  const next = new Map(index);
  for (const [group, items] of touched) {
    if (items.length === 0) next.delete(group);
    else next.set(group, items);
  }
  return next;
}

/** Test-only: how many task rows `regroupTasks` looked at. */
export const __regroupScans = { count: 0 };

function regroupTasks(
  prev: Indexes,
  tables: Tables,
  ids: ReadonlySet<string>,
  beforeTables: Tables,
): Pick<Indexes, 'tasksByList' | 'taskIdByUid'> {
  const tasksByList = new Map(prev.tasksByList);
  const taskIdByUid = new Map(prev.taskIdByUid);
  const copiedTasks = new Map<string, Record<string, TaskMap[string]>>();
  const copiedUids = new Map<string, Map<string, string>>();
  const touch = (listId: string) => {
    let tasks = copiedTasks.get(listId);
    let uids = copiedUids.get(listId);
    if (!tasks || !uids) {
      tasks = { ...(prev.tasksByList.get(listId) ?? {}) };
      uids = new Map(prev.taskIdByUid.get(listId));
      copiedTasks.set(listId, tasks);
      copiedUids.set(listId, uids);
    }
    return { tasks, uids };
  };
  const rows = [...ids].map((id) => {
    __regroupScans.count++;
    return { id, b: live(beforeTables.tasks.get(id))?.data, a: live(tables.tasks.get(id))?.data };
  });
  for (const { id, b } of rows) {
    if (!b) continue;
    const { tasks, uids } = touch(b.listId);
    if (uids.get(b.task.uid) !== id) continue;
    delete tasks[b.task.uid];
    uids.delete(b.task.uid);
  }
  for (const { id, a } of rows) {
    if (!a) continue;
    const { tasks, uids } = touch(a.listId);
    tasks[a.task.uid] = a.task;
    uids.set(a.task.uid, id);
  }
  for (const [listId, uids] of copiedUids) {
    if (uids.size === 0) {
      tasksByList.delete(listId);
      taskIdByUid.delete(listId);
    } else {
      tasksByList.set(listId, copiedTasks.get(listId)!);
      taskIdByUid.set(listId, uids);
    }
  }
  return { tasksByList, taskIdByUid };
}

/** Indexes after a transaction; only the groups touched by `changed` are recomputed. */
export function updateIndexes(
  prev: Indexes,
  tables: Tables,
  changed: ReadonlyMap<TableName, ReadonlySet<string>>,
  before: Tables,
): Indexes {
  let next = prev;
  const taskIds = changed.get('tasks');
  if (taskIds?.size) next = { ...next, ...regroupTasks(prev, tables, taskIds, before) };
  const columnIds = changed.get('columns');
  if (columnIds?.size) {
    next = {
      ...next,
      columnsByBoard: regroup<Column>(prev.columnsByBoard, tables.columns, columnIds, before.columns, (c) => c.boardId, byOrder),
    };
  }
  const cardIds = changed.get('cards');
  if (cardIds?.size) {
    next = {
      ...next,
      cardsByColumn: regroup<Card>(
        prev.cardsByColumn, tables.cards, cardIds, before.cards,
        (c) => (c.archived ? undefined : c.columnId), byOrder,
      ),
    };
  }
  const labelIds = changed.get('labels');
  if (labelIds?.size) {
    next = {
      ...next,
      labelsByBoard: regroup<Label>(
        prev.labelsByBoard, tables.labels, labelIds, before.labels, (l) => l.boardId,
        (a, b) => a.title.localeCompare(b.title) || compareById(a, b),
      ),
    };
  }
  const commentIds = changed.get('comments');
  if (commentIds?.size) {
    next = {
      ...next,
      commentsByCard: regroup<Comment>(
        prev.commentsByCard, tables.comments, commentIds, before.comments, (c) => c.cardId,
        (a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) || compareById(a, b),
      ),
    };
  }
  return next;
}
