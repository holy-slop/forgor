import { Button, HStack, Image, TextField, useNativeState } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  autocorrectionDisabled,
  buttonStyle,
  frame,
  glassEffect,
  padding,
  submitLabel,
  textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';

import { useEditingActivity } from '../editingActivity';
import { secondaryText } from '../theme';

/**
 * A search field pinned to the bottom of the screen, above the keyboard. @expo/ui 58's
 * `searchable` has no bottom placement a pushed screen can open from its own button (no
 * `isPresented`, no focus binding), so this is a plain `TextField`. Place it last in a
 * `ZStack` with bottom alignment; SwiftUI's keyboard avoidance lifts it with the keyboard.
 * Mount it to open the search (it takes focus), unmount it on Cancel. While open it counts as an
 * editor (`editingActivity`), so the conflict editor doesn't cover it.
 */
export function BottomSearchField({
  query,
  onChange,
  onCancel,
  placeholder = 'Search',
}: {
  query: string;
  onChange: (query: string) => void;
  onCancel: () => void;
  placeholder?: string;
}) {
  useEditingActivity(true);
  // Seeded once: the field owns its text and reports every edit through onChange.
  const text = useNativeState(query);
  return (
    <HStack spacing={12} modifiers={[frame({ maxWidth: Infinity }), padding({ horizontal: 16, vertical: 8 })]}>
      <HStack
        spacing={6}
        modifiers={[padding({ horizontal: 12, vertical: 10 }), glassEffect({ glass: { variant: 'regular' }, shape: 'capsule' })]}
      >
        <Image systemName="magnifyingglass" size={15} modifiers={[secondaryText]} />
        <TextField
          testID="list-search-field"
          text={text}
          placeholder={placeholder}
          autoFocus
          onTextChange={onChange}
          modifiers={[
            textInputAutocapitalization('never'),
            autocorrectionDisabled(),
            submitLabel('search'),
            accessibilityLabel(placeholder),
          ]}
        />
        {query ? (
          <Button
            testID="list-search-clear"
            modifiers={[buttonStyle('borderless'), accessibilityLabel('Clear search')]}
            onPress={() => {
              text.set('');
              onChange('');
            }}
          >
            <Image systemName="xmark.circle.fill" size={15} modifiers={[secondaryText]} />
          </Button>
        ) : null}
      </HStack>
      <Button
        label="Cancel"
        testID="list-search-cancel"
        modifiers={[buttonStyle('borderless'), accessibilityLabel('Cancel search')]}
        onPress={onCancel}
      />
    </HStack>
  );
}
