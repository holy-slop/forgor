import type { BoardSession } from '../data/store/boardSession';
import { selectBoards, selectListTasks, selectLists } from '../data/store/selectors';
import type { Workspace } from '../data/workspace';
import type { Board, ListTask, Task, TaskList } from '../model';
import type { Action, State } from '../model/reducer';

/**
 * What a task-list screen, its hooks and the details sheet read and change one list through.
 * `ListSession` (the local store) satisfies it.
 */
export interface ListSource {
  readonly listId: string;
  subscribe(listener: () => void): () => void;
  getSnapshot(): {
    ui: State;
    readOnly: boolean;
    notice?: string;
    noticeId?: number;
    refusedEdit?: Extract<Action, { title: string }>;
    /** The list was deleted, and not by the user on this device. It can come back. Then it is also `readOnly`. */
    gone?: true;
  };
  dispatch(action: Action): boolean;
  /** Drops the refused in-place edit (a smart view's way out): its row shows the stored value. */
  discardRefusedEdit(edit: Extract<Action, { title: string }>): void;
  clearNotice(id?: number): void;
  note(message: string): void;
  deleteTasks(uids: readonly string[], reason: 'user' | 'clear'): boolean;
  /** The reminder still has only the title and the place of `saved`, whoever could have added something. */
  hasGainedNothing(saved: Task): boolean;
}

/** The task's uid in the list it moved to (a colliding uid is reminted there). */
export interface MoveOutcome {
  uid: string;
}

/**
 * The account-wide reads and changes the task screens, Home and smart results need, built over the
 * workspace (`accountSourceOf`). `lists()` and `tasks()` keep their identity while nothing changed
 * (they are `useSyncExternalStore` snapshots). `moveTask` rejects with display text when the move
 * did not complete. List ids never change.
 */
export interface AccountSource {
  subscribe(listener: () => void): () => void;
  lists(): readonly TaskList[];
  tasks(): readonly ListTask[];
  listSource(listId: string): ListSource;
  task(listId: string, uid: string): Task | undefined;
  moveTask(fromListId: string, uid: string, toListId: string): Promise<MoveOutcome>;
  /** Creates a list (last in order), at `location` if given (`Workspace.newLocation`); returns its id. */
  createList(input: { name: string; color: string; icon?: string; location?: string | null }): string;
  /** Changes only the fields given. */
  updateList(listId: string, patch: Partial<Pick<TaskList, 'name' | 'color' | 'icon' | 'order'>>): void;
  /** Gives the lists these orders: 0, 1, 2, … in the order given. */
  reorderLists(listIds: readonly string[]): void;
  /**
   * Deletes the list with its tasks and its device settings, and takes it out of its group. Resolves
   * with why not, to show, when its server has more in it than reminders.
   */
  deleteList(listId: string): Promise<string | void>;
  /**
   * Renames (`to`) or removes (`null`) a tag on every reminder of the writable lists, on the labels
   * of the boards the user can manage, and in the recent tags. `to` is already cleaned
   * (`tagRenameTarget`). Resolves with how many reminders and cards changed.
   */
  editTag(from: string, to: string | null): Promise<{ changed: number }>;
  /** One list's action (the list's `ListSource.dispatch`). */
  dispatch(listId: string, action: Action): boolean;
}

/**
 * The boards on the device, for Home, the board screens and smart results. Screens read the
 * boards reactively with `useQuery(selectBoards)`; `boards()` is the same list, read once.
 */
export interface BoardsSource {
  /** Not archived, by title. */
  boards(): readonly Board[];
  /** The board's session (the same one for every caller). */
  session(boardId: string): BoardSession;
  /** Creates a board (its user may manage and edit it), at `location` if given (`Workspace.newLocation`); returns its id. */
  create(input: { title: string; color: string; location?: string | null }): string;
  /**
   * Deletes the board with its columns, cards, labels, comments and drafts, and forgets its view
   * preferences. A board the user may not manage stays (its session says it is read-only).
   */
  delete(boardId: string): Promise<void>;
}

/** The account source over the workspace. */
export function accountSourceOf(workspace: Workspace): AccountSource {
  const state = () => workspace.store.getState();
  return {
    subscribe: (listener) => workspace.store.subscribe(listener),
    lists: () => selectLists(state()),
    tasks: () => selectListTasks(state()),
    listSource: (id) => workspace.listSession(id),
    task: (id, uid) => workspace.task(id, uid),
    moveTask: async (from, uid, to) => workspace.moveTask(from, uid, to),
    createList: (input) => workspace.createList(input),
    updateList: (id, patch) => workspace.updateList(id, patch),
    reorderLists: (ids) => workspace.reorderLists(ids),
    deleteList: (id) => workspace.deleteList(id),
    editTag: async (from, to) => workspace.editTag(from, to),
    dispatch: (id, action) => workspace.listSession(id).dispatch(action),
  };
}

/** The boards source over the workspace. */
export function boardsSourceOf(workspace: Workspace): BoardsSource {
  return {
    boards: () => selectBoards(workspace.store.getState()),
    session: (id) => workspace.boardSession(id),
    create: (input) => workspace.createBoard(input),
    async delete(id) {
      const row = workspace.store.getState().tables.boards.get(id);
      if (!row || row.sync?.deleted) return;
      if (!row.data.canManage) return workspace.boardSession(id).deleteBoard();
      await workspace.deleteBoard(id);
    },
  };
}
