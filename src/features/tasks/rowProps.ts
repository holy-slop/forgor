import type { Task, VisibleRow } from '../../model';
import { formatDue } from '../../ui/dateFormat';
import type { RowActions } from './useRowActions';

/** Leading indent per nesting level. */
export const INDENT = 30;

export interface TaskRowProps {
  row: VisibleRow;
  listName?: string;
  titleAction?: { label: string; onPress: () => void };
  collapsedCount?: number;
  selected?: boolean;
  onSelect?: (uid: string) => void;
  isEditing: boolean;
  /** A visible sibling sits above this row, so swipe "Indent" can nest it there. */
  canIndent: boolean;
  actions: RowActions;
  /** Opens the details sheet; the ⓘ shows on the row being edited, like Reminders. */
  onInfo?: (uid: string) => void;
  /** The task waits on an unresolved conflict (`isHeld`): a warning symbol in the trailing area. */
  held?: boolean;
  /**
   * iOS: the day it is and whether the task is overdue. The row reads the clock itself; these only make it
   * render again when its due text or colour is out of date.
   */
  today?: string;
  overdue?: boolean;
}

/** Text pieces of the metadata line; tags are shown as pills instead. */
export function rowMetadata(_task: Task, count?: number): string[] {
  return count ? [count + ' subtask' + (count === 1 ? '' : 's')] : [];
}

/** What a screen reader says after a row's title. */
export function spokenDetails(task: Task, count?: number): string {
  return [task.notes, task.due && formatDue(task.due), task.recurrence && 'Repeats', ...task.tags.map(t => '#' + t), ...rowMetadata(task, count)]
    .filter(Boolean).join(', ');
}
