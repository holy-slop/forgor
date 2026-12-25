import { HttpError, OfflineError } from '../../errors';
import type { BoardListing } from '../../deck/tagEdits';
import { ManualConnectivity } from '../connectivity';
import { SyncScheduler, type SyncParticipants } from '../scheduler';

/**
 * E1: the scheduler owns every sync trigger and runs one ordered pass at a time (docs/architecture.md,
 * "Sync passes", run order steps 1–6).
 */

const LISTING: BoardListing = { boards: [], since: 0 };

interface Board {
  name: string;
  pending: number;
  /** False: never loaded (opened offline without a cache). */
  loadedOnce?: boolean;
}

function setup(options: { online?: boolean; boards?: Board[] } = {}) {
  const calls: string[] = [];
  /** Step name -> what it throws on its next call. */
  const failures = new Map<string, unknown>();
  /** Step name -> a gate the step waits on. */
  const gates = new Map<string, Promise<void>>();
  const step = (name: string) => async () => {
    calls.push(name);
    const gate = gates.get(name);
    if (gate) await gate;
    const failure = failures.get(name);
    if (failure) {
      failures.delete(name);
      throw failure;
    }
  };
  /** `stalled`: work waits after a failure a retry may get past; `deck`: Deck work is pending. */
  const work = { stalled: false, deck: false };
  const boards = (options.boards ?? []).map((b) => ({
    flush: jest.fn(step(`board ${b.name} flush`)),
    refresh: jest.fn(step(`board ${b.name} refresh`)),
    getSnapshot: () => ({ pending: b.pending, loadedOnce: b.loadedOnce ?? true }),
  }));
  const participants: SyncParticipants = {
    collections: { flush: jest.fn(step('collections')) },
    store: {
      refresh: jest.fn(async (o: { full?: boolean; due?: boolean }) => {
        await step(`lists${o.full ? ' full' : ''}`)();
        expect(o.due).toBe(false); // due items are step 6
      }),
      flush: jest.fn(step('lists flush')),
      runQueued: jest.fn(step('queue')),
    },
    boards: {
      refresh: jest.fn(async (o: { full?: boolean }) => {
        await step(`boards${o.full ? ' full' : ''}`)();
        return LISTING;
      }),
      flush: jest.fn(step('board creates')),
    },
    boardControllers: () => boards,
    replayTagEdits: jest.fn(async (listing: BoardListing) => {
      expect(listing).toBe(LISTING);
      await step('tag edits')();
    }),
    refreshDue: jest.fn(step('due')),
    stalled: () => work.stalled,
    deckPending: () => work.deck,
  };
  const connectivity = new ManualConnectivity(options.online);
  let time = new Date('2026-12-24T10:00:00Z').getTime();
  const clock = {
    advance: async (ms: number) => {
      time += ms;
      await jest.advanceTimersByTimeAsync(ms);
    },
  };
  const scheduler = new SyncScheduler(participants, connectivity, { now: () => new Date(time) });
  /** Starts it; the launch pass is done and forgotten. */
  const started = async () => {
    scheduler.start();
    await clock.advance(0);
    calls.length = 0;
  };
  return { scheduler, participants, connectivity, calls, failures, gates, work, clock, started };
}

/** A promise the test opens by hand. */
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

const PASS = ['collections', 'lists', 'lists flush', 'queue', 'boards', 'board creates', 'tag edits', 'due'];
/** An edit's pass without Deck work: the lists only. */
const EDIT_PASS = ['collections', 'lists', 'lists flush', 'queue'];

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('runs one pass in run order when connectivity goes online (steps 1–6)', async () => {
  const s = setup({ boards: [{ name: 'a', pending: 2 }, { name: 'b', pending: 0 }] });
  s.scheduler.start();
  await s.clock.advance(0);
  s.calls.length = 0; // the launch pass
  s.connectivity.set(false);
  s.connectivity.set(true);
  await s.clock.advance(0);
  expect(s.calls).toEqual([
    'collections', 'lists', 'lists flush', 'queue', 'boards', 'board creates', 'tag edits',
    // Only the board with pending ops: its queue, then a read of it.
    'board a flush', 'board a refresh',
    'due',
  ]);
  expect(s.scheduler.getSnapshot()).toMatchObject({ running: false, offline: false });
});

it('a live board never loaded (opened offline without a cache) is read in step 5, without a flush', async () => {
  const s = setup({ boards: [{ name: 'a', pending: 0, loadedOnce: false }, { name: 'b', pending: 0 }] });
  await s.started();
  s.connectivity.set(false);
  s.connectivity.set(true);
  await s.clock.advance(0);
  expect(s.calls).toEqual([...PASS.slice(0, -1), 'board a refresh', 'due']);
});

