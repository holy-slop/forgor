import {
  Button,
  Host,
  HStack,
  Label,
  List,
  Menu,
  NavigationStack,
  Spacer,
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
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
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
  const timer = useCommitTimer();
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
  const drafts = useRef(new Map<string, string>()).current;

  const stateRef = useRef(state);
  stateRef.current = state;

  const dispatch = useCallback(
    (action: Action) => {
      timer.mark(action.type);
      rawDispatch(action);
    },
    [timer]
  );

  const flattenMs = useRef(0);
  const rows = useMemo(() => {
    const t0 = now();
    const r = flattenVisible(state.tasks, {
      collapsed: state.collapsed,
      showCompleted: state.showCompleted,
      keepVisible: lingering,
    });
    flattenMs.current = now() - t0;
    return r;
  }, [state.tasks, state.collapsed, state.showCompleted, lingering]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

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
        const prev = stateRef.current.editingUid;
        if (prev && prev !== uid) {
          const title = drafts.get(prev) ?? stateRef.current.tasks[prev]?.title ?? '';
          drafts.delete(prev);
          dispatch({ type: 'blurEdit', uid: prev, title });
        }
        dispatch({ type: 'startEditing', uid });
      },
      nestMode,
      nest(dragged, target) {
        const tasks = reparent(stateRef.current.tasks, dragged, target, Number.MAX_SAFE_INTEGER);
        if (tasks !== stateRef.current.tasks) dispatch({ type: 'setTasks', tasks });
      },
      indent: (uid) => dispatch({ type: 'indent', uid }),
      outdent: (uid) => dispatch({ type: 'outdent', uid }),
      submitTitle(uid, title) {
        drafts.delete(uid);
        dispatch({ type: 'submitEdit', uid, title });
      },
      blurTitle(uid, title) {
        drafts.delete(uid);
        dispatch({ type: 'blurEdit', uid, title });
      },
    }),
    [dispatch, drafts, nestMode]
  );

  const renderRow = useCallback(
    ({ item }: { item: VisibleRow }) => (
      <TaskRow row={item} isEditing={item.uid === state.editingUid} actions={actions} />
    ),
    [state.editingUid, actions]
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
      timer.addCompute(now() - t0);
      dispatch({ type: 'setTasks', tasks });
    },
    [dispatch, dropMode, timer]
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
  const editingUid = state.editingUid;

  const uiText = frames
    ? ` · UI ${frames.fps.toFixed(0)} fps, ${frames.hitches} hitches, worst ${frames.worstFrameMs.toFixed(0)} ms`
    : '';
  const kbText = ` · kb show ${kb.show}/hide ${kb.hide}`;
  const hudText = (timer.last
    ? `${rows.length} rows · ${timer.last.action}: reducer ${lastReducerMs.toFixed(1)} ms, flatten ${flattenMs.current.toFixed(1)} ms, commit ${timer.last.commit.toFixed(0)} ms · JS ${fps.current} fps (min ${fps.min})${uiText}`
    : `${rows.length} rows · flatten ${flattenMs.current.toFixed(1)} ms · JS ${fps.current} fps${uiText}`) + kbText;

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
                  label="Drag Onto Row Nests (custom)"
                  systemImage="arrow.down.right.and.arrow.up.left"
                  isOn={nestMode}
                  onIsOnChange={setNestMode}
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
            <ToolbarItem placement="keyboard">
              <HStack spacing={20}>
                <Button
                  testID="kb-outdent"
                  label="Outdent"
                  systemImage="decrease.indent"
                  onPress={() => editingUid && actions.outdent(editingUid)}
                />
                <Button
                  testID="kb-indent"
                  label="Indent"
                  systemImage="increase.indent"
                  onPress={() => editingUid && actions.indent(editingUid)}
                />
                <Spacer />
              </HStack>
            </ToolbarItem>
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
