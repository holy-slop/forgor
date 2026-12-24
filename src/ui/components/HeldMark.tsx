import { Image } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';

/** The trailing mark of a task or card row waiting on an unresolved conflict (spec "Conflict editor"). */
export function HeldMark({ id }: { id: string | number }) {
  return (
    <Image systemName="exclamationmark.triangle" size={15} color="#FF9500" testID={'held-' + id}
      modifiers={[accessibilityLabel('Conflict')]} />
  );
}
