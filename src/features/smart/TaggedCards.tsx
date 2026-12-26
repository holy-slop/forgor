import { Button, HStack, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, font, foregroundStyle, frame, padding } from '@expo/ui/swift-ui/modifiers';
import { Fragment, useMemo, useSyncExternalStore } from 'react';

import type { BoardSession, BoardSnapshot, ColumnView } from '../../data/store/boardSession';
import { selectBoards } from '../../data/store/selectors';
import { tagKey, type Card, type Label } from '../../model';
import { HeldMark } from '../../ui/components/HeldMark';
import { TagPill } from '../../ui/components/TagPill';
import { formatDue } from '../../ui/dateFormat';
import { useQuery } from '../../ui/useQuery';
import { rowChrome, rowHitShape, SECONDARY, secondaryText } from '../../ui/theme';
import { useHeld } from '../conflicts/useHeldItems';
import { cardLabels, displayColor, rowLeading, type LeadingAction } from '../deck/board';
import { LeadingControl } from '../deck/RowLeading';
import { useDue } from '../deck/useDue';
import { cardsWithLabel } from './logic';

/** What a tag view needs from Root to show cards: the boards' sessions and the card sheet. */
export interface TagDeck {
  session: (boardId: string) => BoardSession;
  /** Opens the card details sheet. */
  open: (boardId: string, cardId: string) => void;
}

const small = font({ textStyle: 'footnote' });
const sameName = (a: string, b: string) => tagKey(a) === tagKey(b);

/** One combined external store over several board sessions; the snapshot array changes only with them. */
function boardsStore(sessions: readonly BoardSession[]) {
  let last: BoardSnapshot[] = [];
  return {
    subscribe(listener: () => void) {
      const stops = sessions.map((s) => s.subscribe(listener));
      return () => stops.forEach((stop) => stop());
    },
    getSnapshot() {
      const next = sessions.map((s) => s.getSnapshot());
      if (next.length !== last.length || next.some((s, i) => s !== last[i])) last = next;
      return last;
    },
  };
}

/**
 * The cards of a tag view: on the open boards with a label named like the first tag, the cards that
 * carry every tag of the view (like its reminders).
 */
export function useTaggedCards(deck: TagDeck | undefined, tags: readonly string[]) {
  const open = useQuery(selectBoards);
  const sessionOf = deck?.session;
  const [first, ...more] = tags;
  const sessions = useMemo(() => (sessionOf && first ? open.map((b) => sessionOf(b.id)) : []), [open, sessionOf, first]);
  const store = useMemo(() => boardsStore(sessions), [sessions]);
  const snapshots = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const boards = snapshots.filter((s) => !s.removed && s.labels.some((l) => sameName(l.title, first ?? '')));
  const cards = cardsWithLabel(boards, first ?? '').filter((card) => {
    const labels = cardLabels(card, boards.find((b) => b.board.id === card.boardId)?.labels ?? []);
    return more.every((tag) => labels.some((l) => sameName(l.title, tag)));
  });
  return { cards, boards, sessions };
}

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
  const done = !!card.done;
  const leading = rowLeading(columns, card.columnId, done, 'list');
  const overdue = useDue(card.due, done)?.overdue;
  const due = card.due ? formatDue(card.due) : undefined;
  const pills = cardLabels(card, labels);
  const spoken = [card.title, ...pills.map((l) => l.title), due && 'Due ' + due].filter(Boolean).join(', ');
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
export function TaggedCards({ cards, boards, sessions, open, onLead }: {
  cards: readonly Card[];
  boards: readonly BoardSnapshot[];
  sessions: readonly BoardSession[];
  open: (boardId: string, cardId: string) => void;
  /** A card's circle was tapped: run `action` (`runLeading`). */
  onLead: (session: BoardSession, card: Card, action: LeadingAction) => void;
}) {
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
