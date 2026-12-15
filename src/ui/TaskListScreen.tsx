import {
  Alert,
  Button,
  Label,
  List,
  Menu,
  Text,
  Toggle,
  Toolbar,
  ToolbarItem,
} from '@expo/ui/swift-ui';
import {
  buttonStyle,
  contentShape,
  environment,
  font,
  foregroundStyle,
  frame,
  listStyle,
  navigationTitle,
  refreshable,
  scrollDismissesKeyboard,
  shapes,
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
import { applyFlatMove, flattenVisible, reparent, type VisibleRow } from '../model';
import { ACCENT, type RowActions, TaskRow } from './TaskRow';

type DropMode = 'sameParent' | 'reparent';

const keyExtractor = (row: VisibleRow) => row.uid;

/**
 * The Spike 1 Reminders-style list, now backed by a CalDAV task list through
 * TaskListController (load, create, rename, complete, delete, indent/outdent, reorder).
 * Interaction code (Return hand-off, lingering completed rows, drag mapping) is unchanged.
 */
export function TaskListScreen({ controller, title }: { controller: TaskListController; title: string }) {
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
      indent: (uid) => dispatch({ type: 'indent', uid }),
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
      },
    }),
    [dispatch, drafts, readOnly, controller]
  );

  const renderRow = useCallback(
    ({ item }: { item: VisibleRow }) => (
      <TaskRow
        row={item}
        isEditing={item.uid === state.editingUid || item.uid === retiringUid}
        actions={actions}
      />
    ),
    [state.editingUid, retiringUid, actions]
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
    <Toolbar modifiers={[navigationTitle(title)]}>
      <Alert
        title={snap.error ? 'Could not sync' : 'Note'}
        isPresented={message !== undefined}
        onIsPresentedChange={(shown) => {
          if (!shown) controller.clearNotice();
        }}>
        <Alert.Trigger>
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
            <List.ForEach
              data={rows}
              keyExtractor={keyExtractor}
              estimatedItemSize={30}
              onMove={readOnly ? undefined : onMove}
              onDelete={readOnly ? undefined : onDelete}>
              {renderRow}
            </List.ForEach>
            {readOnly ? null : (
              <Button
                testID="add-task"
                onPress={() => dispatch({ type: 'addAtEnd' })}
                modifiers={[buttonStyle('borderless')]}>
                {/* Full-width hit area: a borderless button only reacts on its label. */}
                <Label
                  title="New Reminder"
                  systemImage="plus.circle.fill"
                  modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), contentShape(shapes.rectangle())]}
                />
              </Button>
            )}
          </List>
        </Alert.Trigger>
        <Alert.Message>
          <Text>{message ?? ''}</Text>
        </Alert.Message>
        <Alert.Actions>
          <Button label="OK" onPress={() => controller.clearNotice()} />
        </Alert.Actions>
      </Alert>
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
