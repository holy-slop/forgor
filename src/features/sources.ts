import type { TaskListInfo } from '../data/caldav';
import type { ListTask, Task } from '../model';
import type { Action, State } from '../model/reducer';

/**
 * What a task-list screen, its hooks and the details sheet read and change one list through.
 * `ListSession` (the local store) and, until Root moves to the workspace, `TaskListController`
 * both satisfy it. `listUrl` holds the list's id on the store.
 */
export interface ListSource {
  readonly listUrl: string;
  subscribe(listener: () => void): () => void;
  getSnapshot(): {
    ui: State;
    readOnly: boolean;
    notice?: string;
    noticeId?: number;
    refusedEdit?: Extract<Action, { title: string }>;
  };
  dispatch(action: Action): boolean;
  clearNotice(id?: number): void;
  note(message: string): void;
  deleteTasks(uids: readonly string[], reason: 'user' | 'clear'): boolean;
}

/** The task's uid in the list it moved to (a colliding uid is reminted there). */
export interface MoveOutcome {
  uid: string;
}

/**
 * The account-wide reads and changes the task screens, Home and smart results need. Root builds
 * it over the old account store until the workspace takes over. `lists()` and `tasks()` keep their
 * identity while nothing changed (they are `useSyncExternalStore` snapshots). `moveTask` rejects
 * with display text when the move did not complete. List ids never change.
 */
export interface AccountSource {
  subscribe(listener: () => void): () => void;
  lists(): readonly TaskListInfo[];
  tasks(): readonly ListTask[];
  listSource(listUrl: string): ListSource;
  task(listUrl: string, uid: string): Task | undefined;
  moveTask(fromListUrl: string, uid: string, toListUrl: string): Promise<MoveOutcome>;
  /** Creates a list (last in order); returns its id. */
  createList(input: { name: string; color: string; icon?: string }): string;
  /** Changes only the fields given. */
  updateList(listUrl: string, patch: Partial<{ displayName: string; color: string; icon: string; order: number }>): void;
  /** Gives the lists these orders: 0, 1, 2, … in the order given. */
  reorderLists(listUrls: readonly string[]): void;
  /** Deletes the list with its tasks, its device settings and its group membership. */
  deleteList(listUrl: string): Promise<void>;
  /**
   * Renames (`to`) or removes (`null`) a tag on every reminder of the writable lists, and in the
   * recent tags (the workspace also renames the manageable boards' labels). `to` is already
   * cleaned (`tagRenameTarget`). Resolves with how many changed.
   */
  editTag(from: string, to: string | null): Promise<{ changed: number }>;
  /** One list's action (the list's `ListSource.dispatch`). */
  dispatch(listUrl: string, action: Action): boolean;
}
