import { errorCategory } from '../errorText';
import type { DeckBoard } from '../deck/types';
import { ManualConnectivity, type Connectivity } from './connectivity';

/** A live board listing, and the tag-edit commit mark taken before it was asked for. */
export interface BoardListing {
  boards: readonly DeckBoard[];
  since: number;
}

/**
 * What one sync pass drives, in run order (docs/architecture.md, "Sync passes"). Narrow on purpose:
 * the account's runtime passes its own objects, tests pass spies.
 */
export interface SyncParticipants {
  /** Step 1: the lists' own changes (create, fields, delete; a delete waits for the moves leaving it). */
  collections: { flush(): Promise<void> };
  store: {
    /** Steps 2–3: discovery and ctag listing, then each stale list's read (never rejects). */
    refresh(options: { full?: boolean; due?: boolean }): Promise<void>;
    /** Step 3: each list's pending writes, after its read. */
    flush(): Promise<void>;
    /** Step 4: the moves queued offline (FIFO), then the list deletes that waited for them. */
    runQueued(): Promise<void>;
  };
  boards: {
    /** Step 5: the board listing (a full one also caches changed boards). Rejects when unreadable. */
    refresh(options: { full?: boolean }): Promise<BoardListing>;
    /** The boards created here: a board's queue waits for its create. */
    flush(): Promise<void>;
  };
  /**
   * The board controllers made so far: those with pending ops are flushed, then read; those never
   * loaded (opened offline without a cache) are read too.
   */
  boardControllers(): readonly SyncedBoard[];
  /** Tag edits made everywhere without a live board listing, planned again over this one. */
  replayTagEdits?(listing: BoardListing): Promise<unknown>;
  /** Step 6: the Deck due items. */
  refreshDue(): Promise<void>;
  /**
   * Work waits after a failure another try may get past (not offline: e.g. a Deck op after a 5xx,
   * 429 or timeout, a task edit whose conflict couldn't be stored): the backoff retries it. Work that
   * waits for the user (refused, held) is not stalled.
   */
  stalled?(): boolean;
  /**
   * Deck work is waiting (board creates or ops, tag edits to plan again). Without it an edit's pass
   * skips the board listing and the due items. Absent: always.
   */
  deckPending?(): boolean;
}

export interface SyncedBoard {
  flush(): Promise<void>;
  refresh(): Promise<void>;
  getSnapshot(): { pending: number; loadedOnce: boolean };
}

export interface SyncSnapshot {
  /** The device is known offline, or the last offline failure has not been followed by a clean pass. */
  offline: boolean;
  running: boolean;
  /** When the last full pass without an offline failure started (ISO). */
  lastFullAt?: string;
}

