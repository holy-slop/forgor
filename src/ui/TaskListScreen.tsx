import {
  Button,
  Host,
  Label,
  List,
  Menu,
  NavigationStack,
  Text,
  Toggle,
  Toolbar,
  ToolbarItem,
} from '@expo/ui/swift-ui';
import {
  buttonStyle,
  environment,
  font,
  foregroundStyle,
  listStyle,
  monospacedDigit,
  navigationTitle,
  scrollDismissesKeyboard,
} from '@expo/ui/swift-ui/modifiers';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { Keyboard } from 'react-native';

import { type FrameStats, FrameMonitor } from '../../modules/ui-extras';

import {
  type Action,
  applyFlatMove,
  flattenVisible,
  generateMockTasks,
  initialState,
  reducer,
  reparent,
  sampleTasks,
  type VisibleRow,
} from '../model';
import { now, useCommitTimer, useJsFps } from './perf';
import { ACCENT, type RowActions, TaskRow } from './TaskRow';

type DropMode = 'sameParent' | 'reparent';

let lastReducerMs = 0;
function timedReducer(...args: Parameters<typeof reducer>) {
  const t0 = now();
  const next = reducer(...args);
  lastReducerMs = now() - t0;
  return next;
}

const keyExtractor = (row: VisibleRow) => row.uid;

