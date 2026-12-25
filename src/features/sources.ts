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
 * The account-wide reads and moves the task screens need. Root builds it over the old account
 * store until the workspace takes over. `lists()` and `tasks()` keep their identity while
 * nothing changed (they are `useSyncExternalStore` snapshots). `moveTask` rejects with display
 * text when the move did not complete.
 */
export interface AccountSource {
  subscribe(listener: () => void): () => void;
  lists(): readonly TaskListInfo[];
  tasks(): readonly ListTask[];
  listSource(listUrl: string): ListSource;
  task(listUrl: string, uid: string): Task | undefined;
  moveTask(fromListUrl: string, uid: string, toListUrl: string): Promise<MoveOutcome>;
}
