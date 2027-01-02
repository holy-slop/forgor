import { Button, TextField } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  controlSize,
  frame,
  onAppear,
  textFieldStyle,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { memo, useState } from 'react';

import { useFieldState, useReturnKey, ZWSP } from '../../ui/returnKey';
import { type EditableTitleProps, useEditableTitle } from './useEditableTitle';

export type { EditableTitleProps } from './useEditableTitle';

/**
 * The in-place editor. Mounted (keyed by uid) only for the row being edited (and a retiring one),
 * so every other row stays a cheap `Text` view.
 *
 * Keyboard-dip workaround (pure Expo UI): a single-line SwiftUI TextField resigns first
 * responder on Return, and the next row's field can only take focus after a JS round trip,
 * so the keyboard starts to hide in between. A vertical-axis field inserts "\n" on Return
 * instead of resigning; an `onTextChange` worklet (`useReturnKey`) strips it on the UI thread
 * before it is drawn, and JS treats it as submit. The screen
 * keeps this field mounted (still focused) until the new row's field reports focus, so
 * UIKit hands first responder over directly and the keyboard stays up.
 */
export const EditableTitle = memo(function EditableTitle(props: EditableTitleProps) {
  const { label, uid } = props;
  const { text, selection, before, pace } = useFieldState(props.initialTitle === '' ? ZWSP : props.initialTitle);
  // What JS writes is no edit of the user's.
  const [title] = useState(() => ({
    get value() { return text.value; },
    set value(next: string) { text.value = before.value = next; },
  }));
  const { attach, onLine, onFocusChange, focusAtEnd, suggestion } = useEditableTitle(props, title, { registersOnAppear: true });
  const onTextChange = useReturnKey(text, 'title', onLine, selection, before, pace);
  return (
    <>
      <TextField
        ref={attach}
        testID={`title-input-${uid}`}
        text={text}
        selection={selection}
        axis="vertical"
        // A blank (not empty) placeholder gives the field a text line even when it is truly empty:
        // for the moment between Backspace removing the zero-width space and the row going away,
        // the caret stays on its line instead of dropping one.
        placeholder=" "
        onTextChange={onTextChange}
        onFocusChange={onFocusChange}
        modifiers={[
          // Focus from here, not with `autoFocus`: `@expo/ui` applies a selection only when it
          // changes after the field's first render, and `autoFocus` focuses during that render, so
          // the caret first showed at the start and jumped to the end a JS round trip later.
          onAppear(focusAtEnd),
          ...(label ? [accessibilityLabel(label)] : []),
          textFieldStyle('plain'),
          textInputAutocapitalization('never'),
          frame({ maxWidth: Infinity, alignment: 'leading' }),
        ]}
      />
      {suggestion ? (
        <Button
          label={suggestion.label}
          testID={'suggest-due-' + uid}
          modifiers={[buttonStyle('bordered'), controlSize('small'), accessibilityLabel(suggestion.label)]}
          onPress={suggestion.accept}
        />
      ) : null}
    </>
  );
});
