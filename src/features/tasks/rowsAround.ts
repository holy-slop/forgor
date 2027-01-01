import type { RowAbove } from '../../../modules/forgor-compose';
import type { State, VisibleRow } from '../../model';

/** Nobody empties so many titles while JavaScript is busy. */
export const ROWS_ABOVE = 6;

const UNKNOWN: RowAbove = { uid: null, title: '', isNextHere: false, staysHere: false, isKept: false };

/** Where Backspace leads from a row, nearest last, and from a new one made there. Android's title field needs it in advance. */
export interface RowsAround {
  above: RowAbove[];
  /** Above the new row that Return makes in this one. */
  next: RowAbove[];
  /** The same once that row has been left with a title, and has gone where it belongs. */
  kept: RowAbove[];
  /** The row's stored title, or none if it is new. */
  stored: string;
  /** The row has subtasks, shown or not, so Backspace doesn't delete it. */
  isKept: boolean;
}

/**
 * The rows around the edited one in the rows that its keyboard hand-off works with. `ui` is the state of
 * the same list: a blank new row that editing has left still shows for a moment, but is as good as gone.
 * `place` is where the screen shows a new row: a list below the `subtasks` of the row it follows, "All"
 * right below the `row` for as long as it is edited. In a `flat` smart list it is there, too, but
 * any row can go elsewhere once it is left, and nobody knows yet where.
 */
export function rowsAround(
  shown: readonly VisibleRow[],
  ui: Pick<State, 'editingUid' | 'draftUid'> & Partial<Pick<State, 'tasks'>>,
  place: 'subtasks' | 'row' | 'flat',
): RowsAround {
  const rows = shown.filter(({ uid, task }) => uid !== ui.draftUid || uid === ui.editingUid || task.title.trim());
  const at = rows.findIndex(row => row.uid === ui.editingUid);
  if (at < 0) return { above: [UNKNOWN], next: [UNKNOWN], kept: [UNKNOWN], stored: '', isKept: false };
  const parents = new Set(Object.values(ui.tasks ?? {}).map(task => task.parentUid));
  const told = (list: readonly VisibleRow[]) => {
    const near = list.slice(-ROWS_ABOVE).map((row): RowAbove => {
      const isLeaf = !row.hasChildren || row.isCollapsed;
      return { uid: row.uid, title: row.task.title, isNextHere: place === 'row' || (place === 'subtasks' && isLeaf), staysHere: place !== 'flat' && isLeaf, isKept: parents.has(row.uid) };
    });
    return near.length < list.length ? [UNKNOWN, ...near] : near;
  };
  const row = rows[at];
  const own = { stored: row.uid === ui.draftUid ? '' : row.task.title, isKept: parents.has(row.uid) };
  let end = at + 1;
  while (end < rows.length && rows[end].depth > row.depth) end++;
  const above = rows.slice(0, at);
  // "All" has a new row from the add button on top, and it goes elsewhere once it is left.
  const isNew = ui.editingUid === ui.draftUid;
  if (place === 'flat' || (at === 0 && place === 'row' && isNew)) {
    const below = [UNKNOWN, ...told([row])];
    return { above: told(above), next: below, kept: isNew ? below : [UNKNOWN], ...own };
  }
  const below = rows.slice(at + 1, end);
  const isParent = row.hasChildren && !row.isCollapsed;
  // Deeper rows below one without subtasks belong to the row above, which it is about to leave.
  const kept = isParent ? [...above, row, ...below] : [...above, ...below, row];
  return { above: told(above), next: told(isParent && place === 'row' ? [...above, row] : kept), kept: told(kept), ...own };
}
