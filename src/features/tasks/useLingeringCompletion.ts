import { useCallback, useState } from 'react';

const LINGER_MS = 1500;

/**
 * Like Reminders: a task completed while Show Completed is off stays visible for 1.5 s, then
 * hides. Returns the uids to keep visible (`flattenVisible`'s `keepVisible`) and `linger(uid)`.
 */
export function useLingeringCompletion(): [ReadonlySet<string>, (uid: string) => void] {
  const [lingering, setLingering] = useState<ReadonlySet<string>>(new Set());
  const linger = useCallback((uid: string) => {
    setLingering((s) => new Set(s).add(uid));
    setTimeout(() => {
      setLingering((s) => {
        const next = new Set(s);
        next.delete(uid);
        return next;
      });
    }, LINGER_MS);
  }, []);
  return [lingering, linger];
}
