import { useSyncExternalStore } from 'react';

import { localDayOf } from '../model';
import { isOverdue } from '../model/due';
import { onForeground } from '../platform/appState';
import { hourCycle } from './hourCycle';

const listeners = new Set<() => void>();
let stop: (() => void) | undefined;

/** One timer for all rows, to the next midnight. The app coming back, maybe on another day, counts as well. */
function start() {
  let timer: ReturnType<typeof setTimeout>;
  const tell = () => {
    clearTimeout(timer);
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    timer = setTimeout(tell, midnight.getTime() - Date.now());
    for (const listener of [...listeners]) listener();
  };
  const leave = onForeground(tell);
  tell();
  return () => {
    clearTimeout(timer);
    leave();
  };
}

function subscribe(listener: () => void) {
  stop ??= start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    stop?.();
    stop = undefined;
  };
}

/**
 * What the clock says about the date in a memoised row, which is drawn again when that changes. The words for
 * it depend on nothing but the day. It is asked at each change of the list, too.
 */
export function useDueClock(due: string | null | undefined, done: boolean): string {
  return useSyncExternalStore(subscribe, () => {
    if (!due) return '';
    const now = new Date();
    return [localDayOf(now), hourCycle(), !done && isOverdue(due, now)].join();
  });
}
