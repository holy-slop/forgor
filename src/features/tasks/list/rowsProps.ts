import type { ListSource } from '../../sources';
import type { ListRow } from '../listLogic';
import type { RowActions } from '../useRowActions';

export interface ListRowsProps {
  controller: ListSource;
  /** The displayed rows (while searching, the result). */
  shown: ListRow[];
  targets: Map<string, string>;
  /** Rows can be edited and swiped away. */
  editable: boolean;
  editingUid?: string;
  retiringUid?: string;
  actions: RowActions;
  onInfo: (uid: string) => void;
  selection?: ReadonlySet<string>;
  onSelect: (uid: string) => void;
}
