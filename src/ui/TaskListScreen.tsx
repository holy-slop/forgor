import {
  Alert,
  Button,
  Image,
  List,
  Menu,
  Text,
  Toggle,
  Toolbar,
  ToolbarItem,
  ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits,
  accessibilityLabel,
  buttonBorderShape,
  buttonStyle,
  environment,
  font,
  foregroundStyle,
  frame,
  listRowInsets,
  listRowSeparator,
  listRowSeparatorTint,
  listStyle,
  navigationTitle,
  onGeometryChange,
  padding,
  refreshable,
  scrollDismissesKeyboard,
  tint,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { TaskListController } from '../data/taskListController';
import { applyFlatMove, flattenVisible, indentTargets, reparent, type VisibleRow } from '../model';
import { ACCENT, ROW_SIDE_INSET, type RowActions, TaskRow } from './TaskRow';


type DropMode = 'sameParent' | 'reparent';

const keyExtractor = (row: VisibleRow) => row.uid;

/**
 * Geometry handler for the heading row: reports whether it has scrolled up past where it rests
 * (its first reported position, just below the bar).
 */
function headingTracker(onChange: (scrolledAway: boolean) => void) {
  let restY: number | undefined;
  return (frame: { y: number; height: number }) => {
    if (restY === undefined) restY = frame.y;
    onChange(frame.y + frame.height < restY);
  };
}

export function TaskListScreen({
  controller,
  title,
  color,
}: {
  controller: TaskListController;
  title: string;
  /** The list's colour (CalDAV calendar-color): heading, + button, completed circles. */
  color?: string;
}) {
  const accent = color || ACCENT;
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const state = snap.ui;
  const dispatch = controller.dispatch;

  const [editMode, setEditMode] = useState(false);
  const [dropMode, setDropMode] = useState<DropMode>('reparent');

  useEffect(() => {
    controller.refresh().catch(() => {});
  }, [controller]);


  // Completed while "show completed" is off: stay visible briefly, like Reminders.
  const [lingering, setLingering] = useState<ReadonlySet<string>>(new Set());
  // After Return, the previous row keeps its (focused) TextField mounted until the new row's
  // field reports focus, so first responder moves field-to-field and the keyboard stays up.
  const [drafts] = useState(() => new Map<string, string>());

  // Leaving the list ends editing: the typed text is kept (a blank row goes), and the list
  // does not reopen with a row in edit mode (the controller outlives this screen).
  useEffect(
    () => () => {
      const { editingUid, tasks } = controller.getSnapshot().ui;
      if (!editingUid) return;
      const draft = drafts.get(editingUid);
      drafts.delete(editingUid);
      controller.dispatch({ type: 'blurEdit', uid: editingUid, title: draft ?? tasks[editingUid]?.title ?? '' });
    },
    [controller, drafts]
  );
  const [retiringUid, setRetiringUid] = useState<string | undefined>();
  useEffect(() => {
    if (!retiringUid) return;
    const id = setTimeout(() => {
      const draft = drafts.get(retiringUid);
      if (draft !== undefined) {
        drafts.delete(retiringUid);
        dispatch({ type: 'blurEdit', uid: retiringUid, title: draft });
      }
      setRetiringUid(undefined);
    }, 800);
    return () => clearTimeout(id);
  }, [retiringUid, drafts, dispatch]);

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
  /** Title in the bar once the heading row has scrolled up under it. */
  const [titleInBar, setTitleInBar] = useState(false);
  const [onHeadingGeometry] = useState(() => headingTracker(setTitleInBar));
  /** Row emptied with Backspace, deleted when the row above reports focus. */
  const removingRef = useRef<string | undefined>(undefined);
  const stateRef = useRef(state);
  const rowsRef = useRef(rows);
  useLayoutEffect(() => {
    stateRef.current = state;
    rowsRef.current = rows;
  }, [state, rows]);

  const readOnly = snap.readOnly;

  const actions: RowActions = useMemo(
    () => ({
      drafts,
      readOnly,
      accent,
      toggleCompleted(uid, completed) {
        dispatch({ type: 'setCompleted', uid, completed, nowIso: new Date().toISOString() });
        if (completed && !stateRef.current.showCompleted && controller.getSnapshot().ui.tasks[uid]?.completed) {
          setLingering((s) => new Set(s).add(uid));
          setTimeout(() => {
            setLingering((s) => {
              const next = new Set(s);
              next.delete(uid);
              return next;
            });
          }, 1500);
        }
      },
      toggleFlag: (uid) => dispatch({ type: 'toggleFlag', uid }),
      toggleCollapsed: (uid) => dispatch({ type: 'toggleCollapsed', uid }),
      remove: (uid) => dispatch({ type: 'delete', uid }),
      startEditing(uid) {
        const prev = stateRef.current.editingUid;
        if (prev && prev !== uid) setRetiringUid(prev);
        dispatch({ type: 'startEditing', uid });
      },
      nestMode: false,
      contextMenu: false,
      cursorAtEnd: true,
      nest(dragged, target) {
        const tasks = reparent(stateRef.current.tasks, dragged, target, Number.MAX_SAFE_INTEGER);
        if (tasks !== stateRef.current.tasks) dispatch({ type: 'setTasks', tasks });
      },
      indent(uid) {
        // Under the nearest *visible* sibling above (the model's indent would pick a hidden
        // completed one and the row would vanish); last among its subtasks, like Reminders.
        const target = indentTargets(rowsRef.current).get(uid);
        if (!target) return;
        const tasks = reparent(stateRef.current.tasks, uid, target, Number.MAX_SAFE_INTEGER);
        if (tasks === stateRef.current.tasks) return;
        dispatch({ type: 'setTasks', tasks });
        if (stateRef.current.collapsed.has(target)) dispatch({ type: 'toggleCollapsed', uid: target });
      },
      outdent: (uid) => dispatch({ type: 'outdent', uid }),
      submitTitle(uid, title) {
        drafts.delete(uid);
        if (title.trim() !== '') setRetiringUid(uid);
        dispatch({ type: 'submitEdit', uid, title });
      },
      blurTitle(uid, title) {
        drafts.delete(uid);
        setRetiringUid((r) => (r === uid ? undefined : r));
        dispatch({ type: 'blurEdit', uid, title });
      },
      focusTitle(uid) {
        setRetiringUid((r) => (r !== undefined && r !== uid ? undefined : r));
        // A row emptied with Backspace goes once the row above holds the keyboard.
        const removing = removingRef.current;
        if (removing && removing !== uid) {
          removingRef.current = undefined;
          drafts.delete(removing);
          dispatch({ type: 'blurEdit', uid: removing, title: '' }); // a blank title deletes the row
        }
      },
      backspaceEmpty(uid) {
        // Like Reminders: the empty row goes, the cursor moves to the end of the row above.
        // Same hand-off as Return: this (empty) field stays mounted and focused until the row
        // above takes focus, so first responder moves directly and the keyboard does not dip.
        const rows = rowsRef.current;
        const i = rows.findIndex((r) => r.uid === uid);
        const previous = i > 0 ? rows[i - 1].uid : undefined;
        if (!previous) {
          drafts.delete(uid);
          dispatch({ type: 'blurEdit', uid, title: '' });
          return;
        }
        removingRef.current = uid;
        drafts.set(uid, ''); // the retiring timer's fallback deletes it too
        setRetiringUid(uid);
        dispatch({ type: 'startEditing', uid: previous });
      },
    }),
    [dispatch, drafts, readOnly, controller, accent]
  );

  const indentable = useMemo(() => indentTargets(rows), [rows]);

  const renderRow = useCallback(
    ({ item }: { item: VisibleRow }) => (
      <TaskRow
        row={item}
        isEditing={item.uid === state.editingUid || item.uid === retiringUid}
        canIndent={indentable.has(item.uid)}
        actions={actions}
      />
    ),
    [state.editingUid, retiringUid, actions, indentable]
  );

  const onMove = useCallback(
    (sourceIndices: number[], destination: number) => {
      const tasks = applyFlatMove(
        stateRef.current.tasks,
        rowsRef.current,
        sourceIndices[0],
        destination,
        dropMode
      );
      dispatch({ type: 'setTasks', tasks });
    },
    [dispatch, dropMode]
  );

  const onDelete = useCallback(
    (indices: number[]) => {
      for (const i of indices) {
        const row = rowsRef.current[i];
        if (row) dispatch({ type: 'delete', uid: row.uid });
      }
    },
    [dispatch]
  );

  const status = snap.loading
    ? 'Loading…'
    : snap.pending > 0
      ? `Saving ${snap.pending}…`
      : readOnly
        ? 'Read-only'
        : `${Object.values(state.tasks).filter((t) => t.title.trim() !== '').length} tasks · saved`; // drafts don't count
  const message = snap.error ?? snap.notice;

  return (
    // The heading is the list's first row (left-aligned, in view on open, scrolls with the
    // content), like Reminders. The bar shows the title only once that row has scrolled away.
    <Toolbar modifiers={[navigationTitle(titleInBar ? title : ''), toolbarTitleDisplayMode('inline')]}>
      <ZStack alignment="bottomTrailing">
        <List
          testID="task-list"
          modifiers={[
            listStyle('plain'),
            scrollDismissesKeyboard('interactively'),
            environment('editMode', editMode ? 'active' : 'inactive'),
            refreshable(async () => {
              await controller.flush();
              await controller.refresh().catch(() => {});
            }),
          ]}>
          <Text
            testID="list-heading"
            modifiers={[
              font({ textStyle: 'largeTitle', weight: 'bold' }),
              foregroundStyle(accent),
              // Same chrome as the task rows: no separator lines, same side inset.
              listRowSeparator('hidden'),
              listRowSeparatorTint('clear'),
              listRowInsets({ top: 8, bottom: 8, leading: ROW_SIDE_INSET, trailing: ROW_SIDE_INSET }),
              accessibilityAddTraits(['isHeader']),
              onGeometryChange(onHeadingGeometry),
            ]}>
            {title}
          </Text>
          <List.ForEach
            data={rows}
            keyExtractor={keyExtractor}
            estimatedItemSize={30}
            onMove={readOnly ? undefined : onMove}
            onDelete={readOnly ? undefined : onDelete}>
            {renderRow}
          </List.ForEach>
        </List>
        <Alert
          title={snap.error ? 'Could not sync' : 'Note'}
          isPresented={message !== undefined}
          onIsPresentedChange={(shown) => {
            if (!shown) controller.clearNotice();
          }}>
          {/* Anchor only. The Alert must not wrap the List: a List nested in it loses the large title. */}
          <Alert.Trigger>
            <Text>{''}</Text>
          </Alert.Trigger>
          <Alert.Message>
            <Text>{message ?? ''}</Text>
          </Alert.Message>
          <Alert.Actions>
            <Button label="OK" onPress={() => controller.clearNotice()} />
          </Alert.Actions>
        </Alert>
        {readOnly ? null : (
          // Reminders' + button: adds an empty row at the end and starts editing it.
          <Button
            testID="add-task"
            onPress={() => {
              // Hand-off like Return: the row being edited keeps the keyboard until the new
              // row's field takes it, instead of the keyboard dipping in between.
              const editing = stateRef.current.editingUid;
              if (editing) setRetiringUid(editing);
              dispatch({ type: 'addAtEnd' });
            }}
            modifiers={[
              buttonStyle('glassProminent'),
              buttonBorderShape('circle'),
              tint(accent),
              accessibilityLabel('New Reminder'),
              padding({ trailing: 20, bottom: 12 }),
            ]}>
            <Image systemName="plus" size={24} color="white" modifiers={[frame({ width: 40, height: 40 })]} />
          </Button>
        )}
      </ZStack>
      <Toolbar.Content>
        <ToolbarItem placement="topBarTrailing">
          <Menu label="More" systemImage="ellipsis" testID="more-menu">
            <Toggle
              label="Show Completed"
              systemImage="checkmark.circle"
              isOn={state.showCompleted}
              onIsOnChange={(value) => dispatch({ type: 'setShowCompleted', value })}
            />
            <Toggle
              label="Drop Can Reparent"
              systemImage="arrow.turn.down.right"
              isOn={dropMode === 'reparent'}
              onIsOnChange={(v) => setDropMode(v ? 'reparent' : 'sameParent')}
            />
            <Toggle
              label="Edit Mode (reorder handles)"
              systemImage="arrow.up.arrow.down"
              isOn={editMode}
              onIsOnChange={setEditMode}
            />
            <Button
              label="Refresh"
              systemImage="arrow.clockwise"
              onPress={() => {
                controller.refresh().catch(() => {});
              }}
            />
          </Menu>
        </ToolbarItem>
        {editMode ? (
          <ToolbarItem placement="topBarTrailing">
            <Button label="Done" onPress={() => setEditMode(false)} testID="edit-done" />
          </ToolbarItem>
        ) : null}
        <ToolbarItem placement="bottomBar">
          <Text
            testID="sync-status"
            modifiers={[font({ size: 13 }), foregroundStyle({ type: 'hierarchical', style: 'secondary' })]}>
            {status}
          </Text>
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  );
}

export { ACCENT };
