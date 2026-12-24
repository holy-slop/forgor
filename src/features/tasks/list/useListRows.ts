import { useMemo } from 'react';
import type { TaskListController } from '../../../data/taskListController';
import { filterRows, listRows, visibleList, type DraftPosition, type ListRow, type Sort } from '../listLogic';
import type { useKeyboardHandoff } from '../useKeyboardHandoff';

/**
 * The rows a list screen shows: sorted and collapsed (`rows`, which the keyboard hand-off and
 * Indent keep using) and, while searching, `shown`. Search looks inside collapsed parents too,
 * and keeps the row being edited (and the one handing off the keyboard) so Return opens a
 * visible row under the result.
 */
export function useListRows({
  state,
  retiring,
  retiringUid,
  lingering,
  sort,
  draft,
  ready,
  search,
}: {
  state: ReturnType<TaskListController['getSnapshot']>['ui'];
  retiring: ReturnType<typeof useKeyboardHandoff>['retiring'];
  retiringUid?: string;
  lingering: ReadonlySet<string>;
  sort: Sort;
  draft?: DraftPosition;
  ready: boolean;
  search?: string;
}) {
  const tasks = useMemo(
    () => (retiring && !state.tasks[retiring.uid] ? { ...state.tasks, [retiring.uid]: retiring } : state.tasks),
    [retiring, state.tasks],
  );
  const all = useMemo(
    () =>
      listRows(
        tasks,
        { collapsed: state.collapsed, showCompleted: state.showCompleted, keepVisible: lingering },
        sort,
        draft,
      ),
    [tasks, state.collapsed, state.showCompleted, lingering, sort, draft],
  );
  const { rows, targets } = useMemo(() => visibleList(all, ready), [all, ready]);
  const filtering = !!search?.trim();
  const shown: ListRow[] = useMemo(() => {
    if (!filtering || !search) return rows;
    const expanded = listRows(
      tasks,
      { collapsed: new Set(), showCompleted: state.showCompleted, keepVisible: lingering },
      sort,
      draft,
    );
    return filterRows(visibleList(expanded, ready).rows, tasks, search, [state.editingUid, retiringUid]);
  }, [filtering, search, rows, tasks, state.showCompleted, state.editingUid, retiringUid, lingering, sort, draft, ready]);
  return { rows, targets, shown, filtering };
}
