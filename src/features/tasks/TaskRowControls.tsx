import { Button, Image, Spacer } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  Animation,
  animation,
  buttonStyle,
  contentTransition,
  frame,
  rotationEffect,
} from '@expo/ui/swift-ui/modifiers';

/** The completion circle; filled in the list colour when completed. */
export function CompletionCircle({
  uid,
  title,
  completed,
  color,
  onToggle,
  testID,
  label,
}: {
  uid: string;
  title: string;
  completed: boolean;
  color: string;
  onToggle: () => void;
  /** Defaults to `check-${uid}`. */
  testID?: string;
  /** VoiceOver label; defaults to one naming the title. */
  label?: string;
}) {
  return (
    <Button
      testID={testID ?? `check-${uid}`}
      onPress={onToggle}
      // VoiceOver would otherwise read the SF Symbol name ("Circle").
      modifiers={[
        buttonStyle('borderless'),
        accessibilityLabel(label ?? (completed ? `Mark “${title}” as not completed` : `Complete “${title}”`)),
      ]}>
      <Image
        systemName={completed ? 'largecircle.fill.circle' : 'circle'}
        size={22}
        color={completed ? color : '#C7C7CC'}
        modifiers={[
          contentTransition('symbolEffect', {
            symbolEffect: { effect: 'replace', direction: 'downUp' },
          }),
          animation(Animation.snappy(), completed),
        ]}
      />
    </Button>
  );
}

/** The chevron that shows or hides a task's subtasks; a zero-width spacer when it has none. */
export function DisclosureChevron({
  uid,
  title,
  hasChildren,
  isCollapsed,
  onToggle,
}: {
  uid: string;
  title: string;
  hasChildren: boolean;
  isCollapsed: boolean;
  onToggle: () => void;
}) {
  if (!hasChildren) return <Spacer modifiers={[frame({ width: 0 })]} />;
  return (
    <Button
      testID={`disclosure-${uid}`}
      onPress={onToggle}
      modifiers={[
        buttonStyle('borderless'),
        accessibilityLabel(isCollapsed ? `Show subtasks of “${title}”` : `Hide subtasks of “${title}”`),
      ]}>
      <Image
        systemName="chevron.right"
        size={14}
        color="#8E8E93"
        modifiers={[
          rotationEffect(isCollapsed ? 0 : 90),
          animation(Animation.snappy(), isCollapsed),
          frame({ width: 28, height: 28 }),
        ]}
      />
    </Button>
  );
}

/** Reminders' ⓘ on the row being edited: opens the task's details. */
export function InfoButton({
  uid,
  title,
  color,
  onPress,
  testID,
}: {
  uid: string;
  title: string;
  color: string;
  onPress: () => void;
  /** Defaults to `info-${uid}`. */
  testID?: string;
}) {
  return (
    <Button
      testID={testID ?? `info-${uid}`}
      onPress={onPress}
      modifiers={[buttonStyle('borderless'), accessibilityLabel(`Details of “${title}”`)]}>
      <Image systemName="info.circle" size={20} color={color} modifiers={[frame({ width: 28, height: 28 })]} />
    </Button>
  );
}