it('the launch pass is full and waits for the cold start (`ready`)', async () => {
  const s = setup();
  const hydrated = gate();
  const scheduler = new SyncScheduler(s.participants, s.connectivity, { ready: () => hydrated.promise });
  scheduler.start();
  await s.clock.advance(0);
  expect(s.calls).toEqual([]);
  expect(scheduler.getSnapshot().running).toBe(true);
  hydrated.open();
  await s.clock.advance(0);
  expect(s.calls).toEqual(['collections', 'lists full', 'lists flush', 'queue', 'boards full', 'board creates', 'tag edits', 'due']);
  expect(scheduler.getSnapshot().lastFullAt).toBeDefined();
  scheduler.dispose();
});

it('three triggers during a pass give exactly one follow-up, full if any asked for it (Review Focus 5)', async () => {
  const s = setup({ online: true });
  await s.started(); // the edit trigger listens
  const slow = gate();
  s.gates.set('lists', slow.promise);
  const first = s.scheduler.run();
  await s.clock.advance(0);
  const a = s.scheduler.run();
  const b = s.scheduler.run({ full: true });
  s.scheduler.noteEdit();
  await s.clock.advance(300);
  const c = s.scheduler.run();
  s.gates.delete('lists');
  slow.open();
  await Promise.all([first, a, b, c]);
  expect(s.calls).toEqual([...PASS, ...PASS.map((step) => (step === 'lists' || step === 'boards' ? `${step} full` : step))]);
  await s.clock.advance(1000);
  expect(s.calls).toHaveLength(PASS.length * 2);
});

it('a caller that joins gets the pass already running; with none running it starts one', async () => {
  const s = setup({ online: true });
  const first = s.scheduler.run({ full: true });
  const joined = s.scheduler.run({ join: true });
  await Promise.all([first, joined]);
  expect(s.calls).toHaveLength(PASS.length);
  await s.scheduler.run({ join: true });
  expect(s.calls).toHaveLength(PASS.length * 2);
});

it('offline failures set offline and schedule the backoff: 5, 10, 20 s', async () => {
  const s = setup({ online: true });
  await s.started();
  s.failures.set('lists', new OfflineError());
  await s.scheduler.run();
  expect(s.scheduler.getSnapshot().offline).toBe(true);
  // The other steps still ran.
  expect(s.calls).toEqual(PASS);

  const passes = () => s.calls.filter((c) => c === 'collections').length;
  s.failures.set('boards', new OfflineError());
  await s.clock.advance(4999);
  expect(passes()).toBe(1);
  await s.clock.advance(1);
  expect(passes()).toBe(2);
  s.failures.set('due', new OfflineError());
  await s.clock.advance(9999);
  expect(passes()).toBe(2);
  await s.clock.advance(1);
  expect(passes()).toBe(3);
  await s.clock.advance(19999);
  expect(passes()).toBe(3);
  await s.clock.advance(1);
  expect(passes()).toBe(4);
  // That pass met no offline failure: offline ends and the backoff stops.
  expect(s.scheduler.getSnapshot().offline).toBe(false);
  await s.clock.advance(600_000);
  expect(passes()).toBe(4);
});

it('the backoff doubles up to 5 minutes and resets after a pass without offline failures', async () => {
  const s = setup({ online: true });
  await s.started();
  const passes = () => s.calls.filter((c) => c === 'collections').length;
  const delays: number[] = [];
  for (let i = 0; i < 9; i++) {
    s.failures.set('lists', new OfflineError());
    if (i === 0) await s.scheduler.run();
    else {
      const before = passes();
      let waited = 0;
      while (passes() === before) {
        await s.clock.advance(1000);
        waited += 1000;
      }
      delays.push(waited / 1000);
    }
  }
  expect(delays).toEqual([5, 10, 20, 40, 80, 160, 300, 300]);
  // The last failure scheduled 300 s; this pass succeeds and the next failure starts at 5 s again.
  await s.clock.advance(300_000);
  expect(s.scheduler.getSnapshot().offline).toBe(false);
  s.failures.set('lists', new OfflineError());
  await s.scheduler.run();
  const before = passes();
  await s.clock.advance(5000);
  expect(passes()).toBe(before + 1);
});

it('other failures are no offline state and schedule nothing', async () => {
  const s = setup({ online: true });
  await s.started();
  s.failures.set('boards', new HttpError('Not Found', 404));
  await s.scheduler.run();
  expect(s.calls).toEqual(PASS.filter((c) => c !== 'tag edits')); // no listing: nothing to replay over
  expect(s.scheduler.getSnapshot().offline).toBe(false);
  await s.clock.advance(600_000);
  expect(s.calls).toHaveLength(PASS.length - 1);
});

