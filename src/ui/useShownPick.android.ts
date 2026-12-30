import { useEffect, useRef, useState } from 'react';

/**
 * What to start a Material picker with, whose own state begins anew with every other `initialDate`. So it
 * must not get back what was just picked in it: the clock would jump from the minutes back to the hours, and
 * a quick second tap would be undone. `shown` is the value outside, as text; while it is what the picker
 * reported last, `start` stays. When it changes otherwise (a quick pick), or the change was refused, there is
 * a new `start` and a new `key` for the picker.
 *
 * Call `picked` with what `shown` is going to be, before passing it on. `isShown` tells a report that is no news;
 * a drag reports faster than this is rendered, so comparing with `shown` would drop a way back to it.
 */
export function useShownPick(shown: string) {
  const [state, setState] = useState({ start: shown, now: shown, key: 0 });
  let current = state;
  if (shown !== state.now) {
    current = { start: shown, now: shown, key: state.key + 1 };
    setState(current);
  }
  const { start, key } = current;
  const latest = useRef(shown);
  useEffect(() => { latest.current = start; }, [start, key]);
  return {
    start, key,
    isShown: (value: string) => value === latest.current,
    picked(now: string) {
      latest.current = now;
      setState(last => ({ ...last, now }));
    },
  };
}
