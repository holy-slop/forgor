import { useMemo, useSyncExternalStore } from 'react';

import type { BoardSession, BoardSnapshot, ColumnView } from '../../data/store/boardSession';
import { selectBoards } from '../../data/store/selectors';
import { tagKey, type Card, type Label } from '../../model';
import { formatDue } from '../../ui/dateFormat';
import { useQuery } from '../../ui/useQuery';
import { cardLabels, rowLeading, type LeadingAction } from '../deck/board';
import { useDue } from '../deck/useDue';
import { cardsWithLabel } from './logic';

/** What a tag view needs from Root to show cards: the boards' sessions and the card sheet. */
export interface TagDeck {
  session: (boardId: string) => BoardSession;
  /** Opens the card details sheet. */
  open: (boardId: string, cardId: string) => void;
}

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

export interface TaggedCardsProps {
  cards: readonly Card[];
  boards: readonly BoardSnapshot[];
  sessions: readonly BoardSession[];
  open: (boardId: string, cardId: string) => void;
  /** A card's circle was tapped: run `action` (`runLeading`). */
  onLead: (session: BoardSession, card: Card, action: LeadingAction) => void;
}

/** What a tag view's row shows of a card: as in the board's List view, so its circle is that of `rowLeading`. */
export function useTaggedCard(card: Card, columns: readonly ColumnView[], labels: readonly Label[]) {
  const done = !!card.done;
  const leading = rowLeading(columns, card.columnId, done, 'list');
  const overdue = useDue(card.due, done)?.overdue;
  const due = card.due ? formatDue(card.due) : undefined;
  const pills = cardLabels(card, labels);
  const spoken = [card.title, ...pills.map((l) => l.title), due && 'Due ' + due].filter(Boolean).join(', ');
  return { done, leading, overdue, due, pills, spoken };
}
