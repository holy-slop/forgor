import { Button, HStack, ScrollView, Spacer } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle } from '@expo/ui/swift-ui/modifiers';
import { useLayoutEffect, useRef, useState } from 'react';

import { EntryField, type EntryFieldRef } from '../../../modules/native-drag';
import { addTag, findTag } from '../../model';
import { TagPill } from '../components/TagPill';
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
  const field = useRef<EntryFieldRef>(null);
  const [typed, setTyped] = useState('');
  const [focused, setFocused] = useState(false);
  const shown = focused ? options(typed) : [];

  // The next tag can come before the render that shows the last one.
  const latest = useRef(applied);
  useLayoutEffect(() => { latest.current = applied; });
  const change = (tags: string[]) => {
    latest.current = tags;
    onChange(tags);
  };

  // An option row: the field still holds what was typed.
  const apply = (tag: string) => {
    change(addTag(latest.current, tag, true));
    setTyped('');
    field.current?.clear().catch(() => {});
  };
  // Return: the field has emptied itself. A native `clear()` here would land a round trip later
  // and could wipe the first letter of the next tag, so only the JS state is reset.
  const submit = (name: string) => {
    setTyped('');
    const tags = latest.current;
    const existing = findTag([...tags, ...known, ...options(name)], name);
    if (existing && tags.includes(existing)) return;
    if (existing) return change(addTag(tags, existing, true));
    if (onCreate) onCreate(name);
    else change(addTag(tags, name));
  };

  return (
    <>
      {applied.length > 0 ? (
        <ScrollView modifiers={rowChrome(10)} axes="horizontal" showsIndicators={false}>
          <HStack spacing={6}>
            {applied.map((tag) => (
              <Button
                key={tag}
                testID={`${testID}-remove-${tag}`}
                onPress={() => change(latest.current.filter((t) => t !== tag))}
                modifiers={[buttonStyle('plain'), accessibilityLabel(`Remove ${tag}`)]}
              >
                <TagPill tag={tag} color={color(tag)} />
              </Button>
            ))}
          </HStack>
        </ScrollView>
      ) : null}
      <EntryField
        ref={field}
        testID={`${testID}-field`}
        label={placeholder}
        placeholder={placeholder}
        entries={applied.length}
        autocorrect={false}
        blurOnEmptyReturn
        onSubmit={submit}
        onChangeText={setTyped}
        onFocusChange={setFocused}
        modifiers={rowChrome(10)}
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
