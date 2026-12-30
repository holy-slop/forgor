import { BasicTextField, Box, Column, FlowRow, Row, type TextFieldRef, useNativeState } from '@expo/ui/jetpack-compose';
import {
  alpha, clickable, clip, defaultMinSize, fillMaxWidth, padding, semantics, Shapes, testID as tagged,
} from '@expo/ui/jetpack-compose/modifiers';
import { useContext, useRef } from 'react';

import { keepVisible, spoken } from '../../../modules/forgor-compose';
import { FieldPlaceholder } from '../components/FieldPlaceholder';
import { FormContext } from '../components/Form';
import { TagPill } from '../components/TagPill';
import { useReturnKey } from '../returnKey';
import { ROW_SIDE_INSET, TITLE_TEXT, TOUCH, useColors } from '../theme';
import { useTagCombobox, type TagComboboxProps } from './useTagCombobox';

/**
 * Applied tags as pills (tap one to remove it), then an add field. While the field is focused,
 * `options(typed)` sit below it as rows in the same section. Return on a name that matches an applied,
 * `known` or listed tag (`findTag`: case and diacritics ignored) uses that spelling, and does nothing if it
 * is already applied. Any other name is new: it goes to `onCreate` when given (Deck labels need a colour
 * first), else through `addTag`. String-based so task tags and Deck labels share it. Render it inside a
 * `FormSection`.
 */
export function TagCombobox({ applied, onChange, options, color, placeholder, onCreate, known, testID }: TagComboboxProps) {
  const { disabled } = useContext(FormContext);
  const { onSurface, primary } = useColors();
  const text = useNativeState('');
  const selection = useNativeState({ start: 0, end: 0 });
  const field = useRef<TextFieldRef>(null);
  const { shown, setTyped, setFocused, apply, submit } = useTagCombobox({ applied, onChange, options, onCreate, known }, {
    clear: () => { field.current?.clear().catch(() => {}); },
    blur: () => { field.current?.blur().catch(() => {}); },
  });
  // A multi-line field: Return comes as "\n", which the worklet takes out again, and the keyboard stays up
  // while several tags are added (`useReturnKey`).
  const onValueChange = useReturnKey(text, 'clear', (value, returned) => {
    if (returned) submit(value.replace(/\n/g, ''));
    else setTyped(value);
  }, selection);

  const dim = disabled ? [alpha(0.38)] : [];
  return (
    <>
      {/* Always there: a field that changes its place among its siblings loses the focus. */}
      <Column>
        {applied.length > 0 ? (
          <FlowRow horizontalArrangement={{ spacedBy: 4 }} modifiers={[fillMaxWidth(), padding(ROW_SIDE_INSET - 4, 4, ROW_SIDE_INSET - 4, 0), ...dim]}>
            {applied.map(tag => (
              <Box key={tag} contentAlignment="center" modifiers={[
                tagged(`${testID}-remove-${tag}`), defaultMinSize({ minWidth: TOUCH, minHeight: TOUCH }), clip(Shapes.RoundedCorner(16)),
                semantics({ contentDescription: `Remove ${tag}` }), spoken({ button: true, disabled }),
                ...(disabled ? [] : [clickable(() => onChange(applied.filter(t => t !== tag)))]), padding(4, 0, 4, 0),
              ]}>
                <TagPill tag={tag} color={color(tag)} />
              </Box>
            ))}
          </FlowRow>
        ) : null}
      </Column>
      {/* With the options, which would be behind the keyboard. */}
      <Column modifiers={[keepVisible(shown.length > 0)]}>
        <Box contentAlignment="centerStart" modifiers={[fillMaxWidth(), defaultMinSize({ minHeight: 56 }), padding(ROW_SIDE_INSET, 8, ROW_SIDE_INSET, 8), ...dim]}>
          <BasicTextField ref={field} value={text} selection={selection} enabled={!disabled} cursorColor={primary}
            textStyle={{ ...TITLE_TEXT, color: onSurface }} keyboardOptions={{ capitalization: 'none', autoCorrectEnabled: false }}
            onFocusChanged={setFocused} onValueChange={onValueChange}
            modifiers={[tagged(`${testID}-field`), semantics({ contentDescription: placeholder }), fillMaxWidth()]}>
            <FieldPlaceholder>{placeholder}</FieldPlaceholder>
          </BasicTextField>
        </Box>
        {shown.map((tag, i) => (
          <Row key={tag} verticalAlignment="center" modifiers={[
            tagged(`${testID}-option-${i}`), spoken({ button: true }), clickable(() => apply(tag)), fillMaxWidth(),
            defaultMinSize({ minHeight: TOUCH }), padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 0),
          ]}>
            <TagPill tag={tag} color={color(tag)} />
          </Row>
        ))}
      </Column>
    </>
  );
}
