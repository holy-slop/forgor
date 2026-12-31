import { fillMaxSize, testID } from '@expo/ui/jetpack-compose/modifiers';
import { useMemo, type ReactElement } from 'react';

import { ReorderableList } from '../../../../modules/forgor-compose';
import { applyFlatMove, type VisibleRow } from '../../../model';
import { useHeld } from '../../conflicts/useHeldItems';
import type { ListRow } from '../listLogic';
import { rowsAround } from '../rowsAround';
import { TaskRow } from '../TaskRow';
import type { RowActions } from '../useRowActions';
import type { ListRowsProps } from './rowsProps';
import { useRevealed } from './useRevealed';
import { useStableCalls } from './useStableCalls';

/** The rows around the reminders. No uid looks like that. */
type Item = ListRow | 'forgor:heading' | 'forgor:end';

const keyOf = (item: Item) => typeof item === 'string' ? item : item.uid;
const sectionOf = (item: Item) => typeof item === 'string' ? undefined : 'tasks';

/**
 * The whole list of a list screen: the heading, one `TaskRow` per displayed row, with drag to reorder, and
 * what comes after them. Unlike on iOS it is the scrolling list itself.
 */
export function ListRowsSection({
  controller, shown, rows, targets, editable, reorderable, editingUid, actions, onInfo, selection, onSelect,
  heading, end, bottomInset, onFirstRowVisibleChange,
}: ListRowsProps & {
  /** All the list's rows, of which `shown` may be a search's result. */
  rows: VisibleRow[];
  /** Rows can be dragged: manual sort and no search. A move between filtered rows would land among hidden siblings. */
  reorderable: boolean;
  heading: ReactElement;
  end: ReactElement;
  /** Kept free below the last row, and below a row scrolled into view, for the + button. */
  bottomInset: number;
  onFirstRowVisibleChange(visible: boolean): void;
}) {
  const held = useHeld();
  const uid = editable ? editingUid : undefined;
  const { list, onType, onUserScroll } = useRevealed(uid);
  const calls = useStableCalls({ ...actions, onInfo, onSelect });
  const { accent, readOnly, drafts } = actions;
  const rowActions = useMemo((): RowActions => ({ ...calls, accent, readOnly, drafts }), [calls, accent, readOnly, drafts]);
  const data = useMemo((): Item[] => ['forgor:heading', ...shown, 'forgor:end'], [shown]);
  const around = uid === undefined ? undefined : rowsAround(rows, controller.getSnapshot().ui, 'subtasks');
  return (
    <ReorderableList
      ref={list}
      data={data}
      keyExtractor={keyOf}
      sectionOf={sectionOf}
      editing={uid}
      estimatedItemSize={48}
      contentPadding={{ bottom: bottomInset }}
      onFirstRowVisibleChange={onFirstRowVisibleChange}
      onUserScroll={onUserScroll}
      modifiers={[testID('task-list'), fillMaxSize()]}
      onMove={editable && reorderable ? (from, to) => {
        const { tasks } = controller.getSnapshot().ui;
        // One off for the heading.
        const moved = applyFlatMove(tasks, rows, from - 1, to - 1, 'reparent');
        if (moved !== tasks) controller.dispatch({ type: 'setTasks', tasks: moved });
      } : undefined}
      renderItem={item => item === 'forgor:heading' ? heading : item === 'forgor:end' ? end : (
        <TaskRow
          row={item}
          isEditing={item.uid === uid}
          around={item.uid === uid ? around : undefined}
          onType={onType}
          canIndent={targets.has(item.uid)}
          actions={rowActions}
          onInfo={calls.onInfo}
          collapsedCount={item.collapsedCount}
          held={held.task(controller.listId, item.uid)}
          selected={selection?.has(item.uid)}
          onSelect={selection ? calls.onSelect : undefined}
        />
      )}
    />
  );
}
