import type { SyncStore } from './store';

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

/** What one write consists of. `written` runs only after the batch was stored. */
export interface WriteBatch {
  puts: { key: string; value: unknown }[];
  deletes: string[];
  written?: () => void;
}

export interface WriteBehindOptions {
  /** Builds the batch for the marked tokens from the owner's state at write time. */
  build(tokens: readonly string[]): WriteBatch;
  /** Every failed write (with its error), and the first success after failures (`undefined`). */
  onFailure?(error: unknown): void;
  timers?: Timers;
  /** Retry delay after the first failure, doubling up to `maxDelay`. Defaults 1 s and 30 s. */
  minDelay?: number;
  maxDelay?: number;
}

/**
 * A write-behind queue for an owner's records in a `SyncStore` (docs/architecture.md, "Local storage";
 * docs/behaviour-rules.md, "Store before send"). The owner marks opaque tokens as changed; the
 * tokens marked in one synchronous turn are written as one atomic batch in the next microtask,
 * after the previous batch. A failed batch keeps its tokens and is retried with backoff until it
 * succeeds. `persisted()` resolves only when every marked token was stored, so an owner can hold a
 * request until its state is on disk.
 */
export class WriteBehind {
  private readonly marked = new Set<string>();
  private scheduled = false;
  /** Batches scheduled or being written. */
  private busy = 0;
  private tail: Promise<void> = Promise.resolve();
  private waiters: (() => void)[] = [];
  /** `settle()` callers, told the outcome of the next write. */
  private attempts: ((stored: boolean) => void)[] = [];
  private delay: number;
  private cancelRetry: (() => void) | null = null;
  private failed = false;
  /** `dispose()` was called: nothing more is written. */
  private closed = false;
  private readonly timers: Timers;
  private readonly minDelay: number;
  private readonly maxDelay: number;

  constructor(
    private readonly store: SyncStore,
    private readonly options: WriteBehindOptions,
  ) {
    this.timers = options.timers ?? realTimers;
    this.minDelay = options.minDelay ?? 1000;
    this.maxDelay = options.maxDelay ?? 30_000;
    this.delay = this.minDelay;
  }

  /** The token's state changed: it is written with the next batch. */
  mark(token: string): void {
    if (this.closed) return;
    this.marked.add(token);
    this.schedule();
  }

  /** Every marked token is stored (checked synchronously, e.g. right before sending a request). */
  get idle(): boolean {
    return this.busy === 0 && this.marked.size === 0;
  }

  /** The last write failed (it is retried). */
  get failing(): boolean {
    return this.failed;
  }

  /** Tokens marked and not yet in a write (after a failure: the failed batch's, waiting for the retry). */
  get waiting(): number {
    return this.marked.size;
  }

  /** Resolves when every token marked so far is stored; waits through failures and retries. */
  persisted(): Promise<void> {
    if (this.idle || this.closed) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /**
   * Waits for at most one write attempt, never for a retry: true when it stored its batch (or
   * nothing was pending; check `idle` for later marks), false when it failed (or failed tokens wait
   * for the retry timer). Lets an owner hold a
   * request until its state is stored without hanging while the store keeps failing.
   */
  settle(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    if (this.idle) return Promise.resolve(true);
    if (this.busy === 0) return Promise.resolve(false); // failed tokens wait for the retry
    return new Promise((resolve) => this.attempts.push(resolve));
  }

  /**
   * The owner is gone: the pending retry stops and nothing more is written (a batch already being
   * stored finishes). Marked tokens stay unwritten; `persisted()` waiters are released and `settle()`
   * answers false.
   */
  dispose(): void {
    this.closed = true;
    this.stopRetry();
    this.marked.clear();
    if (this.busy === 0) for (const resolve of this.waiters.splice(0)) resolve();
  }

  private stopRetry() {
    this.cancelRetry?.();
    this.cancelRetry = null;
  }

  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    this.busy++;
    this.tail = this.tail.then(() => this.write());
  }

  private async write(): Promise<void> {
    this.scheduled = false;
    const tokens = [...this.marked];
    this.marked.clear();
    let stored = false;
    try {
      if (this.closed) return;
      const batch = this.options.build(tokens);
      if (batch.puts.length || batch.deletes.length) await this.store.batch(batch.puts, batch.deletes);
      batch.written?.();
      stored = true;
      this.delay = this.minDelay;
      this.stopRetry();
      if (this.failed) {
        this.failed = false;
        if (!this.closed) this.options.onFailure?.(undefined);
      }
    } catch (error) {
      if (this.closed) return;
      for (const token of tokens) this.marked.add(token);
      this.failed = true;
      this.retryLater();
      this.options.onFailure?.(error);
    } finally {
      this.busy--;
      for (const resolve of this.attempts.splice(0)) resolve(stored);
      if (this.idle) for (const resolve of this.waiters.splice(0)) resolve();
    }
  }

  private retryLater() {
    if (this.cancelRetry) return;
    const ms = this.delay;
    this.delay = Math.min(this.delay * 2, this.maxDelay);
    this.cancelRetry = this.timers.set(() => {
      this.cancelRetry = null;
      if (this.marked.size) this.schedule();
    }, ms);
  }
}
