import { createContext, useCallback, useContext } from 'react';

import { tagColor } from './tagColor';

type DeckLabel = { title: string; color: string };

/** Deck labels of all boards, in board order. `tagColor.ts` stays pure; the React part lives here. */
export const TagColorContext = createContext<readonly DeckLabel[]>([]);

export function useTagColor(): (tag: string) => string {
  const labels = useContext(TagColorContext);
  return useCallback((tag: string) => tagColor(tag, labels), [labels]);
}
