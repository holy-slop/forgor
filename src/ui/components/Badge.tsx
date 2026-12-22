import { Image } from '@expo/ui/swift-ui';
import { accessibilityHidden, background, frame, shapes } from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';

import { DEFAULT_LIST_COLOR } from '../theme';

type Icon = NonNullable<ComponentProps<typeof Image>['systemName']>;

/** A white SF Symbol on a coloured circle: list, group and tag icons, and the details List row. */
export function Badge({ icon, color = DEFAULT_LIST_COLOR, size = 40, glyphSize = 25 }: {
  icon: string; color?: string; size?: number; glyphSize?: number;
}) {
  return <Image systemName={icon as Icon} color="#FFFFFF" size={glyphSize}
    modifiers={[accessibilityHidden(), frame({ width: size, height: size }), background(color, shapes.circle())]} />;
}
