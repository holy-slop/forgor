import { BottomSheet, Button, Group, HStack, Image, List, Menu, Spacer, SwipeActions, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  background,
  buttonBorderShape,
  buttonStyle,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  listRowInsets,
  listRowSeparator,
  listRowSeparatorTint,
  listStyle,
  padding,
  refreshable,
  shapes,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { memo, useMemo, useReducer, useState } from 'react';

import { boardReducer, makeBoard, type FakeCard, type FakeStack } from './fake';

const secondary = foregroundStyle({ type: 'hierarchical', style: 'secondary' });
export const ACCENT = '#5856D6';

/** Same row chrome as the real task list (handoff section 4/5). */
const rowChrome = [
  listRowSeparator('hidden'),
  listRowSeparatorTint('clear'),
  listRowInsets({ top: 10, bottom: 10, leading: 16, trailing: 16 }),
];

/** Render counters, to show that memoised rows are not re-rendered when the page changes. */
export const renderStats = { cards: 0, pages: 0 };
function bump(k: "cards" | "pages") {
  renderStats[k]++;
}

export interface BoardActions {
  add: (stackId: string) => void;
  remove: (cardId: string) => void;
  /** Opens the "Move to..." sheet for a card. */
  askMove: (cardId: string) => void;
  moveTo: (cardId: string, stackId: string) => void;
  reorder: (stackId: string, from: number, to: number) => void;
  refresh: () => Promise<void>;
}
type StackRef = { id: string; title: string };

function formatDue(iso: string) {
  return new Date(iso + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const CardRow = memo(function CardRow({
  card,
  stacks,
  actions,
}: {
  card: FakeCard;
  stacks: StackRef[];
  actions: BoardActions;
}) {
  bump("cards");
  return (
    <SwipeActions modifiers={rowChrome}>
      <VStack alignment="leading" spacing={4} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' })]}>
        <Text testID={`card-${card.id}`}>{card.title}</Text>
        {card.description ? <Text modifiers={[font({ size: 15 }), secondary, lineLimit(2)]}>{card.description}</Text> : null}
        {card.labels.length > 0 || card.due ? (
          <HStack spacing={6}>
            {card.labels.map((l) => (
              <Text
                key={l.title}
                modifiers={[
                  font({ size: 12, weight: 'semibold' }),
                  foregroundStyle('white'),
                  padding({ horizontal: 8, vertical: 2 }),
                  background(l.color, shapes.capsule()),
                ]}>
                {l.title}
              </Text>
            ))}
            {card.due ? (
              <HStack spacing={3}>
                <Image systemName="calendar" size={12} color="#8E8E93" />
                <Text modifiers={[font({ size: 13 }), secondary]}>{formatDue(card.due)}</Text>
              </HStack>
            ) : null}
          </HStack>
        ) : null}
      </VStack>
      {/* Leading: a Menu of target stacks (is a Menu usable inside swipe actions? tested). */}
      <SwipeActions.Actions edge="leading" allowsFullSwipe={false}>
        <Menu label="Move to…" systemImage="arrow.right.square" modifiers={[tint(ACCENT)]}>
          {stacks.map((s) => (
            <Button key={s.id} label={s.title} onPress={() => actions.moveTo(card.id, s.id)} />
          ))}
        </Menu>
      </SwipeActions.Actions>
      <SwipeActions.Actions edge="trailing" allowsFullSwipe>
        <Button label="Delete" systemImage="trash" role="destructive" onPress={() => actions.remove(card.id)} />
        <Button label="Move" systemImage="arrow.right.square" onPress={() => actions.askMove(card.id)} modifiers={[tint(ACCENT)]} />
      </SwipeActions.Actions>
    </SwipeActions>
  );
});

/** One column: a plain List of cards with drag-to-reorder and pull to refresh. */
export const StackList = memo(function StackList({
  stack,
  stacks,
  actions,
}: {
  stack: FakeStack;
  stacks: StackRef[];
  actions: BoardActions;
}) {
  bump("pages");
  return (
    <List testID={`list-${stack.id}`} modifiers={[listStyle('plain'), refreshable(actions.refresh)]}>
      <List.ForEach
        data={stack.cards}
        keyExtractor={(c: FakeCard) => c.id}
        estimatedItemSize={70}
        onMove={(src: number[], dest: number) => actions.reorder(stack.id, src[0], dest)}
        onDelete={(idx: number[]) => idx.forEach((i) => actions.remove(stack.cards[i].id))}>
        {({ item }: { item: FakeCard }) => <CardRow card={item} stacks={stacks} actions={actions} />}
      </List.ForEach>
    </List>
  );
});

/** Header that follows the current page: title, count, dots, jump menu. */
export function PageHeader({
  stacks,
  page,
  onPage,
  refreshes = 0,
}: {
  stacks: FakeStack[];
  page: number;
  onPage: (i: number) => void;
  refreshes?: number;
}) {
  const stack = stacks[page];
  return (
    <VStack alignment="leading" spacing={6} modifiers={[padding({ horizontal: 16, top: 4, bottom: 4 })]}>
      <HStack>
        <Text testID="header-title" modifiers={[font({ textStyle: 'title2', weight: 'bold' }), foregroundStyle(ACCENT)]}>
          {stack.title}
        </Text>
        <Text testID="header-count" modifiers={[font({ size: 17 }), secondary]}>
          {` · ${stack.cards.length} cards`}
        </Text>
        <Spacer />
        <Menu label="Jump" systemImage="rectangle.stack" testID="jump-menu">
          {stacks.map((s, i) => (
            <Button key={s.id} label={`${s.title} (${s.cards.length})`} onPress={() => onPage(i)} />
          ))}
        </Menu>
      </HStack>
      <HStack spacing={2}>
        {stacks.map((s, i) => (
          <Button
            key={s.id}
            testID={`dot-${i}`}
            onPress={() => onPage(i)}
            modifiers={[buttonStyle('borderless'), accessibilityLabel(`Go to ${s.title}`)]}>
            <Image
              systemName="circle.fill"
              size={i === page ? 10 : 7}
              color={i === page ? ACCENT : '#C7C7CC'}
              modifiers={[frame({ width: 22, height: 22 })]}
            />
          </Button>
        ))}
        <Spacer />
        <Text testID="render-stats" modifiers={[font({ size: 11 }), secondary]}>
          {`renders c${renderStats.cards} p${renderStats.pages} r${refreshes}`}
        </Text>
      </HStack>
    </VStack>
  );
}

export function AddBubble({ onPress }: { onPress: () => void }) {
  return (
    <Button
      testID="add-card"
      onPress={onPress}
      modifiers={[
        buttonStyle('glassProminent'),
        buttonBorderShape('circle'),
        tint(ACCENT),
        accessibilityLabel('New Card'),
        padding({ trailing: 20, bottom: 12 }),
      ]}>
      <Image systemName="plus" size={24} color="white" modifiers={[frame({ width: 40, height: 40 })]} />
    </Button>
  );
}

/** Move-to sheet for the trailing "Move" swipe action. */
export function MoveSheet({
  cardId,
  stacks,
  onPick,
  onClose,
}: {
  cardId: string | null;
  stacks: FakeStack[];
  onPick: (cardId: string, stackId: string) => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet
      isPresented={cardId !== null}
      onIsPresentedChange={(p) => {
        if (!p) onClose();
      }}
      fitToContents>
      <Group>
        <VStack spacing={8} modifiers={[padding({ all: 20 })]}>
          <Text modifiers={[font({ textStyle: 'headline' })]}>Move to…</Text>
          {stacks.map((s) => (
            <Button key={s.id} testID={`move-${s.id}`} label={s.title} onPress={() => cardId && onPick(cardId, s.id)} />
          ))}
        </VStack>
      </Group>
    </BottomSheet>
  );
}

/** Board state and actions, shared by both prototypes. `onPage` jumps (also after "Move to..."). */
export function useBoard(onPage: (index: number) => void) {
  const [stacks, dispatch] = useReducer(boardReducer, undefined, () => makeBoard());
  const [moveId, setMoveId] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const [refreshes, setRefreshes] = useState(0);
  // Stack ids/titles never change here, so the list is created once (stable identity keeps memoised pages quiet).
  const [stackRefs] = useState(() => stacks.map((s) => ({ id: s.id, title: s.title })));
  const actions = useMemo<BoardActions>(
    () => ({
      add: (stackId) => dispatch({ type: 'add', stackId, title: `New card ${Math.floor(Math.random() * 1000)}` }),
      remove: (cardId) => dispatch({ type: 'delete', cardId }),
      askMove: setMoveId,
      moveTo(cardId, stackId) {
        dispatch({ type: 'move', cardId, toStackId: stackId });
        setMoveId(null);
        if (follow) onPage(Number(stackId.slice(1))); // ids are "s<index>" in the fake board
      },
      reorder: (stackId, from, to) => dispatch({ type: 'reorder', stackId, from, to }),
      refresh: () =>
        new Promise<void>((r) =>
          setTimeout(() => {
            setRefreshes((n) => n + 1);
            r();
          }, 2500)
        ),
    }),
    [follow, onPage]
  );
  return { stacks, stackRefs, moveId, setMoveId, follow, setFollow, actions, refreshes };
}
