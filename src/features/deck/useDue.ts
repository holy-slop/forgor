import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { dueBoundary, dueChip } from './board';

// Renders again when the card becomes overdue, and when the app returns to the foreground, because
// timers don't run in the background. An edit or a sync can change the due date of a row on screen.
export function useDue(due: string | null, done: boolean) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!due || done) return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule(value: string) {
      const wait = dueBoundary(value) - Date.now();
      if (wait > 0) timer = setTimeout(update, Math.min(wait, 2_147_483_647));
    }
    function update() {
      clearTimeout(timer);
      tick(n => n + 1);
      if (due) schedule(due);
    }
    schedule(due);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') update();
    });
    return () => {
      subscription.remove();
      clearTimeout(timer);
    };
  }, [due, done]);
  return due ? dueChip(due, done, new Date()) : null;
}
