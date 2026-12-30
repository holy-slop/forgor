import { Button, HStack, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, font, foregroundStyle, frame, padding } from '@expo/ui/swift-ui/modifiers';
import { Fragment } from 'react';

import type { ColumnView } from '../../data/store/boardSession';
import type { Card, Label } from '../../model';
import { HeldMark } from '../../ui/components/HeldMark';
import { TagPill } from '../../ui/components/TagPill';
import { rowChrome, rowHitShape, SECONDARY, secondaryText } from '../../ui/theme';
import { useHeld } from '../conflicts/useHeldItems';
import { displayColor, type LeadingAction } from '../deck/board';
import { LeadingControl } from '../deck/RowLeading';
import { useTaggedCard, type TaggedCardsProps } from './useTaggedCards';

const small = font({ textStyle: 'footnote' });

/**
 * A card in the tag view, which is a list view: the board's List-view circle (`rowLeading`), so on a
 * board with a done column it moves the card into that column or back out.
 */
function TaggedCardRow({ card, accent, columns, labels, held, onLead, onOpen }: {
  card: Card;
  accent: string;
  columns: readonly ColumnView[];
  /** The board's labels. */
  labels: readonly Label[];
  /** The card waits on a conflict: the warning mark at the row's end. */
  held: boolean;
  onLead: (action: LeadingAction) => void;
  onOpen: () => void;
}) {
  const { done, leading, overdue, due, pills, spoken } = useTaggedCard(card, columns, labels);
  // The same lines as a task row in this view: title, due date, then the tag pills.
  return (
    <HStack alignment="firstTextBaseline" spacing={12} modifiers={[...rowChrome(10), padding({ vertical: 2 })]}>
      <LeadingControl id={card.id} title={card.title} leading={leading} columns={columns} accent={accent}
        onPress={() => onLead(leading.action)} />
      <Button testID={'tag-card-' + card.id} modifiers={[buttonStyle('plain'), accessibilityLabel(spoken)]} onPress={onOpen}>
        <VStack alignment="leading" spacing={2} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
          <Text modifiers={[foregroundStyle(done ? SECONDARY : 'primary')]}>{card.title}</Text>
          {due ? <Text modifiers={[small, overdue ? foregroundStyle('red') : secondaryText]}>{due}</Text> : null}
          {pills.length ? (
            <HStack spacing={4}>
              {pills.map((label) => <TagPill key={label.id} tag={label.title} color={label.color} />)}
            </HStack>
          ) : null}
        </VStack>
      </Button>
      {held ? <HeldMark kind="card" id={card.id} /> : null}
    </HStack>
  );
}

/** The tag view's cards after its reminders: one section per board, in the board's colour. */
export function TaggedCards({ cards, boards, sessions, open, onLead }: TaggedCardsProps) {
  const held = useHeld();
  return (
    <>
      {boards.map(({ board, columns, labels }) => {
        const shown = cards.filter((c) => c.boardId === board.id);
        const session = sessions.find((s) => s.boardId === board.id);
        if (!shown.length || !session) return null;
        const accent = displayColor(board.color);
        return (
          <Fragment key={board.id}>
            <HStack modifiers={rowChrome(10)}>
              <Text modifiers={[font({ textStyle: 'title3', weight: 'bold' }), foregroundStyle(accent)]}>{board.title}</Text>
            </HStack>
            {shown.map((card) => (
              <TaggedCardRow key={card.id} card={card} accent={accent} columns={columns} labels={labels}
                held={held.card(board.id, card.id)}
                onLead={(action) => onLead(session, card, action)} onOpen={() => open(board.id, card.id)} />
            ))}
          </Fragment>
        );
      })}
    </>
  );
}
