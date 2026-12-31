import { Column, Text, TextButton } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, padding, semantics, testID } from '@expo/ui/jetpack-compose/modifiers';

import { unspoken } from '../../../modules/forgor-compose';
import { copyText } from '../../platform/clipboard';
import { ROW_SIDE_INSET, useColors } from '../theme';
import type { GoneNoticeProps } from './goneProps';
import { EmptyState } from './States';

/** What a list or board that was deleted elsewhere shows while its screen is open: that it was, and what was being typed. */
export function GoneNotice({ what, gone, typed }: GoneNoticeProps) {
  const { onSurface, onSurfaceVariant } = useColors();
  return (
    <Column modifiers={[fillMaxWidth()]}>
      {gone ? <EmptyState symbol="trash" title={`This ${what} was deleted.`} /> : null}
      {typed === undefined ? null : (
        <Column modifiers={[fillMaxWidth(), padding(0, 8, 0, 8)]}>
          <Text color={onSurfaceVariant} style={{ typography: 'bodyMedium' }} modifiers={[padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 0)]}>
            You were typing:
          </Text>
          <Text color={onSurface} style={{ typography: 'bodyLarge' }}
            modifiers={[testID('gone-typed'), padding(ROW_SIDE_INSET, 4, ROW_SIDE_INSET, 0)]}>{typed}</Text>
          <Column modifiers={[padding(4, 0, 4, 0)]}>
            <TextButton onClick={() => void copyText(typed)}
              modifiers={[testID('gone-copy'), semantics({ contentDescription: 'Copy what you were typing' })]}>
              <Text modifiers={[unspoken()]}>Copy</Text>
            </TextButton>
          </Column>
        </Column>
      )}
    </Column>
  );
}
