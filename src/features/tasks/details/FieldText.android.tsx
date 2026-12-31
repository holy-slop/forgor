import { BasicTextField, Box, Column, Row, type TextFieldRef, useNativeState } from '@expo/ui/jetpack-compose';
import { alpha, defaultMinSize, fillMaxWidth, padding, semantics, testID as tagged, weight } from '@expo/ui/jetpack-compose/modifiers';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { followTap, keepVisible } from '../../../../modules/forgor-compose';
import { FieldPlaceholder } from '../../../ui/components/FieldPlaceholder';
import { FormContext } from '../../../ui/components/Form';
import { useReturnKey } from '../../../ui/returnKey';
import { AddTextField } from '../../../ui/details/AddTextField';
import { useSheetField } from '../../../ui/details/sheetFields';
import { ROW_HEIGHT, ROW_SIDE_INSET, TITLE_TEXT, useColors } from '../../../ui/theme';
import { ROW_GAP } from '../TaskRowControls';
import type { FieldTextProps } from './fieldProps';

/**
 * A plain text field for the details sheet, as a row of a `FormSection`: no autocapitalisation (product
 * decision), a placeholder, optional multi-line. `onChange` receives every edit; `onSubmitText` (Return) the
 * current text. With `clearOnSubmit` it is a field that adds things (`AddTextField`), and only `onSubmitText` is told.
 *
 * Long text wraps in every field. In one that isn't `multiline`, Return ends editing. `joins`: line breaks in
 * pasted text become spaces.
 *
 * `leading` is a control on the first line, as in a list's row (`CompletionCircle`); null for none now.
 */
export function FieldText(props: FieldTextProps & { joins?: boolean; leading?: ReactNode }) {
  return props.clearOnSubmit ? <AddText {...props} /> : <EditText {...props} />;
}

const rowOf = (disabled: boolean) => [
  followTap(), fillMaxWidth(), defaultMinSize({ minHeight: ROW_HEIGHT }), ...(disabled ? [alpha(0.38)] : []),
];

function AddText({ testID, label, placeholder, onSubmitText }: FieldTextProps) {
  const { disabled, tint } = useContext(FormContext);
  const [focused, setFocused] = useState(false);
  // What was added stands above the field and pushes it behind the keyboard.
  const [added, setAdded] = useState(0);
  return (
    <Box contentAlignment="centerStart" modifiers={[
      keepVisible(focused && added > 0, added), ...rowOf(disabled), padding(ROW_SIDE_INSET, 12, ROW_SIDE_INSET, 12),
    ]}>
      <AddTextField testID={testID} label={label} placeholder={placeholder} cursorColor={tint} onFocus={setFocused}
        onAdd={line => { setAdded(n => n + 1); onSubmitText?.(line); }} />
    </Box>
  );
}

function EditText({
  testID, label, initial = '', placeholder, multiline, autoFocus, url, resetKey, onChange, onSubmitText, joins, leading,
}: FieldTextProps & { joins?: boolean; leading?: ReactNode }) {
  const { disabled, tint } = useContext(FormContext);
  const { onSurface, primary } = useColors();
  const text = useNativeState(initial);
  const selection = useNativeState({ start: initial.length, end: initial.length });
  const field = useRef<TextFieldRef>(null);
  const told = useRef(initial);
  const tell = (value: string) => {
    told.current = value;
    onChange?.(value);
  };
  useSheetField({ report() { if (!onSubmitText && text.value !== told.current) tell(text.value); } });
  useEffect(() => {
    if (resetKey) field.current?.clear().catch(() => {});
  }, [resetKey]);
  // Return comes as "\n", which the worklet takes out again before it is drawn.
  const onLine = useReturnKey(text, joins ? 'space' : 'keep', (value, returned) => {
    const line = joins ? value.replace(/\n/g, ' ').trim() : value.replace(/\n/g, '');
    if (!returned) tell(value);
    else if (onSubmitText) onSubmitText(line);
    else {
      tell(line);
      field.current?.blur().catch(() => {});
    }
  }, selection);
  const input = (
    <BasicTextField ref={field} value={text} selection={selection} autoFocus={autoFocus} enabled={!disabled} cursorColor={tint ?? primary}
      textStyle={{ ...TITLE_TEXT, color: onSurface }}
      keyboardOptions={{ capitalization: 'none', ...(url && { keyboardType: 'uri', autoCorrectEnabled: false }) }}
      // Only a multi-line field keeps its newlines.
      onValueChange={multiline ? tell : onLine}
      modifiers={[tagged(testID), semantics({ contentDescription: label }), fillMaxWidth()]}>
      <FieldPlaceholder>{placeholder}</FieldPlaceholder>
    </BasicTextField>
  );
  return (
    <Box contentAlignment="centerStart" modifiers={[
      ...rowOf(disabled), ...(leading === undefined ? [padding(ROW_SIDE_INSET, 12, ROW_SIDE_INSET, 12)] : []),
    ]}>
      {leading === undefined ? input : (
        <Row verticalAlignment="top">
          {/* Always there, or the field would lose the focus when the control comes or goes. */}
          <Column>{leading}</Column>
          <Box modifiers={[weight(1), padding(leading ? 6 : ROW_SIDE_INSET, ROW_GAP, ROW_SIDE_INSET, ROW_GAP)]}>{input}</Box>
        </Row>
      )}
    </Box>
  );
}
