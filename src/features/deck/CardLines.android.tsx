import { Row, Text } from '@expo/ui/jetpack-compose';
import { useMemo } from 'react';

import { Glyph } from '../../ui/components/Glyph';
import { TagPill } from '../../ui/components/TagPill';
import { formatDue } from '../../ui/dateFormat';
import { useColors } from '../../ui/theme';
import { Pills } from '../smart/CardRow';
import { SMALL } from '../tasks/TaskRowDetails';
import { cardLabels } from './board';
import type { CardLinesProps } from './boardProps';
import { shortPreview } from './preview';
import { useCommentCount } from './useCommentCount';
import { useDue } from './useDue';

export { useCommentCount } from './useCommentCount';

/** Below a card's title: the description, the date with the number of comments, and the labels as pills. */
export function CardLines({ card, labels, session }: CardLinesProps) {
  const { onSurfaceVariant, error } = useColors();
  const comments = useCommentCount(session, card.id);
  const pills = useMemo(() => cardLabels(card, labels), [card, labels]);
  const description = useMemo(() => shortPreview(card.description), [card.description]);
  const due = useDue(card.due, !!card.done);
  return (
    <>
      {description ? <Text color={onSurfaceVariant} maxLines={2} overflow="ellipsis" style={SMALL}>{description}</Text> : null}
      {card.due || comments ? (
        <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 10 }}>
          {card.due ? <Text color={due?.overdue ? error : onSurfaceVariant} style={SMALL}>{formatDue(card.due)}</Text> : null}
          {comments ? (
            <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 4 }}>
              <Glyph name="bubble.left" size={16} tint={onSurfaceVariant} />
              <Text color={onSurfaceVariant} style={SMALL}>{String(comments)}</Text>
            </Row>
          ) : null}
        </Row>
      ) : null}
      {pills.length ? <Pills>{pills.map(label => <TagPill key={label.id} tag={label.title} color={label.color} />)}</Pills> : null}
    </>
  );
}
