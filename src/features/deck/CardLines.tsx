import { HStack, Image, Text } from '@expo/ui/swift-ui';
import { font, foregroundStyle, lineLimit } from '@expo/ui/swift-ui/modifiers';
import { useMemo } from 'react';

import type { DeckCard } from '../../data/deck';
import { TagPill } from '../../ui/components/TagPill';
import { secondaryText } from '../../ui/theme';
import { formatDue } from '../tasks/TaskRowDetails';
import { shortPreview } from './preview';
import { useDue } from './useDue';

const small = font({ textStyle: 'footnote' });

/**
 * A card row's secondary lines, in a task row's order and size: the description where a task's
 * notes go, the due line (with the comment count, as a task's repeat icon), then the label pills.
 * Shared by the card row and the row whose title is being edited.
 */
export function CardLines({ card }: { card: DeckCard }) {
  const { labels, commentsCount } = card;
  const description = useMemo(() => shortPreview(card.description), [card.description]);
  const due = useDue(card.duedate, !!card.done);
  const dueText = card.duedate ? formatDue(card.duedate) : undefined;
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
      {labels.length ? (
        <HStack spacing={4}>{labels.map(label => <TagPill key={label.id} tag={label.title} color={label.color} />)}</HStack>
      ) : null}
    </>
  );
}
