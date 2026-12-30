import { BasicTextField, Box, Text } from '@expo/ui/jetpack-compose';
import { fillMaxWidth } from '@expo/ui/jetpack-compose/modifiers';

import { useColors } from '../theme';

/** The child of a `BasicTextField` whose text looks like `TITLE_TEXT`: a hint while the field is empty. */
export function FieldPlaceholder({ children }: { children: string }) {
  const { onSurfaceVariant } = useColors();
  return (
    <BasicTextField.DecorationBox>
      <Box modifiers={[fillMaxWidth()]}>
        <BasicTextField.Placeholder>
          <Text color={onSurfaceVariant} maxLines={1} overflow="ellipsis" style={{ typography: 'bodyLarge' }}>{children}</Text>
        </BasicTextField.Placeholder>
        <BasicTextField.InnerTextField />
      </Box>
    </BasicTextField.DecorationBox>
  );
}