it('an offline failure reported outside a pass (a worker) sets offline and schedules the backoff', async () => {
  const s = setup({ online: true });
  await s.started();
  s.scheduler.noteFailure(new OfflineError());
  s.scheduler.noteFailure(new HttpError('Forbidden', 403)); // not offline: ignored
  expect(s.scheduler.getSnapshot().offline).toBe(true);
  await s.clock.advance(4999);
  expect(s.calls).toEqual([]);
  await s.clock.advance(1);
  expect(s.calls).toEqual(PASS);
  expect(s.scheduler.getSnapshot().offline).toBe(false);
});

it('with nothing waiting an offline failure still probes, so the offline line ends (review M1)', async () => {
  const s = setup({ online: true });
  await s.started();
  s.failures.set('lists', new OfflineError());
  await s.scheduler.run();
  expect(s.scheduler.getSnapshot().offline).toBe(true);
  await s.clock.advance(5000);
  expect(s.calls).toEqual([...PASS, ...PASS]);
  expect(s.scheduler.getSnapshot().offline).toBe(false);
  await s.clock.advance(600_000);
  expect(s.calls).toHaveLength(PASS.length * 2);
});

it('while the device is known offline the backoff runs no pass; going online does', async () => {
  const s = setup({ online: true });
  await s.started();
  s.failures.set('lists', new OfflineError());
  await s.scheduler.run();
  s.calls.length = 0;
  s.connectivity.set(false);
  await s.clock.advance(600_000);
  expect(s.calls).toEqual([]);
  s.connectivity.set(true);
  await s.clock.advance(0);
  expect(s.calls).toEqual(PASS);
  s.scheduler.dispose();
});

it('work stalled after a failure that is not offline (a Deck 503, a conflict not stored) arms the backoff (review I1)', async () => {
  const s = setup({ online: true });
  await s.started();
  const passes = () => s.calls.filter((c) => c === 'collections').length;
  s.work.stalled = true;
  await s.scheduler.run();
  expect(s.scheduler.getSnapshot().offline).toBe(false); // not offline: no status line
  await s.clock.advance(4999);
  expect(passes()).toBe(1);
  await s.clock.advance(1);
  expect(passes()).toBe(2);
  await s.clock.advance(10_000); // still stalled: doubled
  expect(passes()).toBe(3);
  s.work.stalled = false;
  await s.clock.advance(20_000); // that pass got through: the backoff ends
  expect(passes()).toBe(4);
  await s.clock.advance(600_000);
  expect(passes()).toBe(4);
  // Stalled again later: from 5 s again.
  s.work.stalled = true;
  await s.scheduler.run();
  s.work.stalled = false;
  await s.clock.advance(5000);
  expect(passes()).toBe(6);
  s.scheduler.dispose();
});

it('refused or held work (it waits for the user) arms no timer', async () => {
  const s = setup({ online: true });
  await s.started();
  s.failures.set('boards', new HttpError('Forbidden', 403));
  await s.scheduler.run(); // stalled() is false: nothing a retry gets past
  expect(jest.getTimerCount()).toBe(0);
  s.scheduler.dispose();
});

it('one launch pass: the device found online after a clean launch pass runs no second one (review M3)', async () => {
  const s = setup(); // unknown at launch
  s.scheduler.start();
  await s.clock.advance(0);
  expect(s.calls).toHaveLength(PASS.length);
  s.connectivity.set(true);
  await s.clock.advance(0);
  expect(s.calls).toHaveLength(PASS.length);
  // Offline for real, then online: that runs.
  s.connectivity.set(false);
  s.connectivity.set(true);
  await s.clock.advance(0);
  expect(s.calls).toHaveLength(PASS.length * 2);
  s.scheduler.dispose();
});

it('an edit-only pass skips the board listing and the due items while no Deck work is pending (review M5)', async () => {
  const s = setup({ online: true, boards: [{ name: 'a', pending: 0 }] });
  await s.started();
  s.scheduler.noteEdit();
  await s.clock.advance(300);
  expect(s.calls).toEqual(EDIT_PASS);
  s.calls.length = 0;
  s.work.deck = true;
  s.scheduler.noteEdit();
  await s.clock.advance(300);
  expect(s.calls).toEqual(PASS);
  s.calls.length = 0;
  // Joined by any other trigger, the pass is a whole one.
  s.work.deck = false;
  const slow = gate();
  s.gates.set('queue', slow.promise);
  const first = s.scheduler.run();
  await s.clock.advance(0);
  s.scheduler.noteEdit();
  await s.clock.advance(300);
  const other = s.scheduler.run();
  s.gates.delete('queue');
  slow.open();
  await Promise.all([first, other]);
  expect(s.calls).toEqual([...PASS, ...PASS]);
  s.scheduler.dispose();
});

