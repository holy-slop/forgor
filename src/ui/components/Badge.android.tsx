import { Box } from '@expo/ui/jetpack-compose';
import { background, clip, Shapes, size as sized } from '@expo/ui/jetpack-compose/modifiers';

import { hexColor } from '../color';
import { Glyph } from './Glyph';

/** A white icon on a coloured circle: list, group and tag icons, and the details List row. */
export function Badge({ icon, color, size = 40, glyphSize = 22 }: {
  icon: string; color?: string; size?: number; glyphSize?: number;
}) {
  return (
    <Box contentAlignment="center" modifiers={[sized(size, size), clip(Shapes.Circle), background(hexColor(color))]}>
      <Glyph name={icon} size={glyphSize} tint="#FFFFFF" />
    </Box>
  );
}
