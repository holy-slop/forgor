import { BasicTextField, Box, Text } from '@expo/ui/jetpack-compose';
import { fillMaxWidth } from '@expo/ui/jetpack-compose/modifiers';

import { spoken } from '../../../modules/forgor-compose';
import { useColors } from '../theme';

/**
 * The child of a `BasicTextField` whose text looks like `TITLE_TEXT`: a hint while the field is empty. Give
 * the field the same words as `contentDescription`, which TalkBack adds to its text; so the hint is hidden.
 */
export function FieldPlaceholder({ children }: { children: string }) {
  const { onSurfaceVariant } = useColors();
  return (
    <BasicTextField.DecorationBox>
      <Box modifiers={[fillMaxWidth()]}>
        <BasicTextField.Placeholder>
          <Text color={onSurfaceVariant} maxLines={1} overflow="ellipsis" style={{ typography: 'bodyLarge' }}
            modifiers={[spoken({ hidden: true })]}>
            {children}
          </Text>
        </BasicTextField.Placeholder>
        <BasicTextField.InnerTextField />
      </Box>
    </BasicTextField.DecorationBox>
  );
}
