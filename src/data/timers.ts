/** Schedules `fn` after `ms`; returns a cancel function. Injectable for tests. */
export interface Timers {
  set(fn: () => void, ms: number): () => void;
}

/** `setTimeout` and `clearTimeout`. */
export const realTimers: Timers = {
  set(fn, ms) {
    const handle = setTimeout(fn, ms);
    return () => clearTimeout(handle);
  },
};
