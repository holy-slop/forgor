import { BasicTextField, SuggestionChip, Text } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, semantics, testID } from '@expo/ui/jetpack-compose/modifiers';
import { memo, useRef, useState } from 'react';

import { TITLE_TEXT } from '../../ui/theme';
import { type EditableTitleProps, useEditableTitle } from './useEditableTitle';

export type { EditableTitleProps } from './useEditableTitle';

/**
 * The in-place editor, mounted (keyed by uid) only for the row being edited and a retiring one. The screen
 * keeps this field mounted until the next row's field has focus, so the keyboard stays.
 *
 * The Return key is the keyboard's "go" action, the only kind that Compose leaves to us: Next and Done move
 * or drop the focus before JavaScript hears of them. It also works without a "\n" in the text. Taking one
 * out again restarts the keyboard, just before the next row's focus restarts it once more, and the letters
 * typed meanwhile are lost. A hardware keyboard and pasted text do bring a "\n", which `useReturnKey` takes
 * out before it is drawn.
 */
export const EditableTitle = memo(function EditableTitle(props: EditableTitleProps) {
  const { label, uid } = props;
  const { text, selection, attach, onTextChange, onReturnAction, onFocusChange, suggestion } = useEditableTitle(props);
  // Asks once: a row that leaves the composition and returns must not take the focus from another.
  const [wantsFocus, setWantsFocus] = useState(() => !props.blocked?.());
  // Compose reports "unfocused" before the field first has focus. That is no blur.
  const hadFocus = useRef(false);
  return (
    <>
      <BasicTextField
        ref={attach}
        value={text}
        selection={selection}
        // Not `ref.focus()`, which fails until Compose has drawn the field. The caret is already at the end.
        autoFocus={wantsFocus}
        textStyle={TITLE_TEXT}
        keyboardOptions={{ capitalization: 'none', imeAction: 'go' }}
        keyboardActions={{ onGo: onReturnAction }}
        onValueChange={onTextChange}
        onFocusChanged={focused => {
          if (focused) {
            hadFocus.current = true;
            setWantsFocus(false);
          }
          if (hadFocus.current) onFocusChange(focused);
        }}
        modifiers={[testID('title-input-' + uid), fillMaxWidth(), ...(label ? [semantics({ contentDescription: label })] : [])]}
      />
      {suggestion ? (
        <SuggestionChip onClick={suggestion.accept} modifiers={[testID('suggest-due-' + uid)]}>
          <SuggestionChip.Label><Text>{suggestion.label}</Text></SuggestionChip.Label>
        </SuggestionChip>
      ) : null}
    </>
  );
});
