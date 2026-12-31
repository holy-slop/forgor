import { useFieldState, useReturnKey } from '../../../ui/returnKey';
import { useAddField } from '../../../ui/details/useAddField';
import { rowChrome } from '../../../ui/theme';
import { TextField, type TextFieldRef } from '@expo/ui/swift-ui';
import { useEffect, useRef } from 'react';
import {
  accessibilityLabel,
  autocorrectionDisabled,
  keyboardType,
  textFieldStyle,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';

import type { FieldTextProps } from './fieldProps';

/**
 * A plain text field for the details sheet: no autocapitalisation (product decision), a
 * placeholder, optional multi-line. `onChange` receives every edit; `onSubmitText` (Return) the
 * current text, after which `clearOnSubmit` empties the field (add-a-subtask row): once for each pasted line.
 */
export function FieldText({
  testID,
  label,
  initial = '',
  placeholder,
  multiline,
  autoFocus,
  url,
  clearOnSubmit,
  resetKey,
  onChange,
  onSubmitText,
}: FieldTextProps) {
  const { text, before } = useFieldState(initial);
  const field = useRef<TextFieldRef>(null);
  useEffect(() => {
    if (resetKey) field.current?.clear().catch(() => {});
  }, [resetKey]);
  const typed = useAddField(field, { text, before }, clearOnSubmit ? line => onSubmitText?.(line) : undefined);
  // The worklet strips the newline (or empties the field) on the UI thread before it is drawn.
  const onReturnText = useReturnKey(text, clearOnSubmit ? 'clear' : 'keep', (value, returned, lines) => {
    typed.hear();
    if (returned) (lines ?? [value.replace(/\n/g, '')]).forEach(line => onSubmitText?.(line));
    else onChange?.(value);
  }, undefined, clearOnSubmit ? before : undefined);
  return (
    <TextField
      ref={field}
      autoFocus={autoFocus}
      testID={testID}
      text={text}
      placeholder={placeholder}
      // A vertical-axis field inserts "\n" on Return instead of resigning: that is the submit, so
      // the keyboard stays up while several tags or subtasks are added (`useReturnKey`).
      axis={multiline || onSubmitText ? 'vertical' : 'horizontal'}
      // Only Return-submitting fields use the worklet; a multi-line field keeps its newlines.
      onTextChange={onSubmitText ? onReturnText : (value) => onChange?.(value)}
      modifiers={[
        ...rowChrome(10),
        textFieldStyle('plain'),
        textInputAutocapitalization('never'),
        accessibilityLabel(label),
        ...(url ? [keyboardType('url'), autocorrectionDisabled(true)] : []),
      ]}
    />
  );
}
