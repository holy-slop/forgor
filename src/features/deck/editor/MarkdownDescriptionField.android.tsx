import { BasicTextField, Box, useNativeState } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, semantics, testID } from '@expo/ui/jetpack-compose/modifiers';
import { useRef } from 'react';

import { endEditingOnTapOutside, endFocusWithKeyboard, followTap } from '../../../../modules/forgor-compose';
import { FieldPlaceholder } from '../../../ui/components/FieldPlaceholder';
import { useSheetField } from '../../../ui/details/sheetFields';
import { useColors } from '../../../ui/theme';
import type { MarkdownDescriptionFieldProps } from './markdownFieldProps';

/**
 * A card's description as plain Markdown while it is edited (`CardDescriptionField`), growing with its text.
 * Return is a newline. Nothing is normalised: `onChange` gets every change as typed. A tap elsewhere in the
 * sheet leaves the field, and so does closing the keyboard.
 */
export function MarkdownDescriptionField(props: MarkdownDescriptionFieldProps) {
  // A new document starts over.
  return <Field key={props.docKey} {...props} />;
}

function Field({ markdown, draft, placeholder, autoFocus, onChange, onFocusChange }: MarkdownDescriptionFieldProps) {
  const { onSurface, primary } = useColors();
  const start = draft ?? markdown;
  const text = useNativeState(start);
  const selection = useNativeState({ start: start.length, end: start.length });
  const wasFocused = useRef(false);
  const told = useRef(start);
  const tell = (value: string) => {
    told.current = value;
    onChange?.(value);
  };
  const report = () => { if (text.value !== told.current) tell(text.value); };
  useSheetField({ report });
  return (
    <Box modifiers={[followTap(), endFocusWithKeyboard(), fillMaxWidth()]}>
      <BasicTextField value={text} selection={selection} autoFocus={autoFocus} cursorColor={primary}
        textStyle={{ fontFamily: 'monospace', fontSize: 15, lineHeight: 22, color: onSurface }}
        // Markdown stays as typed.
        keyboardOptions={{ capitalization: 'none', autoCorrectEnabled: false }}
        onValueChange={tell}
        onFocusChanged={focused => {
          // A new field first says that it isn't focused.
          if (focused === wasFocused.current) return;
          wasFocused.current = focused;
          // The last letters can still be on their way.
          if (!focused) report();
          onFocusChange?.(focused);
        }}
        modifiers={[testID('markdown-description'), semantics({ contentDescription: 'Markdown description' }), fillMaxWidth(), endEditingOnTapOutside()]}>
        <FieldPlaceholder>{placeholder ?? ''}</FieldPlaceholder>
      </BasicTextField>
    </Box>
  );
}
