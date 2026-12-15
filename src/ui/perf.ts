import { useEffect, useLayoutEffect, useRef, useState } from 'react';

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
 * returned sample is filled in by the layout effect of the next render.
 */
export function useCommitTimer() {
  const pending = useRef<{ action: string; t0: number; compute: number } | null>(null);
  const [last, setLast] = useState<PerfSample | null>(null);

  useLayoutEffect(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    setLast({ action: p.action, compute: p.compute, commit: now() - p.t0 });
  });

  const fns = useRef({
    mark(action: string) {
      pending.current = { action, t0: now(), compute: 0 };
    },
    addCompute(ms: number) {
      if (pending.current) pending.current.compute += ms;
    },
  }).current;

  return { last, ...fns };
}

/**
 * JS-thread frame rate: counts requestAnimationFrame callbacks per second and keeps the
 * minimum since the last reset. This measures JS-thread health only (SwiftUI scrolling runs
 * on the main thread), but List.ForEach's row recycling is JS-driven, so JS stalls show up
 * as blank placeholder rows.
 */
export function useJsFps(enabled: boolean) {
  const [fps, setFps] = useState({ current: 0, min: 0 });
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
        setFps({ current, min });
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
