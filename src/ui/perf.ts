import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Wall-clock helper available in Hermes. */
export const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export interface PerfSample {
  action: string;
  /** reducer + flatten time in ms */
  compute: number;
  /** dispatch -> React commit (layout effect) in ms */
  commit: number;
}

/**
 * Measures dispatch -> commit latency. Call `mark(action)` right before dispatching; the
 * sample is filled in by the layout effect of the commit in which `committed` changes
 * (pass the reducer state). `mark` and `addCompute` are stable, so callbacks that depend on
 * them do not change identity on every render (which would defeat memoised rows).
 */
export function useCommitTimer(committed: unknown) {
  const pending = useRef<{ action: string; t0: number; compute: number } | null>(null);
  const [last, setLast] = useState<PerfSample | null>(null);

  useLayoutEffect(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    setLast({ action: p.action, compute: p.compute, commit: now() - p.t0 });
  }, [committed]);

  const mark = useCallback((action: string) => {
    pending.current = { action, t0: now(), compute: 0 };
  }, []);
  const addCompute = useCallback((ms: number) => {
    if (pending.current) pending.current.compute += ms;
  }, []);

  return { last, mark, addCompute };
}

/**
 * JS-thread frame rate: counts requestAnimationFrame callbacks per second and keeps the
 * minimum since the last reset. This measures JS-thread health only (SwiftUI scrolling runs
 * on the main thread), but List.ForEach's row recycling is JS-driven, so JS stalls show up
 * as blank placeholder rows.
 */
export function useJsFps(enabled: boolean) {
  const [fps, setFps] = useState({ fps: 0, min: 0 });
  useEffect(() => {
    if (!enabled) return;
    let frames = 0;
    let windowStart = now();
    let min = Infinity;
    let raf = 0;
    const tick = () => {
      frames++;
      const t = now();
      if (t - windowStart >= 1000) {
        const current = Math.round((frames * 1000) / (t - windowStart));
        min = Math.min(min, current);
        setFps({ fps: current, min });
        frames = 0;
        windowStart = t;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [enabled]);
  return fps;
}
