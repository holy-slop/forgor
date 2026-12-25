import type { Task, TaskList } from '../model';
import { tagKey } from '../model/tags';
import type { LocalMeta } from './local';
import { BoardSession } from './store/boardSession';
import { createBoard, deleteBoard, deleteLabel, updateLabel } from './store/boards';
import { createList, deleteList, moveTasks, reorderLists, retagAllTasks, updateList } from './store/lists';
import { ListSession } from './store/listSession';
import { LocalStore } from './store/localStore';
import type { SyncStore } from './sync/store';
import type { Timers } from './sync/writeBehind';

export interface WorkspaceOptions {
  records: SyncStore;
  meta: LocalMeta;
  now?: () => string;
  newId?: () => string;
  timers?: Timers;
}

/** What the screens talk to: the local store, its sessions and the device-only metadata. */
export class Workspace {
  readonly store: LocalStore;
  readonly meta: LocalMeta;
  private readonly now: () => string;
  private readonly lists = new Map<string, ListSession>();
  private readonly boards = new Map<string, BoardSession>();

  constructor(options: WorkspaceOptions) {
    this.meta = options.meta;
    this.now = options.now ?? (() => new Date().toISOString());
    this.store = new LocalStore(options.records, { timers: options.timers, newId: options.newId });
  }

  start(): Promise<void> {
    return this.store.hydrate();
  }

  listSession(listId: string): ListSession {
    let s = this.lists.get(listId);
    if (!s) this.lists.set(listId, (s = new ListSession(this.store, listId, this.now)));
    return s;
  }

  boardSession(boardId: string): BoardSession {
    let s = this.boards.get(boardId);
    if (!s) this.boards.set(boardId, (s = new BoardSession(this.store, boardId, this.now)));
    return s;
  }

  /** The list's session while the list is on the device (made on first use); undefined once it is deleted or unknown, without making one. */
  existingListSession(listId: string): ListSession | undefined {
    const row = this.store.getState().tables.lists.get(listId);
    if (!row || row.sync?.deleted) return undefined;
    return this.listSession(listId);
  }

  /**
   * The board's session while the board is on the device (made on first use, archived boards
   * included); undefined once it is deleted or unknown, without making one.
   */
  existingBoardSession(boardId: string): BoardSession | undefined {
    const row = this.store.getState().tables.boards.get(boardId);
    if (!row || row.sync?.deleted) return undefined;
    return this.boardSession(boardId);
  }

  createList(input: { name: string; color: string; icon?: string }): string {
    return this.store.transact((tx) => createList(tx, input));
  }

  updateList(id: string, patch: Partial<Pick<TaskList, 'name' | 'color' | 'icon' | 'order'>>): void {
    this.store.transact((tx) => updateList(tx, id, patch));
  }

  reorderLists(ids: readonly string[]): void {
    this.store.transact((tx) => reorderLists(tx, ids));
  }

  async deleteList(id: string): Promise<void> {
    this.store.transact((tx) => deleteList(tx, id));
    this.lists.get(id)?.dispose();
    this.lists.delete(id);
    await this.meta.removeList(id);
  }

  createBoard(input: { title: string; color: string }): string {
    return this.store.transact((tx) => createBoard(tx, input));
  }

  async deleteBoard(id: string): Promise<void> {
    this.store.transact((tx) => deleteBoard(tx, id));
    this.boards.get(id)?.dispose();
    this.boards.delete(id);
    await this.meta.forgetBoard(id);
  }

  task(listId: string, uid: string): Task | undefined {
    return this.store.getState().index.tasksByList.get(listId)?.[uid];
  }

  moveTask(fromListId: string, uid: string, toListId: string): { uid: string } {
    return this.store.transact((tx) => moveTasks(tx, fromListId, uid, toListId));
  }

  /** Renames or (with null) removes a tag on every reminder and every manageable board, in one transaction. */
  editTag(from: string, to: string | null): { changed: number } {
    const changed = this.store.transact((tx) => {
      const before = tx.state().tables.cards;
      let count = retagAllTasks(tx, from, to);
      const key = tagKey(from);
      const { tables, index } = tx.state();
      for (const [boardId, row] of tables.boards) {
        if (row.sync?.deleted || !row.data.canManage) continue;
        const label = (index.labelsByBoard.get(boardId) ?? []).find((l) => tagKey(l.title) === key);
        if (!label) continue;
        if (to === null) deleteLabel(tx, label.id);
        else updateLabel(tx, label.id, { title: to });
      }
      for (const [id, row] of tx.state().tables.cards) {
        if (row.sync?.deleted) continue;
        const prev = before.get(id)?.data.labelIds;
        const next = row.data.labelIds;
        if (prev && (prev.length !== next.length || prev.some((l, i) => l !== next[i]))) count++;
      }
      return count;
    });
    this.meta.renameRecentTag(from, to).catch(() => undefined);
    return { changed };
  }

  persisted(): Promise<void> {
    return this.store.persisted();
  }

  dispose(): void {
    for (const s of this.lists.values()) s.dispose();
    for (const s of this.boards.values()) s.dispose();
    this.lists.clear();
    this.boards.clear();
    this.store.dispose();
  }
}
