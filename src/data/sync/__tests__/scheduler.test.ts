import { AuthError, HttpError, OfflineError } from '../../errors';
import { ManualConnectivity } from '../connectivity';
import { SyncScheduler, type SyncTarget } from '../scheduler';

/**
 * E1: the scheduler owns every sync trigger and runs one pass at a time over one `SyncTarget`
 * (docs/architecture.md, "Sync passes"). The steps inside a pass are the engine's.
 */

function setup(options: { online?: boolean; log?: (message: string) => void } = {}) {
  const calls: string[] = [];
  /** Step name -> what the target reports on its next pass. */
  const failures = new Map<string, unknown>();
  /** A gate the next passes wait on. */
  const gates = new Map<string, Promise<void>>();
  /** `stalled`: work waits after a failure a retry may get past. */
  const work = { stalled: false };
  const target: SyncTarget = {
    run: jest.fn(async (o, report) => {
      calls.push(`run${o.full ? ' full' : ''}${o.edit ? ' edit' : ''}`);
      for (const [step, err] of [...failures]) {
        failures.delete(step);
        report(step, err);
      }
      const gate = gates.get('run');
      if (gate) await gate;
    }),
    stalled: () => work.stalled,
  };
  const connectivity = new ManualConnectivity(options.online);
  let time = new Date('2026-12-24T10:00:00Z').getTime();
  const clock = {
    advance: async (ms: number) => {
      time += ms;
      await jest.advanceTimersByTimeAsync(ms);
    },
  };
  const scheduler = new SyncScheduler(target, connectivity, { now: () => new Date(time), log: options.log });
  /** Starts it; the launch pass is done and forgotten. */
  const started = async () => {
    scheduler.start();
    await clock.advance(0);
    calls.length = 0;
  };
  return { scheduler, target, connectivity, calls, failures, gates, work, clock, started };
}

/** A promise the test opens by hand. */
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

const PASS = ['run'];
const EDIT_PASS = ['run edit'];

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('a pass runs when connectivity goes online, and passes edit and full to the target', async () => {
  const s = setup();
  await s.started();
  s.connectivity.set(false);
  s.connectivity.set(true);
  await s.clock.advance(0);
  expect(s.calls).toEqual(['run']);
  expect(s.scheduler.getSnapshot()).toMatchObject({ running: false, offline: false });
  s.calls.length = 0;
  await s.scheduler.run({ full: true });
  expect(s.calls).toEqual(['run full']);
});

it('the launch pass is full and waits for the cold start (`ready`)', async () => {
  const s = setup();
  const hydrated = gate();
  const scheduler = new SyncScheduler(s.target, s.connectivity, { ready: () => hydrated.promise });
  scheduler.start();
  await s.clock.advance(0);
  expect(s.calls).toEqual([]);
  expect(scheduler.getSnapshot().running).toBe(true);
  hydrated.open();
  await s.clock.advance(0);
  expect(s.calls).toEqual(['run full']);
  expect(scheduler.getSnapshot().lastFullAt).toBeDefined();
  scheduler.dispose();
});

it('three triggers during a pass give exactly one follow-up, full if any asked for it (Review Focus 5)', async () => {
  const s = setup({ online: true });
  await s.started(); // the edit trigger listens
  const slow = gate();
  s.gates.set('run', slow.promise);
  const first = s.scheduler.run();
  await s.clock.advance(0);
  const a = s.scheduler.run();
  const b = s.scheduler.run({ full: true });
  s.scheduler.noteEdit();
  await s.clock.advance(300);
  const c = s.scheduler.run();
  s.gates.delete('run');
  slow.open();
  await Promise.all([first, a, b, c]);
  expect(s.calls).toEqual(['run', 'run full']);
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

  const passes = () => s.calls.filter((c) => c.startsWith('run')).length;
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
  const passes = () => s.calls.filter((c) => c.startsWith('run')).length;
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
  expect(s.calls).toEqual(PASS);
  expect(s.scheduler.getSnapshot().offline).toBe(false);
  await s.clock.advance(600_000);
  expect(s.calls).toHaveLength(PASS.length);
});

it('a sign-in failure sets auth (no offline state, no backoff); a pass that ends offline proves nothing', async () => {
  const s = setup({ online: true });
  await s.started();
  expect(s.scheduler.getSnapshot().auth).toBe(false);
  // A pass that ends offline proves nothing about the sign-in: auth set in it stays.
  s.failures.set('lists', new AuthError());
  s.failures.set('tasks', new OfflineError());
  await s.scheduler.run();
  expect(s.scheduler.getSnapshot()).toMatchObject({ auth: true, offline: true });
});

it('while auth is set no pass starts, whatever asks (Sign In Again connects a new scheduler)', async () => {
  const s = setup({ online: true });
  await s.started();
  s.failures.set('lists', new AuthError());
  await s.scheduler.run();
  expect(s.scheduler.getSnapshot()).toMatchObject({ auth: true, offline: false });
  expect(s.calls).toEqual(PASS);
  s.calls.length = 0;
  // Explicit runs, edits, the foreground, going online again and time: nothing runs, quietly.
  await expect(s.scheduler.run({ full: true })).resolves.toBeUndefined();
  s.scheduler.noteEdit();
  s.scheduler.foreground();
  s.connectivity.set(false);
  s.connectivity.set(true);
  await s.clock.advance(600_000);
  expect(s.calls).toEqual([]);
  expect(s.scheduler.getSnapshot()).toMatchObject({ auth: true, running: false });

  // A follow-up asked for during the pass that met the 401 does not run either.
  const t = setup({ online: true });
  await t.started();
  const held = gate();
  t.gates.set('run', held.promise);
  t.failures.set('lists', new AuthError());
  const first = t.scheduler.run();
  await t.clock.advance(0);
  const followUp = t.scheduler.run({ full: true });
  t.gates.delete('run');
  held.open();
  await first;
  await followUp;
  expect(t.calls).toEqual(PASS);

  // A worker's 401 outside a pass sets it too.
  const u = setup({ online: true });
  await u.started();
  u.scheduler.noteFailure(new AuthError());
  expect(u.scheduler.getSnapshot().auth).toBe(true);
  await u.scheduler.run();
  expect(u.calls).toEqual([]);
});

