import { Button, Image } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonBorderShape,
  buttonStyle,
  frame,
  padding,
  tint,
} from '@expo/ui/swift-ui/modifiers';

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
        padding({ trailing: 20, bottom: 12 }),
      ]}>
      <Image systemName="plus" size={24} color="white" modifiers={[frame({ width: 40, height: 40 })]} />
    </Button>
  );
}
