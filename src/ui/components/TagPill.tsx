import { Text } from '@expo/ui/swift-ui';
import { background, clipShape, font, foregroundStyle, lineLimit, padding } from '@expo/ui/swift-ui/modifiers';

import { FlowRow } from '../../../modules/native-drag';
import { badgeBackground, badgeInk } from '../theme';

/** A tag or label as a pill. Its text stays on one line: too long, it ends with an ellipsis. */
export function TagPill({ tag, color }: { tag: string; color: string }) {
  return (
    <Text modifiers={[
      font({ textStyle: 'caption', weight: 'semibold' }), foregroundStyle(badgeInk(color)), lineLimit(1),
      padding({ horizontal: 8, vertical: 3 }), background(badgeBackground(color)), clipShape('capsule'),
    ]}>{tag}</Text>
  );
}

/** A task or card row's pills, on as many lines as they need. A pill that doesn't fit goes to the next line as a whole. */
export function TagPills({ tags }: { tags: readonly { id: string; title: string; color: string }[] }) {
  if (!tags.length) return null;
  return <FlowRow spacing={4}>{tags.map(({ id, title, color }) => <TagPill key={id} tag={title} color={color} />)}</FlowRow>;
}
