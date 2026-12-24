import { useMemo } from 'react';

import type { DeckStack } from '../../data/deck';
import type { BoardPrefs } from '../../data/local';
import type { BoardColumn } from './RowLeading';

/**
 * The columns as pages: the current one (Columns view), where a new card goes, and the columns
 * without their cards, kept while only cards change (every row's actions use them).
 */
export function useColumnPages(stacks: DeckStack[], view: BoardPrefs['view'], selected: number | undefined) {
  const current = stacks.find(s => s.id === selected);
  const target = view === 'list' ? stacks[0] : current;
  const layoutKey = JSON.stringify(stacks.map(s => [s.id, s.title, s.isDoneColumn === true]));
  const layout = useMemo(() => (JSON.parse(layoutKey) as [number, string, boolean][])
    .map(([id, title, isDoneColumn]): BoardColumn => ({ id, title, isDoneColumn })), [layoutKey]);
  return { current, target, layout };
}
