import { errorCategory } from '../errorText';
import { ManualConnectivity, type Connectivity } from './connectivity';
import { realTimers, type Timers } from '../timers';

/** What one sync pass drives: the engine (`SyncEngine.run`), or a spy in tests. */
export interface SyncTarget {
  /** One pass. Never rejects; reports each failed step (the scheduler logs `sync: <step> failed: <category>` and counts offline). */
  run(options: { full: boolean; edit: boolean }, report: (step: string, error: unknown) => void): Promise<void>;
  /** Work waits after a failure another try may get past: the backoff retries it. */
  stalled?(): boolean;
}

export interface SyncSnapshot {
  /** The device is known offline, or the last offline failure has not been followed by a clean pass. */
  offline: boolean;
  /** The server refused the sign-in (401): sync is paused until Sign In Again connects anew. */
  auth: boolean;
  running: boolean;
  /** When the last full pass without an offline failure started (ISO). */
  lastFullAt?: string;
}

export interface SyncOptions {
  now?: () => Date;
  /** The edit debounce and the backoff (real timers by default). */
  timers?: Timers;
  /** Each pass waits for it first: the cold start (restored records) comes before any request. */
  ready?: () => Promise<unknown>;
  /** Never receives task contents, URLs or raw error messages. */
  log?: (message: string) => void;
}

export interface RunOptions {
  /** Reads every list and caches every changed board (launch, foreground after 5 min, pull-to-refresh). */
  full?: boolean;
  /** A pass already running (or queued) will do: none is added. With none running, one starts. */
  join?: boolean;
}

const EDIT_DEBOUNCE_MS = 300;
const BACKOFF_MIN_MS = 5_000;
const BACKOFF_MAX_MS = 300_000;
/** Foreground after this long without a full pass runs a full one (decision 11, docs/conflicts.md). */
const FULL_AFTER_MS = 5 * 60_000;

/** Cancels a timer (`Timers.set`). */
type Timer = () => void;

interface FollowUp {
  full: boolean;
  edit: boolean;
  promise: Promise<void>;
  resolve: (pass: Promise<void>) => void;
}

/**
 * Owns every sync trigger and runs one ordered pass at a time (docs/architecture.md, "Sync passes"):
 *
 * - Triggers (once `start` was called): `start` (the launch pass, full), connectivity going from
 *   offline or unknown to online (not after a clean pass while it was unknown: launch runs one
 *   pass), `foreground` (full when the last full pass is 5 minutes old), local edits (`noteEdit`,
 *   debounced 300 ms; skipped while the device is known offline: going online runs), explicit
 *   `run` (pull-to-refresh is full), and a backoff timer (5 s doubling to 5 min) after a pass that
 *   met an offline failure (a probe too with nothing waiting, so the offline state ends) or left
 *   work stalled (`stalled`). A clean pass resets it; it runs no pass while the device is known
 *   offline. Refused and held work waits for the user and arms nothing.
 * - An edit's own pass is told so (`edit`): the target may skip work an edit can't have made; joined
 *   by any other trigger it is a whole pass.
 * - One pass at a time: requests during a pass queue exactly one follow-up (full if any asked for
 *   it), which starts after it; `join` takes the running pass instead. Going online during a pass
 *   asks for a follow-up only if that pass already met an offline failure (its other requests went
 *   out online).
 * - `offline` is the connected backend's one offline state (the backoff's; never shown): set by an offline failure
 *   (`noteFailure`, or a step the target reports with one: `errorCategory(err) === 'offline'`) or by the
 *   device being known offline; cleared by a pass that meets no offline failure. Other failures
 *   are the engine's refusals (Sync Issues).
 * - `auth`: a sign-in failure (401, `errorCategory(err) === 'auth'`) reported in a pass or noted by a
 *   worker. It pauses sync quietly: from then on no pass starts, whatever asks (a follow-up queued
 *   meanwhile is dropped), and it arms no backoff. Sign In Again connects anew with a new scheduler.
 *   A pass that met it and also an offline failure leaves it set.
 * - Run order: the target's pass (`SyncEngine.run`). A failing step doesn't stop the others.
 */
