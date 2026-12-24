import { useCallback, useState, useSyncExternalStore } from 'react';

import type { ConflictCenter } from '../../data/sync/conflicts';
import { editingActivity as defaultActivity, type EditingActivity } from '../../ui/editingActivity';

type Center = Pick<ConflictCenter, 'subscribe' | 'getSnapshot'>;

/**
 * When the conflict editor shows (docs/behaviour-rules.md, "The editor gate", auto-open): it opens
 * by itself when the number of conflicts grew and nothing is being edited (`editingActivity` is
 * zero); otherwise it waits until both hold. After Later it stays closed until the count grows
 * again. `open` is the Home menu's "Resolve Conflicts (N)".
 */
export function useConflictPrompt(center: Center, activity: Pick<EditingActivity, 'subscribe' | 'getSnapshot'> = defaultActivity) {
  // The center's methods are not bound (a ConflictCenter is a class).
  const subscribe = useCallback((listener: () => void) => center.subscribe(listener), [center]);
  const count = useSyncExternalStore(subscribe, () => center.getSnapshot().conflicts.length);
  const loaded = useSyncExternalStore(subscribe, () => center.getSnapshot().loaded);
  const editing = useSyncExternalStore(activity.subscribe, activity.getSnapshot);
  // `seen`: the count the user has already been shown, or the count once the center had read its
  // stored conflicts (`based`): the cold start restores those after this mounts, and they open nothing.
  const [state, setState] = useState(() => ({ shown: false, seen: count, based: loaded }));
  let next = state;
  if (!next.based && (count !== next.seen || loaded)) next = { ...next, seen: count, based: loaded };
  // Resolved conflicts lower the mark, so the next new one shows again.
  if (count < next.seen) next = { ...next, seen: count };
  if (count > next.seen && (next.shown || editing === 0)) next = { ...next, shown: true, seen: count };
  if (next !== state) setState(next);

  const open = useCallback(() => {
    setState((s) => ({ ...s, shown: true, seen: center.getSnapshot().conflicts.length }));
  }, [center]);
  const close = useCallback(() => {
    const now = center.getSnapshot().conflicts.length;
    setState((s) => ({ ...s, shown: false, seen: Math.max(s.seen, now) }));
  }, [center]);
  return { count, shown: next.shown, open, close };
}
