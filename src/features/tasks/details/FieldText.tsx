import { rowChrome } from '../../../ui/theme';
import { TextField, type TextFieldRef, useNativeState } from '@expo/ui/swift-ui';
import { useEffect, useRef } from 'react';
import {
  accessibilityLabel,
  autocorrectionDisabled,
  keyboardType,
  textFieldStyle,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';

/**
 * A plain text field for the details sheet: no autocapitalisation (product decision), a
 * placeholder, optional multi-line. `onChange` receives every edit; `onSubmitText` (Return) the
 * current text, after which `clearOnSubmit` empties the field (add-a-tag, add-a-subtask rows).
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
}: {
  testID: string;
  /** VoiceOver label. */
  label: string;
  initial?: string;
  placeholder: string;
  multiline?: boolean;
  autoFocus?: boolean;
  url?: boolean;
  clearOnSubmit?: boolean;
  /** Changing it empties the field (a suggestion was used instead of typing). */
  resetKey?: number;
  onChange?: (text: string) => void;
  onSubmitText?: (text: string) => void;
}) {
  const text = useNativeState(initial);
  const field = useRef<TextFieldRef>(null);
  useEffect(() => {
    if (resetKey) field.current?.clear().catch(() => {});
  }, [resetKey]);
  return (
    <TextField
      ref={field}
      autoFocus={autoFocus}
      testID={testID}
      text={text}
      placeholder={placeholder}
      // A vertical-axis field inserts "\n" on Return instead of resigning: that is the submit, so
      // the keyboard stays up while several tags or subtasks are added (same trick as EditableTitle).
      axis={multiline || onSubmitText ? 'vertical' : 'horizontal'}
      onTextChange={(value) => {
        if (onSubmitText && value.includes('\n')) {
          onSubmitText(value.replace(/\n/g, ''));
          if (clearOnSubmit) field.current?.clear().catch(() => {});
          else field.current?.setText(value.replace(/\n/g, '')).catch(() => {});
          return;
        }
        onChange?.(value);
      }}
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
