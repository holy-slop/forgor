import {
  Button,
  Checkbox,
  Column,
  Host,
  List,
  Row,
  ScrollView,
  Spacer,
  Text,
  TextInput,
  useNativeState,
} from '@expo/ui';
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { KeyboardAvoidingView, StatusBar } from 'react-native';

import {
  type Action,
  flattenVisible,
  generateMockTasks,
  initialState,
  reducer,
  sampleTasks,
  type VisibleRow,
} from '../../model';
import { now, useCommitTimer, useJsFps } from '../perf';

/**
 * Android / universal (`@expo/ui`, Jetpack Compose) port of the iOS SwiftUI
 * TaskListScreen. Deliberately built with the UNIVERSAL layer only — no
 * '@expo/ui/swift-ui' imports — to find out what the cross-platform surface
 * can and cannot do. See docs/ANDROID_FINDINGS.md.
 *
 * Substitutes for things the universal layer has no equivalent of:
 *  - swipe actions / context menu  -> per-row text Buttons (indent/outdent/delete)
 *  - keyboard toolbar indent/outdent -> the same per-row Buttons
 *  - reorder (List.onMove)          -> none (indent/outdent is the only re-tree)
 *  - SF-symbol completion circle    -> universal <Checkbox> (Material checkbox)
 *  - chevron disclosure Icon        -> text-glyph Button (no @expo/material-symbols)
 */

const INDENT = 22;
const ACCENT = '#007AFF';
const EAGER_ROW_LIMIT = 32;

let lastReducerMs = 0;
function timedReducer(...args: Parameters<typeof reducer>) {
  const t0 = now();
  const next = reducer(...args);
  lastReducerMs = now() - t0;
  return next;
}

const keyExtractor = (row: VisibleRow) => row.uid;

interface RowActions {
  drafts: Map<string, string>;
  toggleCompleted: (uid: string, completed: boolean) => void;
  toggleCollapsed: (uid: string) => void;
  startEditing: (uid: string) => void;
  submitTitle: (uid: string, title: string) => void;
  blurTitle: (uid: string) => void;
  indent: (uid: string) => void;
  outdent: (uid: string) => void;
  remove: (uid: string) => void;
}

interface TaskRowProps {
  row: VisibleRow;
  isEditing: boolean;
  actions: RowActions;
}

// Key the entire session by uid so a recycled slot never inherits focus or selection.
function TitleEditor({ row, actions }: Pick<TaskRowProps, 'row' | 'actions'>) {
  const { uid, task } = row;
  const title = actions.drafts.get(uid) ?? task.title;
  const selection = useNativeState({ start: title.length, end: title.length });
  const phase = useRef<'mounting' | 'focused' | 'finished'>('mounting');

  return (
    <TextInput
      testID={`title-input-${uid}`}
      autoFocus
      defaultValue={title}
      placeholder="New task"
      selection={selection}
      // Compose performs Next (focus traversal) before reporting the text to JS.
      // Let submitEdit choose the next field instead.
      returnKeyType="done"
      onFocus={() => {
        if (phase.current === 'mounting') phase.current = 'focused';
      }}
      onChangeText={(text) => actions.drafts.set(uid, text)}
      onSubmitEditing={(text) => {
        if (phase.current === 'finished') return;
        phase.current = 'finished';
        actions.submitTitle(uid, text);
      }}
      onBlur={() => {
        // Expo also forwards Compose's initial unfocused state as a blur.
        if (phase.current !== 'focused') return;
        phase.current = 'finished';
        actions.blurTitle(uid);
      }}
      textStyle={{ fontSize: 17, color: '#111111' }}
      style={{ width: '60%' }}
    />
  );
}

const TaskRow = memo(function TaskRow({ row, isEditing, actions }: TaskRowProps) {
  const { task, uid, depth, hasChildren, isCollapsed } = row;
  const flagged = task.priority > 0;
  const completed = task.completed;

  return (
    <Row
      testID={`row-${uid}`}
      alignment="center"
      spacing={6}
      style={{ paddingLeft: depth * INDENT, paddingVertical: 2, paddingRight: 4 }}>
      <Checkbox
        testID={`check-${uid}`}
        value={completed}
        onValueChange={(v) => actions.toggleCompleted(uid, v)}
      />
      {isEditing ? (
        <TitleEditor key={uid} row={row} actions={actions} />
      ) : (
        <Text
          testID={`title-${uid}`}
          numberOfLines={1}
          onPress={() => actions.startEditing(uid)}
          textStyle={{
            fontSize: 17,
            color: completed ? '#9A9A9F' : '#111111',
          }}>
          {task.title || ' '}
        </Text>
      )}
      <Spacer flexible />
      {flagged ? <Text testID={`flag-${uid}`} textStyle={{ color: '#FF9500' }}>{'⚑'}</Text> : null}
      <Button
        testID={`indent-${uid}`}
        variant="text"
        label={'⇥'}
        onPress={() => actions.indent(uid)}
      />
      <Button
        testID={`outdent-${uid}`}
        variant="text"
        label={'⇤'}
        onPress={() => actions.outdent(uid)}
      />
      <Button
        testID={`delete-${uid}`}
        variant="text"
        label={'✕'}
        onPress={() => actions.remove(uid)}
      />
      {hasChildren ? (
        <Button
          testID={`disclosure-${uid}`}
          variant="text"
          label={isCollapsed ? '▸' : '▾'}
          onPress={() => actions.toggleCollapsed(uid)}
        />
      ) : null}
    </Row>
  );
});