it('uses the timers it is given for the edit debounce and the backoff', async () => {
  const set: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const timers = {
    set(fn: () => void, ms: number) {
      const timer = { fn, ms, cancelled: false };
      set.push(timer);
      return () => { timer.cancelled = true; };
    },
  };
  const s = setup({ online: true });
  const scheduler = new SyncScheduler(s.target, s.connectivity, { timers });
  scheduler.start();
  await s.clock.advance(0);
  s.calls.length = 0;
  scheduler.noteEdit();
  scheduler.noteEdit();
  expect(set.map((t) => [t.ms, t.cancelled])).toEqual([[300, true], [300, false]]);
  set[1].fn();
  await s.clock.advance(0);
  expect(s.calls).toEqual(EDIT_PASS);
  s.failures.set('lists', new OfflineError());
  await scheduler.run();
  expect(set.at(-1)).toMatchObject({ ms: 5_000, cancelled: false });
  scheduler.dispose();
  expect(set.at(-1)!.cancelled).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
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
  const passes = () => s.calls.filter((c) => c.startsWith('run')).length;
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

it('an edit asks for an edit pass; joined by any other trigger the pass is a whole one', async () => {
  const s = setup({ online: true });
  await s.started();
  s.scheduler.noteEdit();
  await s.clock.advance(300);
  expect(s.calls).toEqual(EDIT_PASS);
  s.calls.length = 0;
  const slow = gate();
  s.gates.set('run', slow.promise);
  const first = s.scheduler.run();
  await s.clock.advance(0);
  s.scheduler.noteEdit();
  await s.clock.advance(300);
  const other = s.scheduler.run();
  s.gates.delete('run');
  slow.open();
  await Promise.all([first, other]);
  expect(s.calls).toEqual(['run', 'run']);
  s.scheduler.dispose();
});

it('a step reported offline sets offline and arms the backoff; a later clean pass clears it', async () => {
  const log = jest.fn();
  const s = setup({ online: true, log });
  await s.started();
  s.failures.set('lists', new OfflineError());
  await s.scheduler.run();
  expect(log).toHaveBeenCalledWith('sync: lists failed: offline');
  expect(s.scheduler.getSnapshot().offline).toBe(true);
  expect(jest.getTimerCount()).toBe(1);
  await s.clock.advance(5000);
  expect(s.scheduler.getSnapshot().offline).toBe(false);
  expect(jest.getTimerCount()).toBe(0);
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
  s.gates.set('run', slow.promise);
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
  s.gates.set('run', again.promise);
  s.failures.set('lists', new OfflineError());
  const failing = s.scheduler.run();
  await s.clock.advance(0);
  s.connectivity.set(true);
  again.open();
  s.gates.delete('run');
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
  expect(s.calls).toEqual(['run full']);
  s.calls.length = 0;
  await s.clock.advance(299_000);
  s.scheduler.foreground();
  await s.clock.advance(0);
  expect(s.calls).toEqual(PASS);
  s.calls.length = 0;
  await s.clock.advance(1000);
  s.scheduler.foreground();
  await s.clock.advance(0);
  expect(s.calls).toEqual(['run full']);
});

it('a full pass that met an offline failure does not count as the last full one', async () => {
  const s = setup({ online: true });
  s.failures.set('lists', new OfflineError());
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

it('a target whose pass rejects reports it as a failed step and finishes the pass', async () => {
  const log: string[] = [];
  const s = setup({ online: true, log: (m) => log.push(m) });
  await s.started();
  (s.target.run as jest.Mock).mockRejectedValueOnce(new Error('boom'));
  await expect(s.scheduler.run()).resolves.toBeUndefined();
  expect(log).toEqual(['sync: pass failed: error']);
  expect(s.scheduler.getSnapshot()).toMatchObject({ running: false, offline: false });
  // Not stuck: the next request runs a pass.
  await s.scheduler.run();
  expect(s.calls).toEqual(['run']);

  // An offline rejection counts as an offline failure: the backoff retries.
  (s.target.run as jest.Mock).mockRejectedValueOnce(new OfflineError());
  s.calls.length = 0;
  await s.scheduler.run();
  expect(s.scheduler.getSnapshot().offline).toBe(true);
  await s.clock.advance(5_000);
  expect(s.calls).toEqual(['run']);
  expect(s.scheduler.getSnapshot().offline).toBe(false);
});

it('a rejecting pass started by a trigger leaves no unhandled rejection', async () => {
  const s = setup({ online: true });
  (s.target.run as jest.Mock).mockRejectedValueOnce(new Error('boom'));
  const unhandled = jest.fn();
  process.on('unhandledRejection', unhandled);
  try {
    s.scheduler.start();
    await s.clock.advance(0);
    await s.clock.advance(0);
    expect(unhandled).not.toHaveBeenCalled();
    expect(s.scheduler.getSnapshot().running).toBe(false);
  } finally {
    process.off('unhandledRejection', unhandled);
  }
});
