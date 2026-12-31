import { useRef } from 'react';

import { writeText, type useFieldState } from '../returnKey';
import { useSheetField } from './sheetFields';

/** iOS: a field that adds things on Return, in a sheet whose Done adds what is left in it. Without `add` it is another field. */
export function useAddField({ text, before }: Pick<ReturnType<typeof useFieldState>, 'text' | 'before'>, add: ((line: string) => void) | undefined) {
  /** What was in the field when it was told to be empty. It holds that for a moment longer. */
  const used = useRef<string>(undefined);
  const hear = () => {
    const now = text.value;
    if (!add || now === used.current) return;
    used.current = undefined;
    tell(now);
  };
  const empty = () => {
    used.current = text.value;
    tell('');
  };
  const tell = useSheetField({
    // Done can be heard before the first letters.
    report: hear,
    add() {
      const line = text.value;
      empty();
      // Writing it isn't reported as an edit.
      writeText(text, undefined, '');
      writeText(before, undefined, '');
      add?.(line);
    },
  });
  return {
    /** Call it with every edit. The field itself is asked, as the letters may be older. */
    hear,
    /** The text was for something else, a suggestion, and the field is being emptied. */
    empty,
  };
}
