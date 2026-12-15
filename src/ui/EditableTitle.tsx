import { TextField, type TextFieldRef, useNativeState } from '@expo/ui/swift-ui';
import { frame, textFieldStyle } from '@expo/ui/swift-ui/modifiers';
import { memo, useRef } from 'react';

export interface EditableTitleProps {
  uid: string;
  initialTitle: string;
  /** Latest typed text per uid, kept in JS so a commit never depends on view lifetime. */
  drafts: Map<string, string>;
  onSubmitTitle: (uid: string, title: string) => void;
  onBlurTitle: (uid: string, title: string) => void;
  /** Called when this field actually became first responder. */
  onFocusTitle: (uid: string) => void;
  /** Move the cursor to the end on focus (otherwise CI typing landed after the first character). */
  cursorAtEnd: boolean;
}

/**
 * The in-place editor. Mounted (keyed by uid) only for the row being edited, so the
 * other 499 rows stay as cheap `Text` views.
 *
 * Keyboard-dip workaround (pure Expo UI): a single-line SwiftUI TextField resigns first
 * responder on Return, and the next row's field can only take focus after a JS round trip,
 * so the keyboard starts to hide in between. A vertical-axis field inserts "\n" on Return
 * instead of resigning; we strip it in `onTextChange` and treat it as submit. The screen
 * keeps this field mounted (still focused) until the new row's field reports focus, so
 * UIKit hands first responder over directly and the keyboard stays up.
 */
export const EditableTitle = memo(function EditableTitle({
  uid,
  initialTitle,
  drafts,
  onSubmitTitle,
  onBlurTitle,
  onFocusTitle,
  cursorAtEnd,
}: EditableTitleProps) {
  const text = useNativeState(initialTitle);
  const submitted = useRef(false);
  const field = useRef<TextFieldRef>(null);

  // `text.value` is the native-side truth; `drafts` is the JS mirror used after unmount.
  const current = () => {
    try {
      return text.value.replace(/\n/g, '');
    } catch {
      return drafts.get(uid) ?? initialTitle;
    }
  };

  return (
    <TextField
      ref={field}
      testID={`title-input-${uid}`}
      text={text}
      axis="vertical"
      autoFocus
      placeholder=""
      onTextChange={(value) => {
        if (value.includes('\n')) {
          const title = value.replace(/\n/g, '');
          text.value = title;
          drafts.set(uid, title);
          if (!submitted.current) {
            submitted.current = true;
            onSubmitTitle(uid, title);
          }
          return;
        }
        submitted.current = false;
        drafts.set(uid, value);
      }}
      onFocusChange={(focused) => {
        if (focused) {
          // Native side clamps to the text length (counted in Characters), so this is "the end".
          if (cursorAtEnd) {
            const end = current().length;
            field.current?.setSelection(end, end).catch(() => {});
          }
          onFocusTitle(uid);
        } else onBlurTitle(uid, current());
      }}
      modifiers={[textFieldStyle('plain'), frame({ maxWidth: Infinity, alignment: 'leading' })]}
    />
  );
});
