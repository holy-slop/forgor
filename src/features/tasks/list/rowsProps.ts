import type { VisibleRow } from '../../../model';
import type { ListSource } from '../../sources';
import type { ListRow } from '../listLogic';
import type { RowActions } from '../useRowActions';

export interface ListRowsProps {
  controller: ListSource;
  /** The displayed rows (the search result, or all of `rows`). */
  shown: ListRow[];
  rows: VisibleRow[];
  targets: Map<string, string>;
  /** Rows can be edited and swiped away. */
  editable: boolean;
  /** Rows can be dragged: manual sort and no search. A move between filtered rows would land among hidden siblings. */
  reorderable: boolean;
  editingUid?: string;
  retiringUid?: string;
  actions: RowActions;
  onInfo: (uid: string) => void;
  selection?: ReadonlySet<string>;
  onSelect: (uid: string) => void;
}
