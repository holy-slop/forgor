import { Text } from '@expo/ui/jetpack-compose';
import type { ReactElement } from 'react';

import type { ColumnView } from '../../data/store/boardSession';
import type { Card, Label } from '../../model';
import { TagPill } from '../../ui/components/TagPill';
import { useColors } from '../../ui/theme';
import { useHeld } from '../conflicts/useHeldItems';
import { displayColor, type LeadingAction } from '../deck/board';
import { SMALL } from '../tasks/TaskRowDetails';
import { CardRow, Pills } from './CardRow';
import { SectionHeading } from './SectionHeading';
import { useTaggedCard, type TaggedCardsProps } from './useTaggedCards';

function TaggedCardRow({ card, accent, columns, labels, onLead, onOpen }: {
  card: Card;
  accent: string;
  columns: readonly ColumnView[];
  /** The board's labels. */
  labels: readonly Label[];
  onLead(action: LeadingAction): void;
  onOpen(): void;
}) {
  const held = useHeld();
  const { onSurfaceVariant, error } = useColors();
  // In a list view the leading control is always a circle.
  const { done, leading, overdue, due, pills, spoken } = useTaggedCard(card, columns, labels);
  return (
    <CardRow id={card.id} testID={'tag-card-' + card.id} title={card.title} label={spoken} color={accent}
      done={leading.kind === 'circle' && leading.checked} held={held.card(card.boardId, card.id)}
      onToggle={() => onLead(leading.action)} onOpen={onOpen}>
      {due ? <Text color={overdue && !done ? error : onSurfaceVariant} style={SMALL}>{due}</Text> : null}
      {pills.length ? <Pills>{pills.map(label => <TagPill key={label.id} tag={label.title} color={label.color} />)}</Pills> : null}
    </CardRow>
  );
}

/**
 * The tag view's cards after its reminders: a heading per board, in the board's colour, and its cards. Rows
 * for the list, not a component as on iOS, so that only those in view are drawn.
 */
export function taggedCards({ cards, boards, sessions, open, onLead }: TaggedCardsProps): ReactElement[] {
  return boards.flatMap(({ board, columns, labels }) => {
    const shown = cards.filter(c => c.boardId === board.id);
    const session = sessions.find(s => s.boardId === board.id);
    if (!shown.length || !session) return [];
    const accent = displayColor(board.color);
    return [
      <SectionHeading key={'board:' + board.id} title={board.title} color={accent} testID={'section-title-' + board.id} />,
      ...shown.map(card => (
        <TaggedCardRow key={'card:' + card.id} card={card} accent={accent} columns={columns} labels={labels}
          onLead={action => onLead(session, card, action)} onOpen={() => open(board.id, card.id)} />
      )),
    ];
  });
}
