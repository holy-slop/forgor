import { Button, Image, Text } from '@expo/ui/swift-ui';
import {
  accessibilityHidden,
  accessibilityLabel,
  buttonBorderShape,
  buttonStyle,
  frame,
  padding,
  tint,
} from '@expo/ui/swift-ui/modifiers';

import { rowChrome } from '../theme';

const bottomGap = 12;
const labelSize = 40;

/** Scroll the last info button clear of the glass button, including its native bezel. */
export function AddBubbleInset() {
  const bezel = 12; // Allow for the system glass style around the label.
  const height = labelSize + 2 * bezel + bottomGap + 8;
  return <Text modifiers={[...rowChrome(0), frame({ height }), accessibilityHidden()]}>{' '}</Text>;
}

/**
 * Reminders' round + button at the bottom right, in the list colour. Place it last in a
 * `ZStack alignment="bottomTrailing"` over the list.
 */
export function AddBubble({
  color,
  label,
  testID,
  onPress,
}: {
  color: string;
  /** VoiceOver label, e.g. "New Reminder". */
  label: string;
  testID: string;
  onPress: () => void;
}) {
  return (
    <Button
      testID={testID}
      onPress={onPress}
      modifiers={[
        buttonStyle('glassProminent'),
        buttonBorderShape('circle'),
        tint(color),
        accessibilityLabel(label),
        padding({ trailing: 20, bottom: bottomGap }),
      ]}>
      <Image systemName="plus" size={24} color="white" modifiers={[frame({ width: labelSize, height: labelSize })]} />
    </Button>
  );
}
