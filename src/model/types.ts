/**
 * Task data model. Shaped after a CalDAV VTODO so the real app can map it 1:1:
 *
 *   uid          -> UID
 *   parentUid    -> RELATED-TO;RELTYPE=PARENT:<uid>
 *   title        -> SUMMARY
 *   notes        -> DESCRIPTION
 *   completed    -> STATUS:COMPLETED (vs NEEDS-ACTION)
 *   completedAt  -> COMPLETED (ISO 8601 UTC)
 *   due          -> DUE (ISO 8601 date or date-time)
 *   priority     -> PRIORITY (0 = undefined, 1..4 high, 5 medium, 6..9 low)
 *   sortOrder    -> X-APPLE-SORT-ORDER (integer, ascending within one parent)
 *
 * No UI imports are allowed anywhere in src/model/.
 */
export interface Task {
  uid: string;
  parentUid?: string;
  title: string;
  notes?: string;
  completed: boolean;
  completedAt?: string;
  due?: string;
  priority: number;
  sortOrder: number;
}

/** All tasks of one list, keyed by uid. Treated as immutable. */
export type TaskMap = Readonly<Record<string, Task>>;

/** One row of the flattened, visible tree that the list renders. */
export interface VisibleRow {
  uid: string;
  /** 0 for top-level tasks. */
  depth: number;
  /** True if the task has at least one child that would be visible when expanded. */
  hasChildren: boolean;
  /** True if the task is collapsed (only meaningful when hasChildren). */
  isCollapsed: boolean;
  task: Task;
}

export interface FlattenOptions {
  /** uids whose children are hidden. */
  collapsed: ReadonlySet<string>;
  /** When false, completed tasks and their whole subtree are hidden. */
  showCompleted: boolean;
  /** Completed tasks that stay visible anyway (Reminders keeps a just-completed row briefly). */
  keepVisible?: ReadonlySet<string>;
}

export type DropMode = 'sameParent' | 'reparent';

/** iCalendar PRIORITY used as the "flag" in this spike (Nextcloud Tasks shows it as a star). */
export const PRIORITY_NONE = 0;
export const PRIORITY_HIGH = 1;

/** Gap between consecutive sortOrder values when (re)numbering siblings. */
export const SORT_ORDER_STEP = 1024;
