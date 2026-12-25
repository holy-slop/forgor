import { useMemo } from 'react';

import type { BoardPrefs } from '../../data/local';
import type { ColumnView } from '../../data/store/boardSession';
import type { BoardColumn } from './RowLeading';

/**
 * The columns as pages: the current one (Columns view), where a new card goes, and the columns
 * without their cards, kept while only cards change (every row's actions use them).
 */
export function useColumnPages(columns: readonly ColumnView[], view: BoardPrefs['view'], selected: string | undefined) {
  const current = columns.find(c => c.id === selected);
  const target = view === 'list' ? columns[0] : current;
  const layoutKey = JSON.stringify(columns.map(c => [c.id, c.title, c.isDoneColumn === true]));
  const layout = useMemo(() => (JSON.parse(layoutKey) as [string, string, boolean][])
    .map(([id, title, isDoneColumn]): BoardColumn => ({ id, title, isDoneColumn })), [layoutKey]);
  return { current, target, layout };
}
