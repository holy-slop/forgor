import type { Card, Task } from '../../../model';
import { LocalMeta, MemoryKeyValueStore } from '../../local';
import { MemorySyncStore, type SyncStore } from '../../sync/store';
import type { Timers } from '../../timers';
import { Workspace, type WorkspaceOptions } from '../../workspace';
import { createBoard, createCard, createColumn } from '../boards';
import { createList } from '../lists';
import { LocalStore, type LocalStoreOptions } from '../localStore';

export interface WorkspaceSeed {
  lists?: { name: string; tasks?: (Partial<Task> & { title: string })[] }[];
  boards?: {
    title: string;
    columns?: { title: string; cards?: (Partial<Card> & { title: string })[] }[];
    labels?: { title: string; color: string }[];
  }[];
}

export const FIXED_NOW = '2026-01-01T00:00:00.000Z';

/** A started workspace over memory storage; `ids` maps each list name, board, column, card and label title to its id. */
export async function makeWorkspace(
  seed: WorkspaceSeed = {},
  options: Partial<WorkspaceOptions> = {},
): Promise<{ workspace: Workspace; ids: Record<string, string> }> {
  let n = 0;
  const workspace = new Workspace({
    records: new MemorySyncStore(),
    meta: new LocalMeta(new MemoryKeyValueStore()),
    now: () => FIXED_NOW,
    newId: () => `id${++n}`,
    ...options,
  });
  await workspace.start();
  const ids: Record<string, string> = {};
  const seen = (name: string, id: string) => {
    if (Object.hasOwn(ids, name)) throw new Error(`makeWorkspace: duplicate seed name "${name}"`);
    ids[name] = id;
  };
  workspace.store.transact((tx) => {
    for (const list of seed.lists ?? []) {
      const listId = createList(tx, { name: list.name, color: '#007AFF' });
      seen(list.name, listId);
      list.tasks?.forEach((t, i) => {
        const id = tx.newId();
        const task: Task = { uid: t.title, completed: false, tags: [], sortOrder: (i + 1) * 1024, ...t };
        tx.put('tasks', id, { id, listId, task });
      });
    }
    for (const board of seed.boards ?? []) {
      const boardId = createBoard(tx, { title: board.title, color: '#007AFF' });
      seen(board.title, boardId);
      for (const label of board.labels ?? []) {
        const id = tx.newId();
        tx.put('labels', id, { id, boardId, title: label.title, color: label.color });
        seen(label.title, id);
      }
      for (const column of board.columns ?? []) {
        const columnId = createColumn(tx, boardId, column.title);
        seen(column.title, columnId);
        for (const { title, ...rest } of column.cards ?? []) {
          const cardId = createCard(tx, columnId, title, {}, FIXED_NOW);
          const row = tx.get('cards', cardId)!;
          tx.put('cards', cardId, { ...row.data, ...rest, id: cardId, boardId, columnId });
          seen(title, cardId);
        }
      }
    }
  });
  return { workspace, ids };
}

/**
 * A `LocalStore` over `inner` whose writes fail while `failing()` holds; its retries wait in `queue`
 * (call one to run it). The device store of the storage-issue tests.
 */
export function flakyStore(inner: MemorySyncStore, failing: () => boolean = () => false, options: LocalStoreOptions = {}) {
  const records: SyncStore = {
    get: (k) => inner.get(k),
    scan: (p, o) => inner.scan(p, o),
    batch: (puts, deletes) => (failing() ? Promise.reject(new Error('disk')) : inner.batch(puts, deletes)),
    clear: () => inner.clear(),
  };
  const queue: (() => void)[] = [];
  const timers: Timers = { set: (fn) => (queue.push(fn), () => undefined) };
  return { store: new LocalStore(records, { ...options, timers }), queue };
}
