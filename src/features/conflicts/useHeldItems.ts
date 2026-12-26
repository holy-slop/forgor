import { useCallback, useContext, useMemo, useSyncExternalStore } from 'react';

import type { Conflict, ConflictCenter } from '../../data/sync/conflicts';
import { WorkspaceContext } from '../../ui/WorkspaceContext';

type Center = Pick<ConflictCenter, 'subscribe' | 'getSnapshot'>;

const NONE: { conflicts: readonly Conflict[] } = { conflicts: [] };
const idle = () => () => {};

export interface HeldItems {
  /** A reminder with a conflict of its own (owner `list`, keyed by the task's UID in that list). */
  task(listId: string, uid: string): boolean;
  /** A Deck card with a conflict of its own (owner `board`, keyed by the card's local id). */
  card(boardId: string, cardId: string): boolean;
}

/**
 * The rows waiting on a conflict, for their warning mark (`HeldMark`) in lists, on boards and in
 * smart views: tasks by list and UID, cards by board and card (local string ids). Read from the
 * account's `ConflictCenter`; without one nothing is held.
 */
export function useHeldItems(center: Center | undefined): HeldItems {
  // The center's methods are not bound (a ConflictCenter is a class).
  const subscribe = useCallback((listener: () => void) => center?.subscribe(listener) ?? idle(), [center]);
  const { conflicts } = useSyncExternalStore(subscribe, () => center?.getSnapshot() ?? NONE);
  return useMemo(() => {
    const tasks = new Set<string>();
    const cards = new Set<string>();
    for (const c of conflicts) {
      if (c.owner.kind === 'list' && c.object.type === 'task') tasks.add(`${c.owner.id}\u0000${c.object.key}`);
      if (c.owner.kind === 'board' && c.object.type === 'card') cards.add(`${c.owner.id}\u0000${c.object.key}`);
    }
    return {
      task: (listId, uid) => tasks.has(`${listId}\u0000${uid}`),
      card: (boardId, cardId) => cards.has(`${boardId}\u0000${cardId}`),
    };
  }, [conflicts]);
}

/** `useHeldItems` over the provided workspace's conflicts (nothing held outside a `WorkspaceContext`). */
export function useHeld(): HeldItems {
  return useHeldItems(useContext(WorkspaceContext)?.conflicts);
}
