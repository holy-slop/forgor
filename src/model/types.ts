/**
 * Task data model. Shaped after a CalDAV VTODO so the codec (vtodo.ts) can map it 1:1:
 *
 *   uid          -> UID
 *   parentUid    -> RELATED-TO;RELTYPE=PARENT:<uid>
 *   title        -> SUMMARY
 *   notes        -> DESCRIPTION
 *   completed    -> STATUS:COMPLETED (vs NEEDS-ACTION)
 *   completedAt  -> COMPLETED (ISO 8601 UTC)
 *   due          -> DUE (ISO 8601 date or date-time)
 *   sortOrder    -> X-APPLE-SORT-ORDER (integer, ascending within one parent)
 *
 * There is no flag and no priority (product decision): the codec never reads or writes PRIORITY,
 * so a value set by another client survives every write untouched.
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
  start?: string;
  tags: string[];
  url?: string;
  recurrence?: Recurrence;
  createdAt?: string;
  modifiedAt?: string;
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

/** Gap between consecutive sortOrder values when (re)numbering siblings. */
export const SORT_ORDER_STEP = 1024;

export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';

/** Preserve the original RRULE value until edited. Unsupported rules display as Custom. */
export type Recurrence =
  | { kind: 'custom'; raw: string }
  | ({
      kind: 'structured';
      raw?: string;
      interval: number;
      end: { kind: 'never' } | { kind: 'onDate'; date: string } | { kind: 'after'; count: number };
    } & (
      | { frequency: 'weekly'; weekdays?: Weekday[] }
      | { frequency: 'daily' | 'monthly' | 'yearly' }
    ));
