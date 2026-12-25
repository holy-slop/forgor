import { HStack, Image, Text } from '@expo/ui/swift-ui';
import { font, foregroundStyle, lineLimit } from '@expo/ui/swift-ui/modifiers';
import { useCallback, useMemo, useSyncExternalStore } from 'react';

import type { BoardSession } from '../../data/store/boardSession';
import type { Card, Label } from '../../model';
import { TagPill } from '../../ui/components/TagPill';
import { formatDue } from '../../ui/dateFormat';
import { secondaryText } from '../../ui/theme';
import { cardLabels } from './board';
import { shortPreview } from './preview';
import { useDue } from './useDue';

const small = font({ textStyle: 'footnote' });

/** How many comments the card has; re-renders only when that number changes. */
export function useCommentCount(session: BoardSession, cardId: string) {
  const count = useCallback(() => session.comments(cardId).length, [session, cardId]);
  return useSyncExternalStore(session.subscribe, count);
}

/**
 * A card row's secondary lines, in a task row's order and size: the description where a task's
 * notes go, the due line (with the comment count, as a task's repeat icon), then the label pills.
 * Shared by the card row and the row whose title is being edited.
 */
export function CardLines({ card, labels, session }: {
  card: Card;
  /** The board's labels (the card's are picked by id). */
  labels: readonly Label[];
  session: BoardSession;
}) {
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
