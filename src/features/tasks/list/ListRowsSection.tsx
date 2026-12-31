import { DragRows } from '../../../../modules/native-drag';
import { isOverdue, localDayOf, type VisibleRow } from '../../../model';
import { useHeld } from '../../conflicts/useHeldItems';
import type { ListSource } from '../../sources';
import type { ListRow } from '../listLogic';
import { TaskRow } from '../TaskRow';
import type { RowActions } from '../useRowActions';

const keyExtractor = (row: VisibleRow) => row.uid;
const depth = (row: VisibleRow) => row.depth;

/**
 * The reminders of a list screen: one draggable `TaskRow` per displayed row (the screen's `List` has the
 * `dragContainer`). Every row is mounted, not only those near the screen, so `TaskRow` must skip the unchanged ones.
 */
export function ListRowsSection({
  controller,
  shown,
  targets,
  editable,
  editingUid,
  retiringUid,
  actions,
  onInfo,
  selection,
  onSelect,
}: {
  controller: ListSource;
  /** The displayed rows (while searching, the result). */
  shown: ListRow[];
  targets: Map<string, string>;
  /** Rows can be edited and swiped away. */
  editable: boolean;
  editingUid?: string;
  retiringUid?: string;
  actions: RowActions;
  onInfo: (uid: string) => void;
  selection?: ReadonlySet<string>;
  onSelect: (uid: string) => void;
}) {
  const held = useHeld();
  const now = new Date();
  const today = localDayOf(now);
  return (
    <DragRows collection="list" data={shown} keyExtractor={keyExtractor} depth={depth}>
      {({ item }) => (
        <TaskRow
          row={item}
          isEditing={editable && (item.uid === editingUid || item.uid === retiringUid)}
          canIndent={targets.has(item.uid)}
          actions={actions}
          onInfo={onInfo}
          collapsedCount={item.collapsedCount}
          held={held.task(controller.listId, item.uid)}
          today={today}
          overdue={!item.task.completed && !!item.task.due && isOverdue(item.task.due, now)}
          selected={selection?.has(item.uid)}
          onSelect={selection ? onSelect : undefined}
        />
      )}
    </DragRows>
  );
}
