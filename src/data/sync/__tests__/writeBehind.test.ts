import { MemorySyncStore } from '../store';
import type { Timers } from '../../timers';
import { WriteBehind, type WriteBatch } from '../writeBehind';

/** Timers run by hand: `due()` lists the pending delays, `fire()` runs the earliest one. */
function manualTimers() {
  const pending: { fn: () => void; ms: number }[] = [];
  const timers: Timers = {
    set(fn, ms) {
      const entry = { fn, ms };
      pending.push(entry);
      return () => {
        const i = pending.indexOf(entry);
        if (i >= 0) pending.splice(i, 1);
      };
    },
  };
  return {
    timers,
    due: () => pending.map((p) => p.ms),
    fire: () => pending.shift()?.fn(),
  };
}

const settle = async (turns = 10) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

function setup(build?: (tokens: readonly string[]) => WriteBatch) {
  const store = new MemorySyncStore();
  const state = new Map<string, string | undefined>();
  const built: string[][] = [];
  const failures: unknown[] = [];
  const clock = manualTimers();
  const queue = new WriteBehind(store, {
    build: build ?? ((tokens) => {
      built.push([...tokens]);
      const puts = tokens.filter((t) => state.get(t) !== undefined).map((t) => ({ key: t, value: state.get(t) }));
      return { puts, deletes: tokens.filter((t) => state.get(t) === undefined) };
    }),
    onFailure: (err) => failures.push(err),
    timers: clock.timers,
  });
  return { store, state, built, failures, clock, queue };
}

describe('WriteBehind', () => {
  it('writes the tokens marked in one turn as one batch, built from the state at write time', async () => {
    const { store, state, built, queue } = setup();
    const batch = jest.spyOn(store, 'batch');
    state.set('a', '1');
    queue.mark('a');
    queue.mark('b');
    queue.mark('a');
    state.set('a', '2');
    expect(queue.idle).toBe(false);
    await queue.persisted();
    expect(queue.idle).toBe(true);
    expect(built).toEqual([['a', 'b']]);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(await store.get('a')).toBe('2');
  });

  it('batches run in order: a mark during a write goes into the next batch', async () => {
    const { store, state, built, queue } = setup();
    let release!: () => void;
    const original = store.batch.bind(store);
    jest.spyOn(store, 'batch').mockImplementationOnce(async (puts, deletes) => {
      await new Promise<void>((resolve) => (release = resolve));
      return original(puts, deletes);
    });
    state.set('a', '1');
    queue.mark('a');
    await settle();
    state.set('a', '2');
    queue.mark('a');
    await settle();
    expect(built).toEqual([['a']]);
    release();
    await queue.persisted();
    expect(built).toEqual([['a'], ['a']]);
    expect(await store.get('a')).toBe('2');
  });

  it('an empty batch writes nothing; `written` runs after a successful write only', async () => {
    const written = jest.fn();
    const { store, queue } = setup(() => ({ puts: [{ key: 'k', value: 1 }], deletes: [], written }));
    const batch = jest.spyOn(store, 'batch').mockRejectedValueOnce(new Error('disk'));
    queue.mark('x');
    await settle();
    expect(written).not.toHaveBeenCalled();
    expect(batch).toHaveBeenCalledTimes(1);

    const empty = setup(() => ({ puts: [], deletes: [] }));
    const emptyBatch = jest.spyOn(empty.store, 'batch');
    empty.queue.mark('x');
    await empty.queue.persisted();
    expect(emptyBatch).not.toHaveBeenCalled();
  });

  it('a failed batch is retried with backoff (1 s doubling to 30 s) and persisted() waits for success', async () => {
    const { store, state, failures, clock, queue } = setup();
    const batch = jest.spyOn(store, 'batch');
    for (let i = 0; i < 7; i++) batch.mockRejectedValueOnce(new Error('disk'));
    state.set('a', '1');
    queue.mark('a');
    let done = false;
    void queue.persisted().then(() => (done = true));
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      await settle();
      expect(queue.failing).toBe(true);
      expect(done).toBe(false);
      delays.push(...clock.due());
      clock.fire();
    }
    await settle();
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(done).toBe(true);
    expect(queue.failing).toBe(false);
    expect(await store.get('a')).toBe('1');
    expect(failures.length).toBe(8); // seven errors, then the recovery (undefined)
    expect(failures[7]).toBeUndefined();

    // Success resets the delay.
    batch.mockRejectedValueOnce(new Error('disk'));
    queue.mark('a');
    await settle();
    expect(clock.due()).toEqual([1000]);
  });

  it('a mark while failing is written by the retry together with the failed tokens', async () => {
    const { store, state, built, clock, queue } = setup();
    jest.spyOn(store, 'batch').mockRejectedValueOnce(new Error('disk')).mockRejectedValueOnce(new Error('disk'));
    state.set('a', '1');
    queue.mark('a');
    await settle();
    state.set('b', '2');
    queue.mark('b'); // fails too (immediate batch), keeps one retry timer
    await settle();
    expect(clock.due()).toEqual([1000]);
    clock.fire();
    await queue.persisted();
    expect(built.at(-1)?.sort()).toEqual(['a', 'b']);
    expect(await store.get('b')).toBe('2');
  });

  it('settle() waits for one attempt only: true when stored, false while failing (never hangs)', async () => {
    const { store, state, clock, queue } = setup();
    expect(await queue.settle()).toBe(true); // idle
    const batch = jest.spyOn(store, 'batch').mockRejectedValue(new Error('disk'));
    state.set('a', '1');
    queue.mark('a');
    expect(await queue.settle()).toBe(false);
    expect(queue.idle).toBe(false);
    expect(await queue.settle()).toBe(false); // waiting for the retry timer: answers at once
    batch.mockRestore();
    clock.fire();
    expect(await queue.settle()).toBe(true);
    expect(queue.idle).toBe(true);
  });
  it('dispose() is final: no retry, no later write, and waiters are released (C7)', async () => {
    const { store, state, clock, queue } = setup();
    const batch = jest.spyOn(store, 'batch').mockRejectedValueOnce(new Error('disk'));
    state.set('a', '1');
    queue.mark('a');
    let done = false;
    void queue.persisted().then(() => (done = true));
    await settle();
    expect(clock.due()).toEqual([1000]);
    queue.dispose();
    expect(clock.due()).toEqual([]);
    queue.mark('b'); // e.g. a late answer of a request: never written
    await settle();
    expect(batch).toHaveBeenCalledTimes(1);
    expect(clock.due()).toEqual([]);
    expect(await store.get('a')).toBeUndefined();
    expect(done).toBe(true);
    expect(await queue.settle()).toBe(false);
  });
});
