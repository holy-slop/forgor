import type { DragMove } from '../../../../modules/native-drag';
import { moveTask, type VisibleRow } from '../../../model';
import type { ListSource } from '../../sources';

/** Applies a drop (or Move Up, Move Down) on the list's `rows` as drawn. A collapsed new parent expands, as with Indent. */
export function dropTask(source: ListSource, rows: readonly VisibleRow[], { id, parent, before }: DragMove): void {
  const { tasks: current, collapsed } = source.getSnapshot().ui;
  const tasks = moveTask(current, rows, id, parent, before);
  if (tasks === current || !source.dispatch({ type: 'setTasks', tasks })) return;
  if (parent !== undefined && collapsed.has(parent)) source.dispatch({ type: 'toggleCollapsed', uid: parent });
}
