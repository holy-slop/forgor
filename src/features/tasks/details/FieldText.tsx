import { rowChrome } from '../../../ui/theme';
import { TextField, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  autocorrectionDisabled,
  keyboardType,
  textFieldStyle,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';

/**
 * A plain text field for the details sheet: no autocapitalisation (product decision), a
 * placeholder, optional multi-line. `onChange` receives every edit.
 */
export function FieldText({
  testID,
  label,
  initial = '',
  placeholder,
  multiline,
  autoFocus,
  url,
  onChange,
}: {
  testID: string;
  /** VoiceOver label. */
  label: string;
  initial?: string;
  placeholder: string;
  multiline?: boolean;
  autoFocus?: boolean;
  url?: boolean;
  onChange?: (text: string) => void;
}) {
  const text = useNativeState(initial);
  return (
    <TextField
      autoFocus={autoFocus}
      testID={testID}
      text={text}
      placeholder={placeholder}
      axis={multiline ? 'vertical' : 'horizontal'}
      onTextChange={(value) => onChange?.(value)}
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
