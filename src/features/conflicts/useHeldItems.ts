import { useCallback, useMemo, useSyncExternalStore } from 'react';

import type { Conflict, ConflictCenter } from '../../data/sync/conflicts';

type Center = Pick<ConflictCenter, 'subscribe' | 'getSnapshot'>;

const NONE: { conflicts: readonly Conflict[] } = { conflicts: [] };
const idle = () => () => {};

export interface HeldItems {
  /** A task whose queued move waits on a conflict (owner `transfer`, keyed by the task's UID). */
  moving(uid: string): boolean;
  /** A Deck card with a conflict of its own (owner `board`, keyed by the card's id). */
  card(boardId: number, cardId: number): boolean;
}

/**
 * The items waiting on a conflict that their screen's controller can't tell: moving tasks (the
 * transfer queue holds them) and cards shown outside their board (smart results). Read from the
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
      if (c.owner.kind === 'transfer' && c.object.type === 'task') tasks.add(c.object.key);
      if (c.owner.kind === 'board' && c.object.type === 'card') cards.add(`${c.owner.id}:${c.object.key}`);
    }
    return { moving: (uid) => tasks.has(uid), card: (boardId, cardId) => cards.has(`${boardId}:${cardId}`) };
  }, [conflicts]);
}
