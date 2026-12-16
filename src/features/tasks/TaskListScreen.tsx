import { List, Toolbar, ZStack } from '@expo/ui/swift-ui';
import {
  disabled,
  listStyle,
  navigationTitle,
  refreshable,
  scrollDismissesKeyboard,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import type { TaskListController } from '../../data/taskListController';
import { applyFlatMove, flattenVisible, indentTargets, type VisibleRow } from '../../model';
import { AddBubble } from '../../ui/components/AddBubble';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { DEFAULT_LIST_COLOR } from '../../ui/theme';
import { TaskDetailsSheet, type DetailsEnv, type DetailsTarget } from './details/TaskDetailsSheet';
import { syncStatus, TaskListToolbar } from './TaskListToolbar';
import { TaskRow } from './TaskRow';
import { useKeyboardHandoff } from './useKeyboardHandoff';
import { useLingeringCompletion } from './useLingeringCompletion';
import { useRowActions } from './useRowActions';

const keyExtractor = (row: VisibleRow) => row.uid;

/** One task list: heading row, nested rows, + bubble, More menu, sync line. */
export function TaskListScreen({
  controller,
  title,
  color,
  details,
}: {
  controller: TaskListController;
  title: string;
  /** The list's colour (CalDAV calendar-color): heading, + button, completed circles. */
  color?: string;
  /** The account store (and local metadata) for the task details sheet; without it there is no ⓘ. */
  details?: DetailsEnv;
}) {
  const accent = color || DEFAULT_LIST_COLOR;
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const state = snap.ui;
  const readOnly = snap.readOnly || snap.reserved;
  const dispatch = controller.dispatch;

  useEffect(() => {
    controller.refresh().catch(() => {});
  }, [controller]);

  const [lingering, linger] = useLingeringCompletion();
  const rows = useMemo(
    () =>
      flattenVisible(state.tasks, {
        collapsed: state.collapsed,
        showCompleted: state.showCompleted,
        keepVisible: lingering,
      }),
    [state.tasks, state.collapsed, state.showCompleted, lingering]
  );

  // Latest state/rows for event handlers, so handlers (and the memoised rows) stay stable.
  const latest = useRef({ state, rows });
  useLayoutEffect(() => {
    latest.current = { state, rows };
  }, [state, rows]);

  const { drafts, retiringUid, editing } = useKeyboardHandoff(controller, latest);
  const actions = useRowActions({ controller, latest, editing, drafts, linger, readOnly, accent });
  const { titleInBar, onHeadingGeometry } = useTitleInBar();
  const indentable = useMemo(() => indentTargets(rows), [rows]);

  const [detailsTarget, setDetailsTarget] = useState<DetailsTarget | null>(null);
  const openDetails = useMemo(
    () =>
      details
        ? async (uid: string) => {
            const { state } = latest.current;
            const typed = drafts.get(uid) ?? state.tasks[uid]?.title ?? '';
            // A blank draft row is removed when its field loses focus: nothing to show.
            if (!snap.readOnly && !typed.trim()) return;
            // End the row edit first (commits the typed title), so the list's field does not keep
            // the keyboard up under the sheet.
            if (!(await editing.suspend())) return;
            setDetailsTarget({ listUrl: controller.listUrl, uid });
          }
        : undefined,
    [details, controller, drafts, editing, snap.readOnly]
  );

  const renderRow = useCallback(
    ({ item }: { item: VisibleRow }) => (
      <TaskRow
        row={item}
        isEditing={!readOnly && !detailsTarget && (item.uid === state.editingUid || item.uid === retiringUid)}
        canIndent={indentable.has(item.uid)}
        actions={actions}
        onInfo={openDetails}
      />
    ),
    [state.editingUid, retiringUid, actions, indentable, openDetails, detailsTarget, readOnly]
  );

  // Drag reorder. SwiftUI reports only the gap between two rows; the 'reparent' rule maps it to a
  // parent (a drop between a task and its first subtask nests it there; next to a top-level task
  // it outdents). See applyFlatMove in CONTRACT.md.
  const onMove = useCallback(
    (sourceIndices: number[], destination: number) => {
      const { state, rows } = latest.current;
      dispatch({ type: 'setTasks', tasks: applyFlatMove(state.tasks, rows, sourceIndices[0], destination, 'reparent') });
    },
    [dispatch]
  );

  const onDelete = useCallback(
    (indices: number[]) => {
      for (const i of indices) {
        const row = latest.current.rows[i];
        if (row) dispatch({ type: 'delete', uid: row.uid });
      }
    },
    [dispatch]
  );

  return (
    // The heading is the list's first row (left-aligned, in view on open, scrolls with the
    // content), like Reminders. The bar shows the title only once that row has scrolled away.
    <Toolbar modifiers={[navigationTitle(titleInBar ? title : ''), toolbarTitleDisplayMode('inline')]}>
      <ZStack alignment="bottomTrailing">
        <List
          testID="task-list"
          modifiers={[
            disabled(!!detailsTarget || snap.reserved),
            listStyle('plain'),
            scrollDismissesKeyboard('interactively'),
            refreshable(async () => {
              await controller.flush();
              await controller.refresh().catch(() => {});
            }),
          ]}>
          <ListHeading title={title} color={accent} onGeometry={onHeadingGeometry} />
          <List.ForEach
            data={rows}
            keyExtractor={keyExtractor}
            estimatedItemSize={30}
            onMove={readOnly ? undefined : onMove}
            onDelete={readOnly ? undefined : onDelete}>
            {renderRow}
          </List.ForEach>
        </List>
        <NoticeAlert
          title={snap.error ? 'Could not sync' : 'Note'}
          message={snap.error ?? snap.notice}
          onDismiss={() => controller.clearNotice()}
        />
        {details ? (
          <TaskDetailsSheet
            env={details}
            target={detailsTarget}
            onClose={() => { editing.resume(); setDetailsTarget(null); }}
          />
        ) : null}
        {readOnly || detailsTarget ? null : (
          // Reminders' + button: adds an empty row at the end and starts editing it.
          <AddBubble
            color={accent}
            label="New Reminder"
            testID="add-task"
            onPress={() => {
              if (editing.blocked()) return;
              editing.handOffToNewRow();
              dispatch({ type: 'addAtEnd' });
            }}
          />
        )}
      </ZStack>
      <TaskListToolbar
        showCompleted={state.showCompleted}
        onShowCompletedChange={(value) => dispatch({ type: 'setShowCompleted', value })}
        onRefresh={() => {
          controller.refresh().catch(() => {});
        }}
        status={syncStatus(snap)}
      />
    </Toolbar>
  );
}
