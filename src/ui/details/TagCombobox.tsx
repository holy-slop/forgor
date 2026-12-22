import { Button, HStack, ScrollView, Spacer, TextField, type TextFieldRef, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  autocorrectionDisabled,
  buttonStyle,
  textFieldStyle,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { useRef, useState } from 'react';

import { addTag, findTag } from '../../features/tasks/details/draft';
import { TagPill } from '../components/TagPill';
import { useReturnKey } from '../returnKey';
import { rowChrome, rowHitShape } from '../theme';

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
  onChange,
  options,
  color,
  placeholder,
  onCreate,
  known = [],
  testID,
}: {
  applied: string[];
  onChange: (tags: string[]) => void;
  options: (typed: string) => string[];
  color: (tag: string) => string;
  placeholder: string;
  onCreate?: (name: string) => void;
  /** Every existing tag, so Return finds one beyond the few `options` shown. */
  known?: readonly string[];
  testID: string;
}) {
  const text = useNativeState('');
  const field = useRef<TextFieldRef>(null);
  const [typed, setTyped] = useState('');
  const [focused, setFocused] = useState(false);
  const shown = focused ? options(typed) : [];

  // An option row: the field still holds what was typed, so clear it natively too.
  const apply = (tag: string) => {
    onChange(addTag(applied, tag, true));
    setTyped('');
    field.current?.clear().catch(() => {});
  };
  // Return: the worklet has already emptied the field. A native `clear()` here would land a round
  // trip later and could wipe the first letter of the next tag, so only the JS state is reset.
  const submit = (input: string) => {
    setTyped('');
    const name = input.trim();
    if (!name) {
      field.current?.blur().catch(() => {});
      return;
    }
    const existing = findTag([...applied, ...known, ...options(name)], name);
    if (existing && applied.includes(existing)) return;
    if (existing) return onChange(addTag(applied, existing, true));
    if (onCreate) onCreate(name);
    else onChange(addTag(applied, name));
  };
  const onTextChange = useReturnKey(text, 'clear', (value, returned) => {
    if (returned) submit(value.replace(/\n/g, ''));
    else setTyped(value);
  });

  return (
    <>
      {applied.length > 0 ? (
        <ScrollView modifiers={rowChrome(10)} axes="horizontal" showsIndicators={false}>
          <HStack spacing={6}>
            {applied.map((tag) => (
              <Button
                key={tag}
                testID={`${testID}-remove-${tag}`}
                onPress={() => onChange(applied.filter((t) => t !== tag))}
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
