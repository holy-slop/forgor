import { useLayoutEffect, useRef, useState } from 'react';

/**
 * The functions of an object, the same ones for good, each calling its newest version. Screens make new ones
 * all the time, and with them every row would be drawn again after each key that changes a reminder.
 */
export function useStableCalls<T extends object>(calls: T): T {
  const latest = useRef(calls);
  useLayoutEffect(() => { latest.current = calls; });
  const [stable] = useState(() => Object.fromEntries(Object.entries(calls).flatMap(([name, value]) => typeof value !== 'function' ? [] : [
    [name, (...args: unknown[]) => (latest.current as Record<string, (...args: unknown[]) => unknown>)[name](...args)],
  ])));
  return stable as T;
}
