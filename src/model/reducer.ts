import { applyFlatMove, flattenVisible } from './flatten';
import {
  appendChild,
  deleteTask,
  indent,
  insertAfter,
  outdent,
  setCompleted,
  toggleFlag,
  updateTask,
} from './tree';
import type { DropMode, TaskMap, VisibleRow } from './types';

export interface State {
  tasks: TaskMap;
  collapsed: ReadonlySet<string>;
  showCompleted: boolean;
  editingUid?: string;
}

export type Action =
  | { type: 'load'; tasks: TaskMap }
  | { type: 'setTasks'; tasks: TaskMap }
  | { type: 'toggleCollapsed'; uid: string }
  | { type: 'setShowCompleted'; value: boolean }
  | { type: 'setCompleted'; uid: string; completed: boolean; nowIso: string }
  | { type: 'toggleFlag'; uid: string }
  | { type: 'delete'; uid: string }
  | { type: 'rename'; uid: string; title: string }
  | { type: 'startEditing'; uid: string }
  | { type: 'stopEditing' }
  | { type: 'submitEdit'; uid: string; title: string }
  | { type: 'blurEdit'; uid: string; title: string }
  | { type: 'addAtEnd' }
  | { type: 'indent'; uid: string }
  | { type: 'outdent'; uid: string }
  | {
      type: 'flatMove';
      sourceIndex: number;
      destination: number;
      mode: DropMode;
      /** The rows the user saw; defaults to flattenVisible(state). */
      rows?: readonly VisibleRow[];
    };

export function initialState(tasks: TaskMap): State {
  return { tasks, collapsed: new Set(), showCompleted: false, editingUid: undefined };
}

const isBlank = (title: string) => title.trim() === '';

function withoutEditing(state: State, uid: string): State {
  return state.editingUid === uid ? { ...state, editingUid: undefined } : state;
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'load':
      return { ...initialState(action.tasks), showCompleted: state.showCompleted };
    case 'setTasks':
      return { ...state, tasks: action.tasks };
    case 'toggleCollapsed': {
      const collapsed = new Set(state.collapsed);
      if (collapsed.has(action.uid)) collapsed.delete(action.uid);
      else collapsed.add(action.uid);
      return { ...state, collapsed };
    }
    case 'setShowCompleted':
      return { ...state, showCompleted: action.value };
    case 'setCompleted':
      return {
        ...state,
        tasks: setCompleted(state.tasks, action.uid, action.completed, action.nowIso),
      };
    case 'toggleFlag':
      return { ...state, tasks: toggleFlag(state.tasks, action.uid) };
    case 'delete': {
      const tasks = deleteTask(state.tasks, action.uid);
      const editingUid = state.editingUid && tasks[state.editingUid] ? state.editingUid : undefined;
      return { ...state, tasks, editingUid };
    }
    case 'rename':
      return { ...state, tasks: updateTask(state.tasks, action.uid, { title: action.title }) };
    case 'startEditing':
      return state.tasks[action.uid] ? { ...state, editingUid: action.uid } : state;
    case 'stopEditing':
      return { ...state, editingUid: undefined };
    case 'submitEdit': {
      if (!state.tasks[action.uid]) return withoutEditing(state, action.uid);
      if (isBlank(action.title)) {
        return { ...state, tasks: deleteTask(state.tasks, action.uid), editingUid: undefined };
      }
      const renamed = updateTask(state.tasks, action.uid, { title: action.title });
      const { tasks, uid } = insertAfter(renamed, action.uid);
      return { ...state, tasks, editingUid: uid };
    }
    case 'blurEdit': {
      if (!state.tasks[action.uid]) return withoutEditing(state, action.uid);
      const tasks = isBlank(action.title)
        ? deleteTask(state.tasks, action.uid)
        : updateTask(state.tasks, action.uid, { title: action.title });
      return withoutEditing({ ...state, tasks }, action.uid);
    }
    case 'addAtEnd': {
      const { tasks, uid } = appendChild(state.tasks, undefined);
      return { ...state, tasks, editingUid: uid };
    }
    case 'indent': {
      const tasks = indent(state.tasks, action.uid);
      const parent = tasks[action.uid]?.parentUid;
      if (tasks === state.tasks || !parent || !state.collapsed.has(parent)) {
        return { ...state, tasks };
      }
      const collapsed = new Set(state.collapsed);
      collapsed.delete(parent);
      return { ...state, tasks, collapsed };
    }
    case 'outdent':
      return { ...state, tasks: outdent(state.tasks, action.uid) };
    case 'flatMove': {
      const rows =
        action.rows ??
        flattenVisible(state.tasks, {
          collapsed: state.collapsed,
          showCompleted: state.showCompleted,
        });
      return {
        ...state,
        tasks: applyFlatMove(state.tasks, rows, action.sourceIndex, action.destination, action.mode),
      };
    }
  }
}
