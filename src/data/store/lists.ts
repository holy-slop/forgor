import type { Task, TaskList, TaskMap } from '../../model';
import { SORT_ORDER_STEP } from '../../model/types';
import { hasOnlyTitleAndPlace } from '../../model/vtodo';
import { retagTasks } from '../../model/tags';
import { childrenOf, descendantsOf, updateTask as updateTaskMap } from '../../model/tree';
import { removeContainer, setLocation } from './location';
import type { StoreState, Tx } from './types';

const EMPTY_MAP: TaskMap = {};

function tasksOf(tx: Tx, listId: string): TaskMap {
  return tx.state().index.tasksByList.get(listId) ?? EMPTY_MAP;
}

function rowId(tx: Tx, listId: string, uid: string): string | undefined {
  return tx.state().index.taskIdByUid.get(listId)?.get(uid);
}

/** A new list: on the device, or (with `backend`) a create the backend's sync engine sends. */
export function createList(tx: Tx, input: { name: string; color: string; icon?: string }, backend?: string): string {
  const id = tx.newId();
  let order = -1;
  for (const { data } of tx.state().tables.lists.values()) order = Math.max(order, data.order);
  const list: TaskList = { id, name: input.name, color: input.color, order: order + 1, readOnly: false };
  if (input.icon !== undefined) list.icon = input.icon;
  if (backend === undefined) tx.put('lists', id, list);
  else tx.putRow('lists', id, { data: list, sync: { backend } });
  return id;
}

/** The list's Location: a backend's id, or `null` for this device (`setLocation`). */
export function setListLocation(tx: Tx, id: string, backend: string | null): void {
  setLocation(tx, 'lists', id, backend);
}

export function updateList(
  tx: Tx,
  id: string,
  patch: Partial<Pick<TaskList, 'name' | 'color' | 'icon' | 'order'>>,
): void {
  const row = tx.get('lists', id);
  if (row) tx.put('lists', id, { ...row.data, ...patch });
}

export function reorderLists(tx: Tx, ids: readonly string[]): void {
  ids.forEach((id, order) => updateList(tx, id, { order }));
}

/**
 * The list and its tasks go. A synced list's stay as tombstones until its delete is done on the server
 * (also a task not sent yet), as it can still come back: refused, or kept (#29, #56). Then it is as it
 * was, so the tasks deleted before it are noted.
 */
export function deleteList(tx: Tx, id: string): void {
  const sync = tx.get('lists', id)?.sync;
  const before = sync ? [...tx.state().tables.tasks].flatMap(([rid, row]) => (row.data.listId === id && row.sync?.deleted ? [rid] : [])) : [];
  for (const rid of tx.state().index.taskIdByUid.get(id)?.values() ?? []) {
    if (sync && !tx.raw('tasks', rid)?.sync) tx.setSync('tasks', rid, { backend: sync.backend });
    tx.remove('tasks', rid);
  }
  removeContainer(tx, 'lists', id);
  const deleted = tx.raw('lists', id)?.sync;
  if (deleted && before.length) tx.setSync('lists', id, { ...deleted, deletedBefore: before });
}

function writeTask(tx: Tx, listId: string, uid: string, task: Task, before: Task | undefined, id: string | undefined): void {
  if (before === task) return;
  if (before && id && JSON.stringify(before) === JSON.stringify(task)) return;
  const rid = id ?? tx.newId();
  tx.put('tasks', rid, { id: rid, listId, task });
}

/**
 * Writes only the uids that differ between `from` (the map a screen last saw) and `next`, and
 * deletes only uids in `from` that `next` lacks, so a task that arrived after `from` is left alone.
 */
export function applyTaskDiff(tx: Tx, listId: string, from: TaskMap, next: TaskMap, skipUid?: string): void {
  const stored = tasksOf(tx, listId);
  const ids = tx.state().index.taskIdByUid.get(listId);
  for (const uid of Object.keys(next)) {
    if (uid === skipUid || from[uid] === next[uid]) continue;
    writeTask(tx, listId, uid, next[uid], stored[uid], ids?.get(uid));
  }
  for (const uid of Object.keys(from)) {
    if (uid === skipUid || uid in next) continue;
    const id = ids?.get(uid);
    if (id) tx.remove('tasks', id, 'user');
  }
}