export function UniversalTaskListScreen() {
  const [state, rawDispatch] = useReducer(timedReducer, undefined, () =>
    initialState(sampleTasks())
  );
  const [hud, setHud] = useState(true);
  const [lingering, setLingering] = useState<ReadonlySet<string>>(new Set());
  const { last: lastSample, mark } = useCommitTimer(state);
  const fps = useJsFps(hud);
  const [drafts] = useState(() => new Map<string, string>());

  // Latest state for event handlers, so the handlers (and the memoised rows) stay stable.
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  }, [state]);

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

  const blurTitle = useCallback((uid: string) => {
    const current = stateRef.current;
    if (current.editingUid !== uid) return;
    const title = drafts.get(uid) ?? current.tasks[uid]?.title ?? '';
    drafts.delete(uid);
    dispatch({ type: 'blurEdit', uid, title });
  }, [dispatch, drafts]);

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
      toggleCollapsed: (uid) => dispatch({ type: 'toggleCollapsed', uid }),
      startEditing(uid) {
        const prev = stateRef.current.editingUid;
        if (prev && prev !== uid) blurTitle(prev);
        dispatch({ type: 'startEditing', uid });
      },
      submitTitle(uid, title) {
        drafts.delete(uid);
        dispatch({ type: 'submitEdit', uid, title });
      },
      blurTitle,
      indent: (uid) => dispatch({ type: 'indent', uid }),
      outdent: (uid) => dispatch({ type: 'outdent', uid }),
      remove: (uid) => dispatch({ type: 'delete', uid }),
    }),
    [blurTitle, dispatch, drafts]
  );

  const renderRow = useCallback(
    ({ item }: { item: VisibleRow }) => (
      <TaskRow row={item} isEditing={item.uid === state.editingUid} actions={actions} />
    ),
    [state.editingUid, actions]
  );

  const addTask = () => {
    if (state.editingUid) blurTitle(state.editingUid);
    dispatch({ type: 'addAtEnd' });
  };
  const load = (tasks: ReturnType<typeof sampleTasks>) => {
    drafts.clear();
    dispatch({ type: 'load', tasks });
  };
  const showCompleted = (value: boolean) => dispatch({ type: 'setShowCompleted', value });

  const hudText = lastSample
    ? `${rows.length} rows · ${lastSample.action}: reducer ${lastReducerMs.toFixed(1)}ms, flatten ${flattenMs.toFixed(1)}ms, commit ${lastSample.commit.toFixed(0)}ms · JS ${fps.fps}fps (min ${fps.min})`
    : `${rows.length} rows · flatten ${flattenMs.toFixed(1)}ms · JS ${fps.fps}fps`;

  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={{ flex: 1, backgroundColor: '#FFFFFF', paddingTop: StatusBar.currentHeight }}>
      {/* Keep the header below system touch targets. Host measures its Compose content. */}
      <Host matchContents={{ vertical: true }} style={{ width: '100%' }}>
        <Column spacing={6} style={{ width: '100%', padding: 12 }}>
          <Row alignment="center" spacing={8} style={{ width: '100%' }}>
            <Text textStyle={{ fontSize: 24, fontWeight: '700', color: ACCENT }}>Reminders</Text>
            <Spacer flexible />
            <Checkbox
              testID="show-completed"
              value={state.showCompleted}
              onValueChange={showCompleted}
            />
            <Text
              testID="show-completed-label"
              onPress={() => showCompleted(!state.showCompleted)}
              style={{ paddingVertical: 14, paddingHorizontal: 6 }}>
              Done
            </Text>
          </Row>
          <Row alignment="center" spacing={8} style={{ width: '100%' }}>
            <Button testID="add-task" variant="outlined" label="+ Task" onPress={addTask} />
            <Button testID="load-sample" variant="outlined" label="Sample" onPress={() => load(sampleTasks())} />
            <Button testID="load-500" variant="outlined" label="Load 500" onPress={() => load(generateMockTasks(500))} />
            <Button testID="toggle-hud" variant="text" label="HUD" onPress={() => setHud((h) => !h)} />
          </Row>
          {hud ? (
            <Text testID="perf-hud" numberOfLines={2} textStyle={{ fontSize: 11, color: '#666666' }}>
              {hudText}
            </Text>
          ) : null}
        </Column>
      </Host>

      <Host style={{ flex: 1 }}>
        {/* Compose can scroll a focused field into view only once it exists.
            Keep short lists mounted so Return also works at the keyboard edge. */}
        {rows.length <= EAGER_ROW_LIMIT ? (
          <ScrollView testID="task-list">
            {rows.map((row) => (
              <TaskRow
                key={row.uid}
                row={row}
                isEditing={row.uid === state.editingUid}
                actions={actions}
              />
            ))}
          </ScrollView>
        ) : (
          <List testID="task-list">
            <List.ForEach
              data={rows}
              keyExtractor={keyExtractor}
              estimatedItemSize={44}
              recycling>
              {renderRow}
            </List.ForEach>
          </List>
        )}
      </Host>
    </KeyboardAvoidingView>
  );
}

export { ACCENT };
