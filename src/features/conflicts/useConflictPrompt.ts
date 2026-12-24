import { useCallback, useState, useSyncExternalStore } from 'react';

import type { ConflictCenter } from '../../data/sync/conflicts';
import { editingActivity as defaultActivity, type EditingActivity } from '../../ui/editingActivity';

type Center = Pick<ConflictCenter, 'subscribe' | 'getSnapshot'>;

/**
 * When the conflict editor shows (spec "Conflict editor", auto-open): it opens by itself when the
 * number of conflicts grew and nothing is being edited (`editingActivity` is zero); otherwise it
 * waits until both hold. After Later it stays closed until the count grows again. `open` is the
 * Home menu's "Resolve Conflicts (N)".
 */
export function useConflictPrompt(center: Center, activity: Pick<EditingActivity, 'subscribe' | 'getSnapshot'> = defaultActivity) {
  // The center's methods are not bound (a ConflictCenter is a class).
  const subscribe = useCallback((listener: () => void) => center.subscribe(listener), [center]);
  const count = useSyncExternalStore(subscribe, () => center.getSnapshot().conflicts.length);
  const editing = useSyncExternalStore(activity.subscribe, activity.getSnapshot);
  // `seen`: the count the user has already been shown (or that was there when this mounted).
  const [state, setState] = useState(() => ({ shown: false, seen: count }));
  let next = state;
  // Resolved conflicts lower the mark, so the next new one shows again.
  if (count < next.seen) next = { ...next, seen: count };
  if (count > next.seen && (next.shown || editing === 0)) next = { shown: true, seen: count };
  if (next !== state) setState(next);

  const open = useCallback(() => {
    setState({ shown: true, seen: center.getSnapshot().conflicts.length });
  }, [center]);
  const close = useCallback(() => {
    const now = center.getSnapshot().conflicts.length;
    setState((s) => ({ shown: false, seen: Math.max(s.seen, now) }));
  }, [center]);
  return { count, shown: next.shown, open, close };
}
