import { writeText, type useFieldState } from '../returnKey';
import { useSheetField } from './sheetFields';

/** iOS: a field that adds things on Return, in a sheet whose Done adds what is left in it. Call the answer with every new text. */
export function useAddField({ text, before }: Pick<ReturnType<typeof useFieldState>, 'text' | 'before'>, add: (line: string) => void) {
  const tell = useSheetField({
    add() {
      const line = text.value;
      // Writing it isn't reported as an edit.
      writeText(text, undefined, '');
      writeText(before, undefined, '');
      tell('');
      add(line);
    },
  });
  return tell;
}