export class SyncScheduler {
  private readonly listeners = new Set<() => void>();
  private snapshot: SyncSnapshot;
  private current: Promise<void> | null = null;
  private followUp: FollowUp | null = null;
  /** Offline failures noted so far, and when the running pass started. */
  private failures = 0;
  private passStart = 0;
  /** An offline failure was not yet followed by a clean pass. */
  private failing = false;
  /** The server refused the sign-in: sync is paused (no pass starts) for this scheduler's life. */
  private auth = false;
  private delay = BACKOFF_MIN_MS;
  private backoff: Timer | undefined;
  private edit: Timer | undefined;
  private lastFull: Date | undefined;
  private online: boolean | undefined;
  /** A clean pass ran since the device was last known offline: going online needs no new one. */
  private fresh = false;
  private unsubscribe: (() => void) | undefined;
  private started = false;
  private disposed = false;
  private readonly now: () => Date;
  private readonly timers: Timers;

  constructor(
    private readonly target: SyncTarget,
    private readonly connectivity: Connectivity = new ManualConnectivity(true),
    private readonly options: SyncOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.timers = options.timers ?? realTimers;
    this.online = connectivity.online;
    this.snapshot = this.compute();
  }

  // -- store protocol (useSyncExternalStore) ---------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): SyncSnapshot => this.snapshot;

  private compute(): SyncSnapshot {
    return {
      offline: this.failing || this.online === false,
      auth: this.auth,
      running: this.current !== null,
      ...(this.lastFull ? { lastFullAt: this.lastFull.toISOString() } : {}),
    };
  }

  private publish() {
    const next = this.compute();
    const prev = this.snapshot;
    if (next.offline === prev.offline && next.auth === prev.auth && next.running === prev.running &&
      next.lastFullAt === prev.lastFullAt) return;
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener();
  }

  // -- triggers --------------------------------------------------------------------------------

  /**
   * Listens to connectivity from now on and runs the launch pass (full). Call once. Before it only
   * explicit `run`s go out: edits and offline failures schedule nothing.
   */
  start(): void {
    if (this.disposed || this.unsubscribe) return;
    this.started = true;
    this.unsubscribe = this.connectivity.subscribe((online) => this.connectivityChanged(online));
    this.connectivityChanged(this.connectivity.online);
    void this.run({ full: true });
  }

  private connectivityChanged(online: boolean | undefined) {
    if (this.disposed) return;
    const was = this.online;
    this.online = online;
    if (online === false) this.fresh = false;
    this.publish();
    if (online !== true || was === true) return;
    // Known online after a clean pass (launch: expo-network answered late): nothing waited for it.
    if (this.fresh && !this.current) return;
    // Back online: what waited goes now.
    this.cancelBackoff();
    this.delay = BACKOFF_MIN_MS;
    if (this.current && this.failures === this.passStart) return;
    void this.run();
  }

  /**
   * Runs a pass (resolves when it, or the follow-up it joined, is done; never rejects). During a
   * pass it queues the one follow-up instead; `join` takes the running one.
   */
  run(options: RunOptions = {}): Promise<void> {
    return this.request(options.full ?? false, false, options.join ?? false);
  }

