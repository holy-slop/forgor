import { bulkEdit } from './listLogic';
import { useMemo } from 'react';

import type { TaskListController } from '../../data/taskListController';
import { indentTargets, reparent, updateTask } from '../../model';
import type { LatestList, TitleEditing } from './useKeyboardHandoff';

/** Everything a task row can do; one stable object per screen, so memoised rows don't re-render. */
export interface RowActions extends Omit<TitleEditing, 'handOffToNewRow' | 'suspend' | 'resume'> {
  acceptDue?: (uid: string, title: string, due: string) => boolean;
  toggleCompleted: (uid: string, completed: boolean) => void;
  toggleCollapsed: (uid: string) => void;
  remove: (uid: string) => void;
  indent: (uid: string) => void;
  outdent: (uid: string) => void;
  /** The list's colour: filled completion circle (Reminders uses the list colour). */
  accent: string;
  /** Read-only list: no swipe actions. */
  readOnly: boolean;
  drafts: Map<string, string>;
}

/**
 * Overrides for the actions of a row a queued move brings to the list (it is still in its source
 * list): every edit only says so (`note`, the list's notice). Selecting it for Move to List still
 * works. Use as `{ ...actions, ...stillMoving(note) }`.
 */
export function stillMoving(note: () => void): Partial<RowActions> {
  return {
    acceptDue: undefined,
    startEditing: note,
    toggleCompleted: note,
    toggleCollapsed: note,
    remove: note,
    indent: note,
    outdent: note,
  };
}

export function useRowActions({
  controller,
  latest,
  targets,
  editing,
  drafts,
  linger,
  readOnly,
  accent,
}: {
  controller: TaskListController;
  latest: LatestList;
  targets?: Map<string, string>;
  editing: TitleEditing;
  drafts: Map<string, string>;
  /** Keep a just-completed row visible for a moment (useLingeringCompletion). */
  linger: (uid: string) => void;
  readOnly: boolean;
  accent: string;
}): RowActions {
  const dispatch = controller.dispatch;
  return useMemo(
    () => ({
      drafts,
      readOnly,
      accent,
      blocked: editing.blocked,
      registerField: editing.registerField,
      startEditing: editing.startEditing,
      submitTitle: editing.submitTitle,
      blurTitle: editing.blurTitle,
      focusTitle: editing.focusTitle,
      backspaceEmpty: editing.backspaceEmpty,
      acceptDue(uid, title, due) {
        const { tasks, editingUid } = controller.getSnapshot().ui;
        if (editing.blocked() || editingUid !== uid || !tasks[uid]) return false;
        const dated = bulkEdit(tasks, [uid], { due }, new Date());
        return dispatch({ type: 'setTasks', tasks: updateTask(dated, uid, { title }) });
      },
      toggleCompleted(uid, completed) {
        if (readOnly || editing.blocked()) return;
        dispatch({ type: 'setCompleted', uid, completed, nowIso: new Date().toISOString() });
        if (
          completed &&
          !latest.current.state.showCompleted &&
          controller.getSnapshot().ui.tasks[uid]?.completed
        ) {
          linger(uid);
        }
      },
      toggleCollapsed: (uid) => dispatch({ type: 'toggleCollapsed', uid }),
      remove: (uid) => dispatch({ type: 'delete', uid }),
      indent(uid) {
        // Under the nearest *visible* sibling above (the model's indent would pick a hidden
        // completed one and the row would vanish); last among its subtasks, like Reminders.
        const { state, rows } = latest.current;
        const target = (targets ?? indentTargets(rows)).get(uid);
        if (!target) return;
        const tasks = reparent(state.tasks, uid, target, Number.MAX_SAFE_INTEGER);
        if (tasks === state.tasks) return;
        dispatch({ type: 'setTasks', tasks });
        if (state.collapsed.has(target)) dispatch({ type: 'toggleCollapsed', uid: target });
      },
      outdent: (uid) => dispatch({ type: 'outdent', uid }),
    }),
    [controller, dispatch, latest, targets, editing, drafts, linger, readOnly, accent],
  );
}
