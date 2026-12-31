import { Box, Column, FlowRow, Row } from '@expo/ui/jetpack-compose';
import {
  alpha, clickable, clip, defaultMinSize, fillMaxWidth, padding, semantics, Shapes, testID as tagged,
} from '@expo/ui/jetpack-compose/modifiers';
import { useContext, useRef } from 'react';

import { followTap, keepVisible, spoken, unspoken } from '../../../modules/forgor-compose';
import { FormContext } from '../components/Form';
import { TagPill } from '../components/TagPill';
import { ROW_SIDE_INSET, TOUCH } from '../theme';
import { AddTextField, type AddTextFieldHandle } from './AddTextField';
import { useTagCombobox, type TagComboboxProps } from './useTagCombobox';

/**
 * Applied tags as pills (tap one to remove it), then an add field. While the field is focused,
 * `options(typed)` sit below it as rows in the same section. Return on a name that matches an applied,
 * `known` or listed tag (`findTag`: case and diacritics ignored) uses that spelling, and does nothing if it
 * is already applied. Any other name is new: it goes to `onCreate` when given (Deck labels need a colour
 * first), else through `addTag`. String-based so task tags and Deck labels share it. Render it inside a
 * `FormSection`.
 */
export function TagCombobox({ applied, current = () => applied, onChange, options, color, placeholder, onCreate, known, testID }: TagComboboxProps) {
  const { disabled } = useContext(FormContext);
  const field = useRef<AddTextFieldHandle>(null);
  const { shown, setTyped, setFocused, apply, submit } = useTagCombobox({ applied, current, onChange, options, onCreate, known }, {
    clear: () => field.current?.clear(),
    blur: () => field.current?.blur(),
  });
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
                ...(disabled ? [] : [clickable(() => onChange(current().filter(t => t !== tag)))]), padding(4, 0, 4, 0), unspoken(),
              ]}>
                <TagPill tag={tag} color={color(tag)} />
              </Box>
            ))}
          </FlowRow>
        ) : null}
      </Column>
      {/* With the options, which would be behind the keyboard. */}
      <Column modifiers={[keepVisible(shown.length > 0)]}>
        <Box contentAlignment="centerStart" modifiers={[followTap(), fillMaxWidth(), defaultMinSize({ minHeight: 56 }), padding(ROW_SIDE_INSET, 8, ROW_SIDE_INSET, 8), ...dim]}>
          <AddTextField ref={field} testID={`${testID}-field`} label={placeholder} placeholder={placeholder} autoCorrect={false}
            onAdd={submit} onText={setTyped} onFocus={setFocused} />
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
