import { List } from '@expo/ui/swift-ui';
import { applyFlatMove, type VisibleRow } from '../../../model';
import { useHeld } from '../../conflicts/useHeldItems';
import type { ListSource } from '../../sources';
import type { ListRow } from '../listLogic';
import { TaskRow } from '../TaskRow';
import type { RowActions } from '../useRowActions';

const keyExtractor = (row: VisibleRow) => row.uid;

/** The reminders of a list screen: one `TaskRow` per displayed row, with drag to reorder and swipe to delete. */
export function ListRowsSection({
  controller,
  shown,
  rows,
  targets,
  editable,
  reorderable,
  editingUid,
  retiringUid,
  actions,
  onInfo,
  selection,
  onSelect,
}: {
  controller: ListSource;
  /** The displayed rows (the search result, or all of `rows`). */
  shown: ListRow[];
  rows: VisibleRow[];
  targets: Map<string, string>;
  /** Rows can be edited and swiped away. */
  editable: boolean;
  /** Rows can be dragged: manual sort and no search. A move between filtered rows would land among hidden siblings. */
  reorderable: boolean;
  editingUid?: string;
  retiringUid?: string;
  actions: RowActions;
  onInfo: (uid: string) => void;
  selection?: ReadonlySet<string>;
  onSelect: (uid: string) => void;
}) {
  const held = useHeld();
  return (
    <List.ForEach
      data={shown}
      keyExtractor={keyExtractor}
      estimatedItemSize={50}
      onMove={
        editable && reorderable
          ? ([i], destination) => {
              const current = controller.getSnapshot().ui.tasks;
              const tasks = applyFlatMove(current, rows, i, destination, 'reparent');
              if (tasks !== current) controller.dispatch({ type: 'setTasks', tasks });
            }
          : undefined
      }
      onDelete={
        editable
          ? (indices) => {
              for (const i of indices) if (shown[i]) actions.remove(shown[i].uid);
            }
          : undefined
      }
    >
      {({ item }) => (
        <TaskRow
          row={item}
          isEditing={editable && (item.uid === editingUid || item.uid === retiringUid)}
          canIndent={targets.has(item.uid)}
          actions={actions}
          onInfo={onInfo}
          collapsedCount={item.collapsedCount}
          held={held.task(controller.listId, item.uid)}
          selected={selection?.has(item.uid)}
          onSelect={selection ? onSelect : undefined}
        />
      )}
    </List.ForEach>
  );
}
