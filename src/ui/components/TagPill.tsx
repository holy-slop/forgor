import { Text } from '@expo/ui/swift-ui';
import { background, clipShape, font, foregroundStyle, padding } from '@expo/ui/swift-ui/modifiers';

import { badgeBackground, badgeInk } from '../theme';

export function TagPill({ tag, color }: { tag: string; color: string }) {
  return (
    <Text modifiers={[
      font({ textStyle: 'caption', weight: 'semibold' }), foregroundStyle(badgeInk(color)),
      padding({ horizontal: 8, vertical: 3 }), background(badgeBackground(color)), clipShape('capsule'),
    ]}>{tag}</Text>
  );
}
