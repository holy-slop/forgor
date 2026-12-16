import { rowChrome } from '../../../ui/theme';
import { Button, HStack, ScrollView, Section, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, controlSize, font, tint } from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import { addTag, tagSuggestions } from './draft';
import { FieldText } from './FieldText';

/**
 * Tags as `#tag` chips (tap a chip to remove it) and an add field with suggestions from the
 * account's tag index (`tagIndex(snapshot.tasks)`). `onChange` gets the new list.
 */
export function TagEditor({
  value,
  onChange,
  index,
  accent,
}: {
  value: readonly string[];
  onChange: (tags: string[]) => void;
  index: readonly { tag: string; count: number }[];
  accent: string;
}) {
  const [typed, setTyped] = useState('');
  const [resets, setResets] = useState(0);
  const suggestions = tagSuggestions(index, value, typed).slice(0, 8);
  const add = (input: string, existing = false) => {
    onChange(addTag(value, input, existing));
    setTyped('');
    setResets((n) => n + 1);
  };
  return (
    <Section title="Tags">
      <FieldText
        testID="tag-input"
        label="Add tag"
        placeholder="Add Tag"
        clearOnSubmit
        resetKey={resets}
        onChange={setTyped}
        onSubmitText={add}
      />
      {value.length > 0 ? (
        <ScrollView modifiers={rowChrome(10)} axes="horizontal" showsIndicators={false}>
          <HStack spacing={6}>
            {value.map((tag) => (
              <Button
                key={tag}
                testID={`tag-remove-${tag}`}
                label={`#${tag}`}
                onPress={() => onChange(value.filter((t) => t !== tag))}
                modifiers={[
                  buttonStyle('bordered'),
                  controlSize('small'),
                  tint(accent),
                  accessibilityLabel(`Remove tag ${tag}`),
                ]}
              />
            ))}
          </HStack>
        </ScrollView>
      ) : null}
      {suggestions.length > 0 ? (
        <VStack modifiers={rowChrome(10)} alignment="leading" spacing={4}>
          <Text modifiers={[font({ size: 13 })]}>Suggestions</Text>
          <ScrollView axes="horizontal" showsIndicators={false}>
          <HStack spacing={6}>
            {suggestions.map((tag) => (
              <Button
                key={tag}
                testID={`tag-suggest-${tag}`}
                label={`#${tag}`}
                onPress={() => add(tag, true)}
                modifiers={[buttonStyle('borderless'), controlSize('small'), accessibilityLabel(`Add tag ${tag}`)]}
              />
            ))}
          </HStack>
          </ScrollView>
        </VStack>
      ) : null}
    </Section>
  );
}
