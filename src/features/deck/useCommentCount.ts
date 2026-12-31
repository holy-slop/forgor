import { useCallback, useSyncExternalStore } from 'react';

import type { BoardSession } from '../../data/store/boardSession';

/** How many comments the card has; re-renders only when that number changes. */
export function useCommentCount(session: BoardSession, cardId: string) {
  const count = useCallback(() => session.comments(cardId).length, [session, cardId]);
  return useSyncExternalStore(session.subscribe, count);
}
