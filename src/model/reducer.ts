import { applyFlatMove, flattenVisible } from './flatten';
import {
  appendChild,
  deleteTask,
  indent,
  insertAfter,
  outdent,
  setCompleted,
  updateTask,
} from './tree';
import type { DropMode, TaskMap, VisibleRow } from './types';

export interface State {
  tasks: TaskMap;
  collapsed: ReadonlySet<string>;
  showCompleted: boolean;
  editingUid?: string;
  /** Only a newly inserted, still untitled row may be discarded on blur. */
  draftUid?: string;
}

export type Action =
  | { type: 'load'; tasks: TaskMap }
  | { type: 'setTasks'; tasks: TaskMap }
  | { type: 'toggleCollapsed'; uid: string }
  | { type: 'setShowCompleted'; value: boolean }
  | { type: 'setCompleted'; uid: string; completed: boolean; nowIso: string }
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

export const isBlank = (title: string) => title.trim() === '';

function withoutEditing(state: State, uid: string): State {
  return state.editingUid === uid ? { ...state, editingUid: undefined } : state;
}

function discardDraft(state: State): State {
  const uid = state.draftUid;
  if (!uid || !state.tasks[uid]) return state;
  return { ...withoutEditing(state, uid), tasks: withoutRow(state.tasks, uid), draftUid: undefined };
}

/** Without a new row that was left blank. A move may have nested existing reminders under it: they take its place. */
export function withoutRow(before: TaskMap, uid: string): TaskMap {
  const tasks = { ...before };
  for (const child of Object.values(tasks)) {
    if (child.parentUid === uid) tasks[child.uid] = { ...child, parentUid: tasks[uid].parentUid };
  }
  delete tasks[uid];
  return tasks;
}

export function reducer(state: State, action: Action): State {
  const next = reduceAction(state, action);
  const uid = next.draftUid;
  // A rename or a details edit can commit the draft before native blur.
  if (uid && (!next.tasks[uid] || !isBlank(next.tasks[uid].title))) {
    return { ...next, draftUid: undefined };
  }
  return next;
}

function reduceAction(state: State, action: Action): State {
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
      return { ...discardDraft(state), editingUid: undefined };
    case 'blurEdit':
    case 'submitEdit': {
      const { uid, title } = action;
      const ended = withoutEditing(state, uid);
      if (!state.tasks[uid]) return ended;
      if (isBlank(title)) return state.draftUid === uid ? discardDraft(ended) : ended;
      if (action.type === 'blurEdit') return { ...ended, tasks: updateTask(state.tasks, uid, { title }) };
      const base = state.draftUid === uid ? state : discardDraft(state);
      const inserted = insertAfter(updateTask(base.tasks, uid, { title }), uid);
      return { ...base, tasks: inserted.tasks, editingUid: inserted.uid, draftUid: inserted.uid };
    }
    case 'addAtEnd': {
      if (state.draftUid) return { ...state, editingUid: state.draftUid };
      const { tasks, uid } = appendChild(state.tasks, undefined);
      return { ...state, tasks, editingUid: uid, draftUid: uid };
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
