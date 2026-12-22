import { HStack, Image, Menu, Spacer, Text } from '@expo/ui/swift-ui';
import { foregroundStyle } from '@expo/ui/swift-ui/modifiers';
import type { ReactNode } from 'react';

import { Badge } from '../components/Badge';
import { rowChrome, rowHitShape, secondaryText } from '../theme';

/**
 * A Reminders-style picker row in a details form (List for tasks, Column for cards): a round
 * badge, the label, the current value in secondary text and a chevron. Tapping it opens a `Menu`
 * of `children` (there is no navigation inside the sheet).
 */
export function PickerRow({ label, value, icon, color, testID, children }: {
  label: string;
  value: string;
  icon: string;
  color: string;
  /** On the row itself; a Menu's own testID would propagate to its items. */
  testID: string;
  /** The menu items. */
  children: ReactNode;
}) {
  return (
    <Menu modifiers={rowChrome(10)} label={
      <HStack spacing={12} modifiers={[rowHitShape()]} testID={testID}>
        <Badge icon={icon} color={color} size={30} glyphSize={17} />
        <Text modifiers={[foregroundStyle('primary')]}>{label}</Text>
        <Spacer />
        <Text modifiers={[secondaryText]}>{value}</Text>
        <Image systemName="chevron.right" size={12} color="#8E8E93" />
      </HStack>
    }>
      {children}
    </Menu>
  );
}