export interface SyncOptions {
  now?: () => Date;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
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

type Timer = ReturnType<typeof setTimeout>;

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
 * - An edit's own pass skips the board listing and the due items while no Deck work is pending
 *   (`deckPending`); joined by any other trigger it is a whole pass.
 * - One pass at a time: requests during a pass queue exactly one follow-up (full if any asked for
 *   it), which starts after it; `join` takes the running pass instead. Going online during a pass
 *   asks for a follow-up only if that pass already met an offline failure (its other requests went
 *   out online).
 * - `offline` is the account's one offline state (the backoff's; never shown): set by an offline failure
 *   (`noteFailure`, or a step that rejects with one: `errorCategory(err) === 'offline'`) or by the
 *   device being known offline; cleared by a pass that meets no offline failure. Other failures
 *   are their owners' banners and refusals; 401 pauses stay the `WriteSession`'s.
 * - Run order: (1) the lists' own changes, (2) discovery and ctags, (3) each list read then sent,
 *   (4) queued moves, (5) boards: listing, board creates, tag edits planned over the listing, each
 *   board with pending ops flushed then read, each live board never loaded read, (6) due items.
 *   A failing step doesn't stop the others.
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
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;

  constructor(
    private readonly p: SyncParticipants,
    private readonly connectivity: Connectivity,
    private readonly options: SyncOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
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
      running: this.current !== null,
      ...(this.lastFull ? { lastFullAt: this.lastFull.toISOString() } : {}),
    };
  }

  private publish() {
    const next = this.compute();
    const prev = this.snapshot;
    if (next.offline === prev.offline && next.running === prev.running && next.lastFullAt === prev.lastFullAt) return;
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
    if (this.edit !== undefined) this.clearTimer(this.edit);
    this.edit = undefined;
    if (this.online === false) return; // going online runs
    this.edit = this.setTimer(() => {
      this.edit = undefined;
      void this.request(false, true);
    }, EDIT_DEBOUNCE_MS);
  }

  /** The app came to the foreground: full when the last full pass is 5 minutes old (or none). */
  foreground(): void {
    const last = this.lastFull?.getTime();
    void this.run({ full: last === undefined || this.now().getTime() - last >= FULL_AFTER_MS });
  }

  /** A request failed (any worker's too): an offline failure sets `offline` and backs off. */
  noteFailure(err: unknown): void {
    if (this.disposed || errorCategory(err) !== 'offline') return;
    this.failures++;
    this.failing = true;
    this.fresh = false;
    this.publish();
    // A running pass schedules the backoff when it ends.
    if (!this.current && this.backoff === undefined) this.scheduleBackoff();
  }

  /** Stops every timer and trigger; no pass starts after it. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();
    this.cancelBackoff();
    if (this.edit !== undefined) this.clearTimer(this.edit);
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
      if (next) next.resolve(this.disposed ? Promise.resolve() : this.begin(next.full, next.edit));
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
    const { p } = this;
    await this.step('collections', () => p.collections.flush());
    await this.step('lists', () => p.store.refresh({ full, due: false }));
    await this.step('list writes', () => p.store.flush());
    await this.step('queued moves', () => p.store.runQueued());
    // An edit's own pass: the boards and due items only when Deck work waits (each step
    // skips what has no work).
    if (edit && !full && !(p.deckPending?.() ?? true)) return this.finish(full, started);
    let listing: BoardListing | undefined;
    await this.step('board listing', async () => {
      listing = await p.boards.refresh({ full });
    });
    await this.step('board creates', () => p.boards.flush());
    const replay = p.replayTagEdits;
    if (listing && replay) await this.step('tag edits', () => replay(listing!));
    // Also restored ones nothing kicked at cold start, and ones an offline failure stopped. A board
    // opened offline without a cache loads here once back online.
    const live = p.boardControllers();
    const boards = live.filter((board) => board.getSnapshot().pending > 0);
    const unread = live.filter((board) => !boards.includes(board) && !board.getSnapshot().loadedOnce);
    await Promise.all(boards.map((board) => this.step('board writes', () => board.flush())));
    await Promise.all([...boards, ...unread].map((board) => this.step('board read', () => board.refresh())));
    await this.step('due items', () => p.refreshDue());
    this.finish(full, started);
  }

  private async step(name: string, run: () => Promise<unknown>): Promise<void> {
    if (this.disposed) return;
    try {
      await run();
    } catch (err) {
      this.options.log?.(`sync: ${name} failed: ${errorCategory(err)}`);
      this.noteFailure(err);
    }
  }

  private finish(full: boolean, started: Date) {
    if (this.disposed) return;
    const offline = this.failures !== this.passStart;
    const stalled = this.p.stalled?.() ?? false;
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
    this.backoff = this.setTimer(() => {
      this.backoff = undefined;
      // Known offline: going online runs the pass.
      if (this.online !== false) void this.run();
    }, delay);
  }

  private cancelBackoff() {
    if (this.backoff !== undefined) this.clearTimer(this.backoff);
    this.backoff = undefined;
  }
}

/**
 * A scheduler over a store and board list of their own (screen tests; the demo has its own in
 * data/demo/runtime.ts): always online and never started, so it sets no timers; the store follows
 * its offline state.
 */
export function localSync(
  store: SyncParticipants['store'] & {
    collections: SyncParticipants['collections'];
    refreshDueItems(): Promise<void>;
    followSync(feed: SyncScheduler): unknown;
  },
  boards: SyncParticipants['boards'],
  options: { replay?: SyncParticipants['replayTagEdits'] } = {},
): SyncScheduler {
  const sync = new SyncScheduler(
    {
      collections: store.collections, store, boards, boardControllers: () => [], refreshDue: () => store.refreshDueItems(),
      replayTagEdits: options.replay,
    },
    new ManualConnectivity(true),
  );
  store.followSync(sync);
  return sync;
}
