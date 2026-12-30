import { Text } from '@expo/ui/jetpack-compose';
import { background, clip, padding, Shapes } from '@expo/ui/jetpack-compose/modifiers';

import { badgeBackground, badgeInk } from '../theme';

export function TagPill({ tag, color }: { tag: string; color: string }) {
  return (
    <Text color={badgeInk(color)} style={{ typography: 'labelMedium', fontWeight: '600' }}
      modifiers={[clip(Shapes.RoundedCorner(50)), background(badgeBackground(color)), padding(10, 3, 10, 3)]}>
      {tag}
    </Text>
  );
}
