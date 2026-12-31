import { HStack, Image, Text } from '@expo/ui/swift-ui';
import { font, foregroundStyle, lineLimit } from '@expo/ui/swift-ui/modifiers';
import { useMemo } from 'react';

import { TagPill } from '../../ui/components/TagPill';
import { formatDue } from '../../ui/dateFormat';
import { secondaryText } from '../../ui/theme';
import { cardLabels } from './board';
import type { CardLinesProps } from './boardProps';
import { shortPreview } from './preview';
import { useCommentCount } from './useCommentCount';
import { useDue } from './useDue';

export { useCommentCount } from './useCommentCount';

const small = font({ textStyle: 'footnote' });

/**
 * A card row's secondary lines, in a task row's order and size: the description where a task's
 * notes go, the due line (with the comment count, as a task's repeat icon), then the label pills.
 * Shared by the card row and the row whose title is being edited.
 */
export function CardLines({ card, labels, session }: CardLinesProps) {
  const commentsCount = useCommentCount(session, card.id);
  const pills = useMemo(() => cardLabels(card, labels), [card, labels]);
  const description = useMemo(() => shortPreview(card.description), [card.description]);
  const due = useDue(card.due, !!card.done);
  const dueText = card.due ? formatDue(card.due) : undefined;
  return (
    <>
      {description ? <Text modifiers={[small, secondaryText, lineLimit(2)]}>{description}</Text> : null}
      {dueText || commentsCount > 0 ? (
        <HStack spacing={5}>
          {dueText ? <Text modifiers={[small, due?.overdue ? foregroundStyle('red') : secondaryText]}>{dueText}</Text> : null}
          {commentsCount > 0 ? (
            <HStack spacing={2}>
              <Image systemName="bubble.left" modifiers={[small, secondaryText]} />
              <Text modifiers={[small, secondaryText]}>{String(commentsCount)}</Text>
            </HStack>
          ) : null}
        </HStack>
      ) : null}
      {pills.length ? (
        <HStack spacing={4}>{pills.map(label => <TagPill key={label.id} tag={label.title} color={label.color} />)}</HStack>
      ) : null}
    </>
  );
}