  /** `edit`: only a local edit asks (the pass may skip the boards and due items). */
  private request(full: boolean, edit: boolean, join = false): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.auth) return this.current && join ? this.current : Promise.resolve(); // paused until Sign In Again
    if (!this.current) return this.begin(full, edit);
    if (join) return this.followUp?.promise ?? this.current;
    if (this.followUp) {
      this.followUp.full ||= full;
      this.followUp.edit &&= edit;
      return this.followUp.promise;
    }
    let resolve!: (pass: Promise<void>) => void;
    const promise = new Promise<void>((r) => (resolve = r));
    this.followUp = { full, edit, promise, resolve };
    return promise;
  }

  /** A local edit: one pass 300 ms after the last one (while the device isn't known offline). */
  noteEdit(): void {
    if (this.disposed || !this.started) return;
    this.edit?.();
    this.edit = undefined;
    if (this.online === false || this.auth) return; // going online runs; signed out: paused
    this.edit = this.timers.set(() => {
      this.edit = undefined;
      void this.request(false, true);
    }, EDIT_DEBOUNCE_MS);
  }

  /** The app came to the foreground: full when the last full pass is 5 minutes old (or none). */
  foreground(): void {
    const last = this.lastFull?.getTime();
    void this.run({ full: last === undefined || this.now().getTime() - last >= FULL_AFTER_MS });
  }

  /** A request failed (any worker's too): an offline failure sets `offline` and backs off; a sign-in failure sets `auth`. */
  noteFailure(err: unknown): void {
    if (this.disposed) return;
    const category = errorCategory(err);
    if (category === 'auth') {
      this.auth = true;
      this.publish();
      return;
    }
    if (category !== 'offline') return;
    this.failures++;
    this.failing = true;
    this.fresh = false;
    this.publish();
    // A running pass schedules the backoff when it ends.
    if (!this.current && this.backoff === undefined && !this.auth) this.scheduleBackoff();
  }

  /** Stops every timer and trigger; no pass starts after it. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();
    this.cancelBackoff();
    this.edit?.();
    this.edit = undefined;
    this.followUp?.resolve(Promise.resolve());
    this.followUp = null;
    this.listeners.clear();
  }

  // -- passes ------------------------------------------------------------------------------------

  private begin(full: boolean, edit: boolean): Promise<void> {
    const pass = this.pass(full, edit).finally(() => {
      this.current = null;
      const next = this.followUp;
      this.followUp = null;
      // Started here, so no other caller can start a pass in between.
      if (next) next.resolve(this.disposed || this.auth ? Promise.resolve() : this.begin(next.full, next.edit));
      this.publish();
    });
    this.current = pass;
    this.publish();
    return pass;
  }

  private async pass(full: boolean, edit: boolean): Promise<void> {
    const started = this.now();
    this.passStart = this.failures;
    try {
      await this.options.ready?.();
    } catch {
      // The cold start reports its own trouble; the pass goes on from what there is.
    }
    if (this.disposed) return;
    try {
      await this.target.run({ full, edit }, (name, err) => this.report(name, err));
    } catch (err) {
      // A target that breaks its promise not to reject: the pass still ends, as one failed step.
      this.report('pass', err);
    }
    this.finish(full, started);
  }

  private report(name: string, err: unknown) {
    if (this.disposed) return;
    this.options.log?.(`sync: ${name} failed: ${errorCategory(err)}`);
    this.noteFailure(err);
  }

  private finish(full: boolean, started: Date) {
    if (this.disposed) return;
    const offline = this.failures !== this.passStart;
    const stalled = this.target.stalled?.() ?? false;
    if (this.auth) {
      // Paused until Sign In Again: no backoff (an offline failure still says offline).
      this.failing = offline;
      this.cancelBackoff();
      return;
    }
    if (!offline) {
      this.failing = false;
      this.fresh = this.online !== false;
      if (full) this.lastFull = started;
    } else this.failing = true;
    if (offline || stalled) {
      if (this.backoff === undefined) this.scheduleBackoff();
      return;
    }
    this.delay = BACKOFF_MIN_MS;
    this.cancelBackoff();
  }

  private scheduleBackoff() {
    if (!this.started) return;
    const delay = this.delay;
    this.delay = Math.min(delay * 2, BACKOFF_MAX_MS);
    this.backoff = this.timers.set(() => {
      this.backoff = undefined;
      // Known offline: going online runs the pass.
      if (this.online !== false) void this.run();
    }, delay);
  }

  private cancelBackoff() {
    this.backoff?.();
    this.backoff = undefined;
  }
}
