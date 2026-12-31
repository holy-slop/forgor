import type { TextFieldRef } from '@expo/ui/swift-ui';
import { useEffect, useRef, type RefObject } from 'react';

import { writeText, type useFieldState } from '../returnKey';
import { useSheetField } from './sheetFields';

/** iOS: a field that adds things on Return, in a sheet whose Done adds what is left in it. Without `add` it is another field. */
export function useAddField(
  field: RefObject<TextFieldRef | null>,
  { text, before }: Pick<ReturnType<typeof useFieldState>, 'text' | 'before'>,
  add: ((line: string) => void) | undefined,
) {
  /** What was in the field when it was told to be empty. It holds that for a moment longer. */
  const used = useRef<{ text: string }>(undefined);
  // An edit or a tap can be heard after the field has gone, and reading `text` throws then.
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => { isGone.current = true; };
  }, []);
  const hear = () => {
    if (!add || isGone.current) return;
    const now = text.value;
    if (now === used.current?.text) return;
    used.current = undefined;
    tell(now);
  };
  const empty = () => {
    if (isGone.current) return;
    const mine = used.current = { text: text.value };
    tell('');
    writeText(before, undefined, '');
    // Not reported as an edit. Once it is done, the same text is one that was entered again.
    field.current?.clear().then(() => { if (used.current === mine) used.current = undefined; }, () => {});
  };
  const tell = useSheetField({
    // Done can be heard before the first letters.
    report: hear,
    add() {
      const line = text.value;
      empty();
      add?.(line);
    },
  });
  return {
    /** Call it with every edit. The field itself is asked, as the letters may be older. */
    hear,
    /** Empties the field: its text was for something else, a suggestion. */
    empty,
  };
}
