import { useMemo } from 'react';

import { selectBoards } from '../../data/store/selectors';
import type { StoreState } from '../../data/store/types';
import type { Label } from '../../model';
import { useQuery } from '../../ui/useQuery';

const labelsByBoard = (state: StoreState) => state.index.labelsByBoard;

/** The labels of every open board, board by board (by title, then by title within a board). */
export function useBoardLabels(): readonly Label[] {
  const boards = useQuery(selectBoards);
  const byBoard = useQuery(labelsByBoard);
  return useMemo(() => boards.flatMap(b => byBoard.get(b.id) ?? []), [boards, byBoard]);
}
