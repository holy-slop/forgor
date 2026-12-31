import { Button, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, textSelection } from '@expo/ui/swift-ui/modifiers';

import { copyText } from '../../platform/clipboard';
import { rowChrome, secondaryText } from '../theme';
import type { GoneNoticeProps } from './goneProps';
import { EmptyState } from './States';

/** The rows of a list or board that was deleted elsewhere while its screen is open: that it was, and what was being typed. */
export function GoneNotice({ what, gone, typed }: GoneNoticeProps) {
  return (
    <>
      {gone ? <EmptyState symbol="trash" title={`This ${what} was deleted.`} /> : null}
      {typed === undefined ? null : (
        <VStack alignment="leading" spacing={5} modifiers={rowChrome(10)}>
          <Text modifiers={[secondaryText]}>You were typing:</Text>
          <Text testID="gone-typed" modifiers={[textSelection(true)]}>{typed}</Text>
          <Button label="Copy" testID="gone-copy" modifiers={[buttonStyle('borderless'), accessibilityLabel('Copy what you were typing')]}
            onPress={() => void copyText(typed)} />
        </VStack>
      )}
    </>
  );
}