/** Patches like the model's `updateTask`: `uid`, `parentUid` and `sortOrder` are ignored and dates are normalised. */
export function updateTask(tx: Tx, listId: string, uid: string, patch: Partial<Task>, nowIso?: string): boolean {
  const id = rowId(tx, listId, uid);
  const row = id ? tx.get('tasks', id) : undefined;
  if (!id || !row) return false;
  const task = updateTaskMap({ [uid]: row.data.task }, uid, patch, nowIso)[uid];
  tx.put('tasks', id, { ...row.data, task });
  return true;
}

export function deleteTasks(tx: Tx, listId: string, uids: readonly string[], reason: 'user' | 'clear'): string[] {
  const map = tasksOf(tx, listId);
  const doomed = new Set<string>();
  for (const uid of uids) {
    if (!map[uid]) continue;
    doomed.add(uid);
    for (const d of descendantsOf(map, uid)) doomed.add(d);
  }
  for (const uid of doomed) {
    const id = rowId(tx, listId, uid);
    if (id) tx.remove('tasks', id, reason);
  }
  return [...doomed];
}

/**
 * The reminder has nothing but the title and the place it had when it was stored as `saved`: neither the
 * user nor a sync has added anything, not even what the app doesn't show (a location). False in doubt.
 */
export function hasGainedNothing({ tables, index }: StoreState, listId: string, saved: Task): boolean {
  const id = index.taskIdByUid.get(listId)?.get(saved.uid);
  const row = id === undefined ? undefined : tables.tasks.get(id);
  if (!row || row.sync?.deleted || row.sync?.held) return false;
  const { task } = row.data;
  if (task.title !== saved.title || task.sortOrder !== saved.sortOrder || (task.parentUid ?? '') !== (saved.parentUid ?? '')) return false;
  if (task.notes || task.due || task.start || task.url || task.recurrence || task.completed || task.completedAt || task.tags.length) return false;
  if (Object.values(index.tasksByList.get(listId) ?? EMPTY_MAP).some(t => t.parentUid === saved.uid)) return false;
  const { origin } = row;
  return origin === undefined || hasOnlyTitleAndPlace(String((origin as { ics?: string }).ics));
}

export function moveTasks(tx: Tx, fromListId: string, uid: string, toListId: string): { uid: string } {
  const source = tasksOf(tx, fromListId);
  if (!source[uid] || fromListId === toListId) return { uid };
  const target = tasksOf(tx, toListId);
  const subtree = [uid, ...descendantsOf(source, uid)];
  const rename = new Map<string, string>();
  for (const u of subtree) rename.set(u, u in target ? tx.newId() : u);
  const top = childrenOf(target, undefined);
  const sortOrder = top.length ? top[top.length - 1].sortOrder + SORT_ORDER_STEP : SORT_ORDER_STEP;
  const ids = subtree.map((u) => rowId(tx, fromListId, u));
  subtree.forEach((u, i) => {
    const id = ids[i];
    const row = id ? tx.get('tasks', id) : undefined;
    if (!id || !row) return;
    const task: Task = { ...row.data.task, uid: rename.get(u)! };
    if (u === uid) {
      delete task.parentUid;
      task.sortOrder = sortOrder;
    } else if (task.parentUid !== undefined) {
      task.parentUid = rename.get(task.parentUid) ?? task.parentUid;
    }
    tx.put('tasks', id, { ...row.data, listId: toListId, task });
  });
  return { uid: rename.get(uid)! };
}

/** Renames or (with null) removes a tag on every task of the writable lists; returns how many changed. */
export function retagAllTasks(tx: Tx, from: string, to: string | null): number {
  let count = 0;
  const { index } = tx.state();
  for (const [listId, map] of index.tasksByList) {
    if (tx.get('lists', listId)?.data.readOnly) continue;
    const { tasks, changed } = retagTasks(map, from, to);
    for (const uid of changed) {
      const id = index.taskIdByUid.get(listId)?.get(uid);
      const row = id ? tx.get('tasks', id) : undefined;
      if (id && row) tx.put('tasks', id, { ...row.data, task: tasks[uid] });
      count++;
    }
  }
  return count;
}
