import { TextField, useNativeState } from '@expo/ui/swift-ui';
import {
  frame,
  onSubmit,
  submitLabel,
  textFieldStyle,
} from '@expo/ui/swift-ui/modifiers';
import { memo } from 'react';

export interface EditableTitleProps {
  uid: string;
  initialTitle: string;
  /** Latest typed text per uid, kept in JS so a commit never depends on view lifetime. */
  drafts: Map<string, string>;
  onSubmitTitle: (uid: string, title: string) => void;
  onBlurTitle: (uid: string, title: string) => void;
}

/**
 * The in-place editor. Mounted (keyed by uid) only for the row being edited, so the
 * other 499 rows stay as cheap `Text` views.
 */
export const EditableTitle = memo(function EditableTitle({
  uid,
  initialTitle,
  drafts,
  onSubmitTitle,
  onBlurTitle,
}: EditableTitleProps) {
  const text = useNativeState(initialTitle);

  // `text.value` is the native-side truth; `drafts` is the JS mirror used after unmount.
  const current = () => {
    try {
      return text.value;
    } catch {
      return drafts.get(uid) ?? initialTitle;
    }
  };

  return (
    <TextField
      testID={`title-input-${uid}`}
      text={text}
      autoFocus
      placeholder=""
      onTextChange={(value) => {
        drafts.set(uid, value);
      }}
      onFocusChange={(focused) => {
        if (!focused) onBlurTitle(uid, current());
      }}
      modifiers={[
        textFieldStyle('plain'),
        submitLabel('return'),
        onSubmit(() => onSubmitTitle(uid, current())),
        frame({ maxWidth: Infinity, alignment: 'leading' }),
      ]}
    />
  );
});
