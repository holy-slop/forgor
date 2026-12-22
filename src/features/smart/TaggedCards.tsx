import { Button, HStack, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, font, foregroundStyle, frame, padding } from '@expo/ui/swift-ui/modifiers';
import { Fragment, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import type { DeckBoard, DeckBoardController, DeckBoardSnapshot, DeckCard } from '../../data/deck';
import { TagPill } from '../../ui/components/TagPill';
import { rowChrome, rowHitShape, SECONDARY, secondaryText } from '../../ui/theme';
import { displayColor, hasDoneColumn } from '../deck/board';
import { useDue } from '../deck/useDue';
import { CompletionCircle } from '../tasks/TaskRowControls';
import { formatDue } from '../tasks/TaskRowDetails';
import { cardsWithLabel } from './logic';

/** What a tag view needs from Root to show Deck cards: the boards, their shared controllers, the card sheet. */
export interface TagDeck {
  boards: DeckBoard[];
  controllerFor: (board: DeckBoard) => DeckBoardController;
  /** Opens the card details sheet. */
  open: (boardId: number, cardId: number) => void;
}

const small = font({ textStyle: 'footnote' });
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** One combined external store over several board controllers; the snapshot array changes only with them. */
function boardsStore(controllers: DeckBoardController[]) {
  let last: DeckBoardSnapshot[] = [];
  return {
    subscribe(listener: () => void) {
      const stops = controllers.map((c) => c.subscribe(listener));
      return () => stops.forEach((stop) => stop());
    },
    getSnapshot() {
      const next = controllers.map((c) => c.getSnapshot());
      if (next.length !== last.length || next.some((s, i) => s !== last[i])) last = next;
      return last;
    },
  };
}

/** Refreshes each controller once per screen: entering a tag view reads its boards from the server. */
function refreshOnce() {
  const done = new WeakSet<DeckBoardController>();
  return (controllers: DeckBoardController[]) => {
    for (const controller of controllers) {
      if (done.has(controller)) continue;
      done.add(controller);
      // Load failures show on the board itself; the tag view lists what it has.
      void controller.refresh().catch(() => {});
    }
  };
}

export type TaggedCard = DeckCard & { boardId: number };

/**
 * The cards of a tag view: the boards with a label named like the first tag are loaded through
 * Root's board controllers, and each card must carry every tag of the view (like its reminders).
 */
export function useTaggedCards(deck: TagDeck | undefined, tags: readonly string[]) {
  const boards = deck?.boards;
  const controllerFor = deck?.controllerFor;
  const [first, ...more] = tags;
  const controllers = useMemo(
    () => (boards && controllerFor && first
      ? boards.filter((b) => b.labels.some((l) => sameName(l.title, first))).map(controllerFor)
      : []),
    [boards, controllerFor, first],
  );
  const store = useMemo(() => boardsStore(controllers), [controllers]);
  const snapshots = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [refresh] = useState(refreshOnce);
  // Mounting the view (and a board joining it) loads; pull to refresh reloads every board.
  useEffect(() => refresh(controllers), [refresh, controllers]);
  const loaded = snapshots.filter((s) => s.loadedOnce && !s.removed);
  const cards = cardsWithLabel(loaded, first ?? '').filter((card) =>
    more.every((tag) => card.labels.some((l) => sameName(l.title, tag))));
  return {
    cards,
    boards: loaded,
    controllers,
    // A board that fails to load keeps its last cards; its own screen shows the error.
    reload: () => Promise.all(controllers.map((c) => c.flush().then(() => c.refresh()).catch(() => {}))).then(() => undefined),
  };
}

function TaggedCardRow({ card, accent, doneColumn, onToggle, onOpen }: {
  card: TaggedCard;
  accent: string;
  doneColumn: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const done = !!card.done;
  const overdue = useDue(card.duedate, done)?.overdue;
  const due = card.duedate ? formatDue(card.duedate) : undefined;
  const spoken = [card.title, ...card.labels.map((l) => l.title), due && 'Due ' + due].filter(Boolean).join(', ');
  // The same lines as a task row in this view: title, due date, then the tag pills.
  return (
    <HStack alignment="firstTextBaseline" spacing={12} modifiers={[...rowChrome(10), padding({ vertical: 2 })]}>
      {doneColumn ? null : (
        <CompletionCircle uid={'card-' + card.id} title={card.title} completed={done} color={accent} onToggle={onToggle} />
      )}
      <Button testID={'tag-card-' + card.id} modifiers={[buttonStyle('plain'), accessibilityLabel(spoken)]} onPress={onOpen}>
        <VStack alignment="leading" spacing={2} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
          <Text modifiers={[foregroundStyle(done ? SECONDARY : 'primary')]}>{card.title}</Text>
          {due ? <Text modifiers={[small, overdue ? foregroundStyle('red') : secondaryText]}>{due}</Text> : null}
          {card.labels.length ? (
            <HStack spacing={4}>
              {card.labels.map((label) => <TagPill key={label.id} tag={label.title} color={label.color} />)}
            </HStack>
          ) : null}
        </VStack>
      </Button>
    </HStack>
  );
}

/** The tag view's cards after its reminders: one section per board, in the board's colour. */
export function TaggedCards({ cards, boards, controllers, open, onToggle }: {
  cards: TaggedCard[];
  boards: DeckBoardSnapshot[];
  controllers: DeckBoardController[];
  open: (boardId: number, cardId: number) => void;
  onToggle: (controller: DeckBoardController, card: TaggedCard) => void;
}) {
  return (
    <>
      {boards.map(({ board, stacks }) => {
        const shown = cards.filter((c) => c.boardId === board.id);
        const controller = controllers.find((c) => c.boardId === board.id);
        if (!shown.length || !controller) return null;
        const accent = displayColor(board.color);
        const doneColumn = hasDoneColumn(stacks);
        return (
          <Fragment key={board.id}>
            <HStack modifiers={rowChrome(10)}>
              <Text modifiers={[font({ textStyle: 'title3', weight: 'bold' }), foregroundStyle(accent)]}>{board.title}</Text>
            </HStack>
            {shown.map((card) => (
              <TaggedCardRow key={card.id} card={card} accent={accent} doneColumn={doneColumn}
                onToggle={() => onToggle(controller, card)} onOpen={() => open(board.id, card.id)} />
            ))}
          </Fragment>
        );
      })}
    </>
  );
}
