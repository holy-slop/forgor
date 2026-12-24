import { useEffect } from 'react';

/**
 * How many editors are in use: a focused title field, an open details, settings or card sheet.
 * The conflict editor opens by itself only while this is zero (docs/behaviour-rules.md, "The editor
 * gate"), so it never covers what the user is typing.
 */
export function createEditingActivity() {
  let count = 0;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot(): number {
      return count;
    },
    /** One editor more; the returned function ends it (once). */
    enter(): () => void {
      count++;
      changed();
      let left = false;
      return () => {
        if (left) return;
        left = true;
        count--;
        changed();
      };
    },
  };
}

export type EditingActivity = ReturnType<typeof createEditingActivity>;

export const editingActivity: EditingActivity = createEditingActivity();

/** Counts the caller as an editor while `active` (and mounted). */
export function useEditingActivity(active: boolean): void {
  useEffect(() => (active ? editingActivity.enter() : undefined), [active]);
}
