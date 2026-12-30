import { BasicTextField, Box, Row, useNativeState } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, height, padding, semantics, testID, weight } from '@expo/ui/jetpack-compose/modifiers';

import { useEditingActivity } from '../editingActivity';
import { TITLE_TEXT, useColors } from '../theme';
import { useBack } from '../useBack';
import { BarButton } from './BarButton';
import { FieldPlaceholder } from './FieldPlaceholder';

/**
 * A search field with its own way back. On Android it takes the place of the top bar: pass it as `Screen`'s
 * `search`. Mount it to open the search (it takes focus), unmount it on Cancel, which is also what Back
 * does. While open it counts as an editor (`editingActivity`), so the conflict editor doesn't cover it.
 */
export function BottomSearchField({
  query, onChange, onCancel, placeholder = 'Search', testIDPrefix = 'list-search', isEditor = true,
}: {
  query: string;
  onChange: (query: string) => void;
  onCancel: () => void;
  placeholder?: string;
  /** Before `-field`, `-clear` and `-cancel`. */
  testIDPrefix?: string;
  /** false: the screen itself says when its search counts as an editor (Home, once something is typed). */
  isEditor?: boolean;
}) {
  useEditingActivity(isEditor);
  useBack(true, onCancel);
  const { onSurface, primary } = useColors();
  // Seeded once: the field owns its text and reports every edit through onChange.
  const text = useNativeState(query);
  return (
    <Row verticalAlignment="center" modifiers={[fillMaxWidth(), height(64), padding(4, 0, 4, 0)]}>
      <BarButton icon="chevron.left" label="Cancel search" testID={testIDPrefix + '-cancel'} onPress={onCancel} />
      <Box modifiers={[weight(1), padding(8, 0, 8, 0)]}>
        <BasicTextField value={text} autoFocus singleLine cursorColor={primary} onValueChange={onChange}
          textStyle={{ ...TITLE_TEXT, color: onSurface }}
          keyboardOptions={{ capitalization: 'none', autoCorrectEnabled: false, imeAction: 'search' }}
          modifiers={[testID(testIDPrefix + '-field'), semantics({ contentDescription: placeholder }), fillMaxWidth()]}>
          <FieldPlaceholder>{placeholder}</FieldPlaceholder>
        </BasicTextField>
      </Box>
      {query ? (
        <BarButton icon="xmark" label="Clear search" testID={testIDPrefix + '-clear'} onPress={() => {
          text.set('');
          onChange('');
        }} />
      ) : null}
    </Row>
  );
}
