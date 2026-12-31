import { Box, CircularProgressIndicator, Column, FilledTonalButton, Text } from '@expo/ui/jetpack-compose';
import { fillMaxSize, padding, semantics, testID } from '@expo/ui/jetpack-compose/modifiers';

import { rowChrome, useColors } from '../theme';
import { Glyph } from './Glyph';

type Accent = {
  color?: string;
  /** In the middle of the whole screen, not a row of a list. */
  fill?: boolean;
};

export function EmptyState({ symbol, title, message, action, color, fill = false }: Accent & {
  symbol: string;
  title: string;
  message?: string;
  action?: { label: string; onPress: () => void; testID?: string };
}) {
  const { onSurface, onSurfaceVariant } = useColors();
  return (
    <Column horizontalAlignment="center" verticalArrangement={fill ? 'center' : { spacedBy: 0 }}
      modifiers={[testID('empty-state'), ...(fill ? [fillMaxSize(), padding(32, 32, 32, 32)] : rowChrome(20, 32))]}>
      <Glyph name={symbol} size={40} tint={onSurfaceVariant} />
      <Text color={onSurface} style={{ typography: 'titleMedium', textAlign: 'center' }} modifiers={[padding(0, 10, 0, 0)]}>{title}</Text>
      {message === undefined ? null : (
        <Text color={onSurfaceVariant} style={{ typography: 'bodyMedium', textAlign: 'center' }} modifiers={[padding(0, 4, 0, 0)]}>
          {message}
        </Text>
      )}
      {action ? (
        <FilledTonalButton onClick={action.onPress} colors={color ? { contentColor: color } : undefined}
          modifiers={[padding(0, 16, 0, 0), testID(action.testID ?? 'empty-action')]}>
          <Text>{action.label}</Text>
        </FilledTonalButton>
      ) : null}
    </Column>
  );
}

export function LoadingState({ color, fill = false }: Accent) {
  return (
    <Box contentAlignment="center" modifiers={[...(fill ? [fillMaxSize()] : rowChrome(20)), semantics({ contentDescription: 'Loading' })]}>
      <CircularProgressIndicator color={color} />
    </Box>
  );
}
