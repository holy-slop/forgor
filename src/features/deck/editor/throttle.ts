/**
 * Trailing-edge throttle: after `schedule()`, `run` happens once `ms` later, however often
 * `schedule()` is called in between; `flush()` runs a pending call now. `run` computes its own
 * arguments when it fires, so it always sends the latest state. Pure TypeScript.
 */
export interface Throttle {
  schedule(): void;
  /** Run now if a call is pending. Returns whether it ran. */
  flush(): boolean;
  cancel(): void;
}

export function createThrottle(run: () => void, ms: number): Throttle {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const fire = () => {
    timer = null;
    run();
  };
  return {
    schedule() {
      timer ??= setTimeout(fire, ms);
    },
    flush() {
      if (timer === null) return false;
      clearTimeout(timer);
      fire();
      return true;
    },
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
