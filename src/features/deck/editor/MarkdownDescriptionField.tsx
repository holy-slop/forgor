/**
 * Plain-Markdown editing of a Deck description: the card's description field while it is being
 * edited (`CardDescriptionField`). A SwiftUI `TextField` that grows vertically, so Return inserts
 * a newline (Markdown needs them); there is no submit, a tap elsewhere ends editing. The text is
 * never normalized: every change goes to `onChange` as typed, and the caller decides what to save.
 */
import { TextField, useNativeState } from '@expo/ui/swift-ui';
import { accessibilityLabel, autocorrectionDisabled, font, textInputAutocapitalization } from '@expo/ui/swift-ui/modifiers';

import { endEditingOnTapOutside } from '../../../../modules/native-drag';

interface MarkdownDescriptionFieldProps {
  /** The server text. */
  markdown: string;
  /** Identity of the document; a new key resets the field to `markdown` (or `draft`). */
  docKey: string;
  /** A draft the caller holds for this `docKey`, shown instead of `markdown`. */
  draft?: string | null;
  placeholder?: string;
  autoFocus?: boolean;
  /** Every change, as typed (raw Markdown). */
  onChange?: (markdown: string) => void;
  onFocusChange?: (focused: boolean) => void;
}

export function MarkdownDescriptionField(props: MarkdownDescriptionFieldProps) {
  // A new document remounts the field, so its native text state starts over.
  return <Field key={props.docKey} {...props} />;
}

function Field({ markdown, draft, placeholder, autoFocus, onChange, onFocusChange }: MarkdownDescriptionFieldProps) {
  const text = useNativeState(draft ?? markdown);
  return (
    <TextField
      testID="markdown-description"
      text={text}
      axis="vertical"
      autoFocus={autoFocus}
      placeholder={placeholder}
      onTextChange={onChange}
      onFocusChange={onFocusChange}
      modifiers={[
        accessibilityLabel('Markdown description'),
        font({ design: 'monospaced', size: 15 }),
        // Markdown syntax must stay as typed: no autocapitalisation (product rule), no autocorrect.
        textInputAutocapitalization('never'),
        autocorrectionDisabled(true),
        endEditingOnTapOutside(),
      ]}
    />
  );
}
