/**
 * The retirement deadline of a text field that keeps the keyboard while its successor takes focus
 * (see "Keyboard hand-off between rows" in docs/expo-ui.md). A retiring field stays mounted until
 * the new one reports focus; if focus never arrives, `onExpire` runs after `fallbackMs`.
 *
 * Plain object, no React: the hooks create it in a `useState` initializer.
 */
export interface Retirement {
  /** Starts (or restarts) the deadline of `id`; `onExpire` runs if no field reports focus in time. */
  retire(id: string, onExpire?: (id: string) => void): void;
  /** A field took focus: every retiring field is released and its deadline cancelled. */
  focused(id: string): void;
  /** Cancels the deadline of `id` without releasing the others. */
  cancel(id: string): void;
  /** The ids whose deadline is still running. */
  pending(): string[];
  /** Cancels every deadline (the object can be used again). */
  dispose(): void;
}

export function createRetirement({ fallbackMs }: { fallbackMs: number }): Retirement {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const cancel = (id: string) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
  };
  const dispose = () => {
    for (const id of [...timers.keys()]) cancel(id);
  };
  return {
    retire(id, onExpire) {
      cancel(id);
      timers.set(id, setTimeout(() => {
        timers.delete(id);
        onExpire?.(id);
      }, fallbackMs));
    },
    focused: dispose,
    cancel,
    pending: () => [...timers.keys()],
    dispose,
  };
}

/** The fallback both keyboard hand-offs (task rows, board cards) use. */
export const RETIRE_FALLBACK_MS = 800;
