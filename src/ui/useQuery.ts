import { useState, useSyncExternalStore } from 'react';

import type { StoreState } from '../data/store/types';
import { useWorkspace } from './WorkspaceContext';

/** Keeps the value read last: the same state and selector read it again, an equal value keeps its identity. */
function lastRead<T>() {
  let last: { state: StoreState; select: unknown; value: T } | undefined;
  return (state: StoreState, select: (state: StoreState) => T) => {
    if (last && last.state === state && last.select === select) return last.value;
    const next = select(state);
    const value = last && Object.is(last.value, next) ? last.value : next;
    last = { state, select, value };
    return value;
  };
}

/**
 * Reads `select(state)` from the provided workspace's store and re-renders only when that value
 * changes (`Object.is`): a store change that leaves it the same keeps the previous value. Use the
 * memoized selectors of `src/data/store/selectors.ts` (or select raw tables and indexes) so a
 * derived array keeps its identity while its inputs do.
 */
export function useQuery<T>(select: (state: StoreState) => T): T {
  const { store } = useWorkspace();
  const [read] = useState(lastRead<T>);
  return useSyncExternalStore(store.subscribe, () => read(store.getState(), select));
}