it('going online cancels the backoff and runs at once', async () => {
  const s = setup({ online: true });
  s.failures.set('lists', new OfflineError());
  await s.scheduler.run();
  s.scheduler.start();
  await s.clock.advance(0);
  s.calls.length = 0; // the launch pass (no failure: offline ended)
  s.failures.set('lists', new OfflineError());
  await s.scheduler.run();
  s.calls.length = 0;
  s.connectivity.set(false);
  expect(s.scheduler.getSnapshot().offline).toBe(true);
  s.connectivity.set(true);
  await s.clock.advance(0);
  expect(s.calls).toEqual(PASS);
  expect(s.scheduler.getSnapshot().offline).toBe(false);
  await s.clock.advance(600_000);
  expect(s.calls).toEqual(PASS);
  s.scheduler.dispose();
});

it('known offline: the status is offline before any failure, and edits wait for the online transition', async () => {
  const s = setup({ online: false });
  s.scheduler.start();
  await s.clock.advance(0);
  s.calls.length = 0;
  expect(s.scheduler.getSnapshot().offline).toBe(true);
  s.scheduler.noteEdit();
  await s.clock.advance(1000);
  expect(s.calls).toEqual([]);
  s.connectivity.set(true);
  await s.clock.advance(0);
  expect(s.calls).toEqual(PASS);
  s.scheduler.dispose();
});

it('going online during a pass asks for a follow-up only when that pass already met an offline failure', async () => {
  const s = setup();
  s.scheduler.start();
  await s.clock.advance(0);
  s.calls.length = 0;
  s.connectivity.set(false);

  const slow = gate();
  s.gates.set('queue', slow.promise);
  const clean = s.scheduler.run();
  await s.clock.advance(0);
  s.connectivity.set(true); // nothing failed yet: the pass's later requests go out online
  slow.open();
  await clean;
  await s.clock.advance(0);
  expect(s.calls).toEqual(PASS);

  s.calls.length = 0;
  s.connectivity.set(false);
  const again = gate();
  s.gates.set('queue', again.promise);
  s.failures.set('lists', new OfflineError());
  const failing = s.scheduler.run();
  await s.clock.advance(0);
  s.connectivity.set(true);
  again.open();
  s.gates.delete('queue');
  await failing;
  await s.clock.advance(0);
  expect(s.calls).toEqual([...PASS, ...PASS]);
  s.scheduler.dispose();
});

it('before `start` only explicit runs go out: edits and offline failures schedule nothing', async () => {
  const s = setup({ online: true });
  s.scheduler.noteEdit();
  s.scheduler.noteFailure(new OfflineError());
  s.failures.set('lists', new OfflineError());
  await s.scheduler.run();
  expect(s.scheduler.getSnapshot().offline).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});

it('local edits run one pass 300 ms after the last of them', async () => {
  const s = setup({ online: true });
  await s.started();
  s.scheduler.noteEdit();
  await s.clock.advance(200);
  s.scheduler.noteEdit();
  await s.clock.advance(299);
  expect(s.calls).toEqual([]);
  await s.clock.advance(1);
  expect(s.calls).toEqual(EDIT_PASS);
});

it('foreground: a full pass when the last full one is 5 minutes old (or none), else a quick one', async () => {
  const s = setup({ online: true });
  s.scheduler.foreground();
  await s.clock.advance(0);
  expect(s.calls).toContain('lists full');
  s.calls.length = 0;
  await s.clock.advance(299_000);
  s.scheduler.foreground();
  await s.clock.advance(0);
  expect(s.calls).toEqual(PASS);
  s.calls.length = 0;
  await s.clock.advance(1000);
  s.scheduler.foreground();
  await s.clock.advance(0);
  expect(s.calls).toContain('lists full');
});

it('a full pass that met an offline failure does not count as the last full one', async () => {
  const s = setup({ online: true });
  s.failures.set('lists full', new OfflineError());
  await s.scheduler.run({ full: true });
  expect(s.scheduler.getSnapshot().lastFullAt).toBeUndefined();
});

it('notifies subscribers when the snapshot changes', async () => {
  const s = setup({ online: true });
  const seen: boolean[] = [];
  s.scheduler.subscribe(() => seen.push(s.scheduler.getSnapshot().running));
  await s.scheduler.run();
  expect(seen).toEqual([true, false]);
});

it('dispose stops every timer and every trigger', async () => {
  const s = setup({ online: true });
  s.scheduler.start();
  await s.clock.advance(0);
  s.calls.length = 0;
  s.failures.set('lists', new OfflineError());
  await s.scheduler.run();
  s.calls.length = 0;
  s.scheduler.noteEdit();
  s.scheduler.dispose();
  s.connectivity.set(false);
  s.connectivity.set(true);
  s.scheduler.foreground();
  await s.scheduler.run();
  await s.clock.advance(600_000);
  expect(s.calls).toEqual([]);
  expect(jest.getTimerCount()).toBe(0);
});
