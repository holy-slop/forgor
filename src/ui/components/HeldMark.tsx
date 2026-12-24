import { Image } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';

/**
 * The trailing mark of a task or card row waiting on an unresolved conflict. Its testID is
 * `held-task-<uid>` or `held-card-<id>`, on every screen.
 */
export function HeldMark({ kind, id }: { kind: 'task' | 'card'; id: string | number }) {
  return (
    <Image systemName="exclamationmark.triangle" size={15} color="#FF9500" testID={`held-${kind}-${id}`}
      modifiers={[accessibilityLabel('Conflict')]} />
  );
}
