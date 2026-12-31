import { Button, HStack, ScrollView, Spacer, TextField, type TextFieldRef } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  autocorrectionDisabled,
  buttonStyle,
  textFieldStyle,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { useRef } from 'react';

import { TagPill } from '../components/TagPill';
import { useFieldState, useReturnKey } from '../returnKey';
import { rowChrome, rowHitShape } from '../theme';
import { useAddField } from './useAddField';
import { useTagCombobox, type TagComboboxProps } from './useTagCombobox';

/**
 * Applied tags as pills (tap one to remove it), then an add field. While the field is focused,
 * `options(typed)` sit below it as rows in the same section. Return on a name that matches an
 * applied, `known` or listed tag (`findTag`: case and diacritics ignored) uses that spelling, and
 * does nothing if it is already applied. Any other name is new: it goes to `onCreate` when given
 * (Deck labels need a colour first), else through `addTag`. String-based so task tags and Deck
 * labels share it. Render it inside a `Section`.
 */
export function TagCombobox({
  applied,
  current = () => applied,
  onChange,
  options,
  color,
  placeholder,
  onCreate,
  known,
  testID,
}: TagComboboxProps) {
  const { text, before } = useFieldState('');
  const field = useRef<TextFieldRef>(null);
  const { shown, setTyped, setFocused, apply, submit } = useTagCombobox({ applied, current, onChange, options, onCreate, known }, {
    clear: () => {
      tell('');
      field.current?.clear().catch(() => {});
    },
    blur: () => { field.current?.blur().catch(() => {}); },
  });
  const tell = useAddField({ text, before }, submit);
  const onTextChange = useReturnKey(text, 'clear', (value, returned, lines) => {
    tell(returned ? '' : value);
    if (returned) (lines ?? [value.replace(/\n/g, '')]).forEach(submit);
    else setTyped(value);
  }, undefined, before);

  return (
    <>
      {applied.length > 0 ? (
        <ScrollView modifiers={rowChrome(10)} axes="horizontal" showsIndicators={false}>
          <HStack spacing={6}>
            {applied.map((tag) => (
              <Button
                key={tag}
                testID={`${testID}-remove-${tag}`}
                onPress={() => onChange(current().filter((t) => t !== tag))}
                modifiers={[buttonStyle('plain'), accessibilityLabel(`Remove ${tag}`)]}
              >
                <TagPill tag={tag} color={color(tag)} />
              </Button>
            ))}
          </HStack>
        </ScrollView>
      ) : null}
      <TextField
        ref={field}
        testID={`${testID}-field`}
        text={text}
        placeholder={placeholder}
        // A vertical-axis field inserts "\n" on Return instead of resigning: that is the submit,
        // so the keyboard stays up while several tags are added (`useReturnKey`).
        axis="vertical"
        onFocusChange={setFocused}
        onTextChange={onTextChange}
        modifiers={[
          ...rowChrome(10),
          textFieldStyle('plain'),
          textInputAutocapitalization('never'),
          autocorrectionDisabled(true),
          accessibilityLabel(placeholder),
        ]}
      />
      {shown.map((tag, i) => (
        <Button
          key={tag}
          testID={`${testID}-option-${i}`}
          onPress={() => apply(tag)}
          modifiers={[...rowChrome(10), buttonStyle('plain'), accessibilityLabel(tag)]}
        >
          <HStack modifiers={[rowHitShape()]}>
            <TagPill tag={tag} color={color(tag)} />
            <Spacer />
          </HStack>
        </Button>
      ))}
    </>
  );
}
