import type { ReactNode } from 'react';

import { Badge } from '../components/Badge';
import { FormRow } from '../components/Form';
import { Glyph } from '../components/Glyph';
import { Menu } from '../components/Menu';
import { useColors } from '../theme';

/**
 * A picker row in a details form (List for tasks, Column for cards): a round badge, the label, the current
 * value in secondary text and arrows. Tapping it opens a menu of `children` (`MenuItem`s), and nothing else
 * in the sheet changes place.
 */
export function PickerRow({ label, value, icon, color, testID, children }: {
  label: string;
  value: string;
  icon: string;
  color: string;
  testID: string;
  /** The menu items. */
  children: ReactNode;
}) {
  const { onSurfaceVariant } = useColors();
  return (
    <Menu trigger={open => (
      <FormRow label={label} value={value} testID={testID} onPress={open} leading={<Badge icon={icon} color={color} size={32} glyphSize={18} />}
        trailing={<Glyph name="chevron.up.chevron.down" size={18} tint={onSurfaceVariant} />} />
    )}>
      {children}
    </Menu>
  );
}
