import { Box, Icon } from '@expo/ui/jetpack-compose';
import { size as sized, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';
import type { ColorValue } from 'react-native';

import { symbol } from '../symbols';

/** The icon for an SF Symbol's name. It keeps its place while the picture loads, so nothing jumps. */
export function Glyph({ name, size = 24, tint, label, modifiers = [] }: {
  name: string;
  size?: number;
  /** The colour of the text around it unless given. */
  tint?: ColorValue;
  /** What TalkBack says; without it the icon is decoration. */
  label?: string;
  modifiers?: ModifierConfig[];
}) {
  return (
    <Box contentAlignment="center" modifiers={[...modifiers, sized(size, size)]}>
      <Icon source={symbol(name)} size={size} contentDescription={label} {...(tint !== undefined && { tint })} />
    </Box>
  );
}
