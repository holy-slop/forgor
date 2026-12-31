import { useEffect, useRef } from 'react';

import type { EntryFieldRef } from '../../../modules/native-drag';
import { brokenText } from '../lineEdit';

/**
 * iOS: the add-on's `EntryField`, with one entry for each line of a paste. The field takes a paste as an edit and
 * can only be emptied as a whole, a moment later. So all the lines are added, also the last one.
 */
export function useEntryField({ initial = '', add, change }: {
  initial?: string;
  /** Return, or a pasted line: a trimmed text that isn't blank. The field no longer holds it. */
  add: (text: string) => void;
  /** What is typed and not added yet, on every edit. */
  change: (text: string) => void;
}) {
  const field = useRef<EntryFieldRef>(null);
  /** What the field holds, as far as it has told. */
  const held = useRef(initial);
  /** What it held when it was told to be empty. It holds that for a moment longer. */
  const used = useRef<{ text: string }>(undefined);
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => { isGone.current = true; };
  }, []);

  /** Without what was used already. */
  const fresh = (text: string) => {
    const old = used.current?.text.trim();
    const now = text.trimStart();
    return old && now.startsWith(old) ? now.slice(old.length) : text;
  };
  /** Empties the field: its text was used, and isn't added. */
  const clear = () => {
    const mine = used.current = { text: held.current };
    held.current = '';
    // Not reported as an edit. Once it is done, the same text is one that was entered again.
    field.current?.clear().then(() => { if (used.current === mine) used.current = undefined; }, () => {});
  };

  return {
    field,
    clear,
    /** The text that is typed and not added yet. */
    text: () => fresh(held.current),
    onSubmit(text: string) {
      if (isGone.current) return;
      const line = fresh(text).trim();
      held.current = '';
      used.current = undefined;
      if (line) add(line);
    },
    onChangeText(text: string) {
      if (isGone.current) return;
      const before = fresh(held.current);
      held.current = text;
      const now = fresh(text);
      const broken = brokenText(before, now);
      if (!broken) return change(now);
      clear();
      change('');
      broken.lines.forEach(add);
    },
  };
}