export function TaskListScreen() {
  const [state, rawDispatch] = useReducer(timedReducer, undefined, () =>
    initialState(sampleTasks())
  );
  const [editMode, setEditMode] = useState(false);
  const [dropMode, setDropMode] = useState<DropMode>('reparent');
  const [hud, setHud] = useState(true);
  const [nestMode, setNestMode] = useState(false);
  // Off by default: a row ContextMenu claims the long-press that List drag-to-reorder needs.
  const [contextMenu, setContextMenu] = useState(false);
  const [cursorAtEnd, setCursorAtEnd] = useState(true);
  const [frames, setFrames] = useState<FrameStats | null>(null);
  // Counts UIKit keyboard show/hide notifications: a "bounce" on Return shows up as a hide.
  const [kb, setKb] = useState({ show: 0, hide: 0 });
  useEffect(() => {
    const a = Keyboard.addListener('keyboardWillShow', () =>
      setKb((k) => ({ ...k, show: k.show + 1 }))
    );
    const b = Keyboard.addListener('keyboardWillHide', () =>
      setKb((k) => ({ ...k, hide: k.hide + 1 }))
    );
    return () => {
      a.remove();
      b.remove();
    };
  }, []);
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
        rawDispatch({ type: 'blurEdit', uid: retiringUid, title: draft });
      }
      setRetiringUid(undefined);
    }, 800);
    return () => clearTimeout(id);
  }, [retiringUid, drafts]);
  const { last: lastSample, mark, addCompute } = useCommitTimer(state);
  const fps = useJsFps(hud);

  // Main-thread frame pacing from the custom Swift FrameMonitor (CADisplayLink).
  useEffect(() => {
    if (!hud || !FrameMonitor.available) return;
    FrameMonitor.start();
    const id = setInterval(() => setFrames(FrameMonitor.snapshot()), 2000);
    return () => {
      clearInterval(id);
      FrameMonitor.stop();
    };
  }, [hud]);

  const dispatch = useCallback(
    (action: Action) => {
      mark(action.type);
      rawDispatch(action);
    },
    [mark]
  );

  const { rows, flattenMs } = useMemo(() => {
    const t0 = now();
    const r = flattenVisible(state.tasks, {
      collapsed: state.collapsed,
      showCompleted: state.showCompleted,
      keepVisible: lingering,
    });
    return { rows: r, flattenMs: now() - t0 };
  }, [state.tasks, state.collapsed, state.showCompleted, lingering]);

  // Latest state/rows for event handlers, so the handlers (and thus the memoised rows) keep a
  // stable identity across renders.
  const stateRef = useRef(state);
  const rowsRef = useRef(rows);
  useLayoutEffect(() => {
    stateRef.current = state;
    rowsRef.current = rows;
  }, [state, rows]);

  const actions: RowActions = useMemo(
    () => ({
      drafts,
      toggleCompleted(uid, completed) {
        dispatch({ type: 'setCompleted', uid, completed, nowIso: new Date().toISOString() });
        if (completed && !stateRef.current.showCompleted) {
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
        // Same hand-off as Return: keep the focused field mounted until the tapped row's field
        // takes first responder; its blur then commits it (blurTitle).
        const prev = stateRef.current.editingUid;
        if (prev && prev !== uid) setRetiringUid(prev);
        dispatch({ type: 'startEditing', uid });
      },
      nestMode,
      contextMenu,
      cursorAtEnd,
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
    [dispatch, drafts, nestMode, contextMenu, cursorAtEnd]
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
      const t0 = now();
      const tasks = applyFlatMove(
        stateRef.current.tasks,
        rowsRef.current,
        sourceIndices[0],
        destination,
        dropMode
      );
      addCompute(now() - t0);
      dispatch({ type: 'setTasks', tasks });
    },
    [dispatch, dropMode, addCompute]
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

  const load = (tasks: ReturnType<typeof sampleTasks>) => dispatch({ type: 'load', tasks });

  const uiText = frames
    ? ` · UI ${frames.fps.toFixed(0)} fps, ${frames.hitches} hitches, worst ${frames.worstFrameMs.toFixed(0)} ms`
    : '';
  const kbText = ` · kb show ${kb.show}/hide ${kb.hide}`;
  const hudText = (lastSample
    ? `${rows.length} rows · ${lastSample.action}: reducer ${lastReducerMs.toFixed(1)} ms, flatten ${flattenMs.toFixed(1)} ms, commit ${lastSample.commit.toFixed(0)} ms · JS ${fps.fps} fps (min ${fps.min})${uiText}`
    : `${rows.length} rows · flatten ${flattenMs.toFixed(1)} ms · JS ${fps.fps} fps${uiText}`) + kbText;

  return (
    <Host style={{ flex: 1 }}>
      <NavigationStack>
        <Toolbar modifiers={[navigationTitle('Reminders')]}>
          <List
            testID="task-list"
            modifiers={[
              listStyle('plain'),
              scrollDismissesKeyboard('interactively'),
              environment('editMode', editMode ? 'active' : 'inactive'),
            ]}>
            <List.ForEach
              data={rows}
              keyExtractor={keyExtractor}
              estimatedItemSize={30}
              onMove={onMove}
              onDelete={onDelete}>
              {renderRow}
            </List.ForEach>
            <Button
              testID="add-task"
              onPress={() => dispatch({ type: 'addAtEnd' })}
              modifiers={[buttonStyle('borderless')]}>
              <Label title="New Reminder" systemImage="plus.circle.fill" />
            </Button>
          </List>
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
                  label="Edit Mode (reorder handles)"
                  systemImage="arrow.up.arrow.down"
                  isOn={editMode}
                  onIsOnChange={setEditMode}
                />
                <Toggle
                  label="Drop Can Reparent"
                  systemImage="arrow.turn.down.right"
                  isOn={dropMode === 'reparent'}
                  onIsOnChange={(v) => setDropMode(v ? 'reparent' : 'sameParent')}
                />
                <Toggle
                  label="Row Context Menu"
                  systemImage="contextualmenu.and.cursorarrow"
                  isOn={contextMenu}
                  onIsOnChange={setContextMenu}
                />
                <Toggle
                  label="Drag Onto Row Nests (custom)"
                  systemImage="arrow.down.right.and.arrow.up.left"
                  isOn={nestMode}
                  onIsOnChange={setNestMode}
                />
                <Toggle
                  label="Cursor At End (fix)"
                  systemImage="text.cursor"
                  isOn={cursorAtEnd}
                  onIsOnChange={setCursorAtEnd}
                />
                <Toggle
                  label="Perf HUD"
                  systemImage="speedometer"
                  isOn={hud}
                  onIsOnChange={setHud}
                />
                <Button
                  label="Load Sample List"
                  systemImage="list.bullet.indent"
                  onPress={() => load(sampleTasks())}
                />
                <Button
                  label="Load 500 Tasks"
                  systemImage="square.stack.3d.up"
                  onPress={() => load(generateMockTasks(500))}
                />
              </Menu>
            </ToolbarItem>
            {editMode ? (
              <ToolbarItem placement="topBarTrailing">
                <Button label="Done" onPress={() => setEditMode(false)} testID="edit-done" />
              </ToolbarItem>
            ) : null}
            {hud ? (
              <ToolbarItem placement="bottomBar">
                <Text
                  testID="perf-hud"
                  modifiers={[
                    font({ size: 11 }),
                    monospacedDigit(),
                    foregroundStyle({ type: 'hierarchical', style: 'secondary' }),
                  ]}>
                  {hudText}
                </Text>
              </ToolbarItem>
            ) : null}
          </Toolbar.Content>
        </Toolbar>
      </NavigationStack>
    </Host>
  );
}

export { ACCENT };
