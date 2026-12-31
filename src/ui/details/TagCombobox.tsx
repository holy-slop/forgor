import { Button, HStack, ScrollView, Spacer } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle } from '@expo/ui/swift-ui/modifiers';

import { EntryField } from '../../../modules/native-drag';
import { TagPill } from '../components/TagPill';
import { rowChrome, rowHitShape } from '../theme';
import { useSheetField } from './sheetFields';
import { useEntryField } from './useEntryField';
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
  current,
  onChange,
  options,
  color,
  placeholder,
  onCreate,
  known,
  testID,
}: TagComboboxProps) {
  const { shown, setTyped, setFocused, apply, submit, remove } = useTagCombobox({ applied, current, onChange, options, onCreate, known }, {
    clear() {
      clear();
      tell('');
    },
    // The field does that itself.
    blur() {},
  });
  // Done adds what is left in the field.
  const tell = useSheetField({
    add() {
      const left = text();
      clear();
      tell('');
      submit(left);
    },
  });
  const { field, clear, text, onSubmit, onChangeText } = useEntryField({
    add(tag) {
      tell('');
      submit(tag);
    },
    change(typed) {
      tell(typed);
      setTyped(typed);
    },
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
                onPress={() => remove(tag)}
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
        onSubmit={onSubmit}
        onChangeText={onChangeText}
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
