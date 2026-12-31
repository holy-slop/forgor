import { useNativeState } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, semantics, testID as tagged } from '@expo/ui/jetpack-compose/modifiers';
import { useContext, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';

import { AddField, type AddEvent, type AddFieldHandle } from '../../../modules/forgor-compose';
import { FormContext } from '../components/Form';
import { useColors } from '../theme';
import { AddLines, type AddLinesApp } from './addLines';
import { useSheetField } from './sheetFields';

export interface AddTextFieldHandle {
  /** What was typed was for a suggestion. Letters typed since stay. */
  clear(): unknown;
  blur(): void;
}

/**
 * The field of "Add Tag" and "Add Subtask": Return hands the line to `onAdd` and leaves the field empty,
 * with the keyboard up. Done collects the lines it overtakes, and adds what is left without Return.
 */
export function AddTextField({ ref, testID, label, placeholder, autoCorrect, cursorColor, onAdd, onText, onFocus }: {
  ref?: Ref<AddTextFieldHandle>;
  testID: string;
  label: string;
  placeholder: string;
  autoCorrect?: boolean;
  cursorColor?: string;
  onAdd(line: string): void;
  onText?(text: string): void;
  onFocus(focused: boolean): void;
}) {
  const { disabled } = useContext(FormContext);
  const { primary } = useColors();
  const field = useRef<AddFieldHandle>(null);
  const typed = useNativeState<AddEvent[] | null>(null);
  const [follower] = useState(createFollower);
  const [heard, setHeard] = useState(0);
  const { lines } = follower;
  const clear = () => {
    const [line, text] = lines.use();
    tell('');
    field.current?.use(line, text).catch(() => {});
    return text;
  };
  const tell = useSheetField({
    report() {
      lines.collect(typed.value);
      setHeard(lines.returned);
    },
    add() { onAdd(clear()); },
  });
  useEffect(() => follower.handle({
    text(text) {
      tell(text);
      onText?.(text);
    },
    add(line) {
      tell('');
      onAdd(line);
    },
    focus: onFocus,
  }));
  useImperativeHandle(ref, () => ({
    clear,
    blur: () => { field.current?.blur().catch(() => {}); },
  }));
  return (
    <AddField ref={field} placeholder={placeholder} enabled={!disabled} autoCorrect={autoCorrect} cursorColor={cursorColor ?? primary}
      typed={typed} heard={heard} onAdd={event => { lines.hear(event); setHeard(lines.returned); }}
      modifiers={[tagged(testID), semantics({ contentDescription: label }), fillMaxWidth()]} />
  );
}

/** Module-level factory (React Compiler lint): the lines and a setter for who is told of them. */
function createFollower() {
  let app: AddLinesApp;
  return { lines: new AddLines(() => app), handle(next: AddLinesApp) { app = next; } };
}
