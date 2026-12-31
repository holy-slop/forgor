import { IconButton } from '@expo/ui/jetpack-compose';
import { alpha, semantics, testID } from '@expo/ui/jetpack-compose/modifiers';
import type { ColorValue } from 'react-native';

import { useColors } from '../theme';
import { Glyph } from './Glyph';

/** An icon to tap, 48 dp large: in the top bar, or at the end of a row beside the row's own tap area. */
export function BarButton({ icon, label, testID: id, tint, size, enabled = true, onPress }: {
  icon: string;
  /** What TalkBack says. */
  label: string;
  testID: string;
  /** `onSurface` unless given. */
  tint?: ColorValue;
  /** The icon's; 24 unless given. */
  size?: number;
  enabled?: boolean;
  onPress(): void;
}) {
  const { onSurface } = useColors();
  return (
    <IconButton onClick={onPress} enabled={enabled} modifiers={[testID(id), semantics({ contentDescription: label })]}>
      {/* With its own colour: the button's default stays that of the old theme when the phone turns dark. */}
      <Glyph name={icon} size={size} tint={tint ?? onSurface} modifiers={enabled ? [] : [alpha(0.38)]} />
    </IconButton>
  );
}
