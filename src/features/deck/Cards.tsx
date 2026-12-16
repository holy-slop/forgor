import { Button, HStack, Image, List, Menu, SwipeActions, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, background, buttonStyle, clipShape, font, foregroundStyle, frame, lineLimit,
  listStyle, padding, refreshable, tint,
} from '@expo/ui/swift-ui/modifiers';
import { memo, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import type { DeckBoardController, DeckCard, DeckLabel, DeckStack } from '../../data/deck';
import { rowChrome, secondaryText } from '../../ui/theme';
import { CompletionCircle } from '../tasks/TaskRowControls';
import { badgeBackground, badgeInk, dropIndex, dueBoundary, dueChip } from './board';
import { CardEntry } from './CardEntry';
import { shortPreview } from './preview';

export interface Actions {
  controller: DeckBoardController;
  open: (id: number) => void;
  move: (id: number) => void;
  refresh: () => Promise<void>;
  accent: string;
}

export function Badge({ label }: { label: DeckLabel }) {
  return (
    <Text modifiers={[
      font({ textStyle: 'caption', weight: 'semibold' }), foregroundStyle(badgeInk(label.color)),
      padding({ horizontal: 8, vertical: 3 }), background(badgeBackground(label.color)), clipShape('capsule'),
    ]}>{label.title}</Text>
  );
}

interface RowProps {
  card: DeckCard;
  actions: Actions;
  columns: boolean;
}

// A recycled row may acquire a different due date. Schedule only its next transition.
function useDue(due: string | null, done: boolean) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!due || done) return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule(value: string) {
      const wait = dueBoundary(value) - Date.now();
      if (wait > 0) timer = setTimeout(update, Math.min(wait, 2_147_483_647));
    }
    function update() {
      clearTimeout(timer);
      tick(n => n + 1);
      if (due) schedule(due);
    }
    schedule(due);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') update();
    });
    return () => {
      subscription.remove();
      clearTimeout(timer);
    };
  }, [due, done]);
  return due && dueChip(due, done, new Date());
}

const CardRow = memo(function CardRow({ card, actions, columns }: RowProps) {
  const { controller, accent } = actions;
  const { id, title, labels, commentsCount } = card;
  const done = !!card.done;
  const description = shortPreview(card.description);
  const due = useDue(card.duedate, done);
  const toggle = () => controller.setDone(id, !done);
  const mark = done ? 'Mark Not Done' : 'Mark Done';
  const move = <Button label="Move to…" testID={`move-${id}`} systemImage="arrow.right.square"
    modifiers={[accessibilityLabel(`Move ${title}`), tint(accent)]} onPress={() => actions.move(id)} />;
  const complete = <Button label={mark} testID={`done-${id}`} systemImage={done ? 'circle' : 'checkmark.circle'}
    modifiers={[accessibilityLabel(`${mark}, ${title}`), tint('#34C759')]} onPress={toggle} />;
  const archive = <Button label="Archive" testID={`archive-${id}`} systemImage="archivebox"
    modifiers={[accessibilityLabel(`Archive ${title}`), tint('#FF9500')]} onPress={() => controller.archiveCard(id)} />;
  const remove = <Button label="Delete" testID={`delete-${id}`} role="destructive" systemImage="trash"
    modifiers={[accessibilityLabel(`Delete ${title}`)]} onPress={() => controller.deleteCard(id)} />;
  const spoken = [title, ...labels.map(l => l.title), due && 'Due ' + due.text,
    commentsCount > 0 && commentsCount + (commentsCount === 1 ? ' comment' : ' comments'), description].filter(Boolean).join(', ');
  const row = (
    <HStack alignment="top" spacing={10} modifiers={columns ? rowChrome(10) : []}>
      <CompletionCircle uid={`card-${id}`} title={title} completed={done} color={accent} onToggle={toggle} />
      <Button testID={`open-card-${id}`} onPress={() => actions.open(id)}
        modifiers={[buttonStyle('plain'), accessibilityLabel(spoken)]}>
        <VStack alignment="leading" spacing={4} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' })]}>
          <Text modifiers={done ? [secondaryText] : []}>{title}</Text>
          {labels.map(label => <Badge key={label.id} label={label} />)}
          {due || commentsCount > 0 ? (
            <HStack spacing={4} modifiers={[font({ textStyle: 'caption' })]}>
              {due ? <Text modifiers={[
                due.overdue ? foregroundStyle('red') : secondaryText, padding({ horizontal: 7, vertical: 3 }),
                background('#88888820'), clipShape('capsule'),
              ]}>{due.text}</Text> : null}
              {commentsCount > 0 ? <Image systemName="bubble.left" modifiers={[secondaryText]} /> : null}
              {commentsCount > 0 ? <Text modifiers={[secondaryText]}>{String(commentsCount)}</Text> : null}
            </HStack>
          ) : null}
          {description ? <Text modifiers={[font({ size: 15 }), secondaryText, lineLimit(2)]}>
            {description}
          </Text> : null}
        </VStack>
      </Button>
      {columns ? (
        <Menu label={<Image systemName="ellipsis.circle" size={21} color={accent} />} testID={`card-menu-${id}`}
          modifiers={[buttonStyle('borderless'), accessibilityLabel(`Actions for ${title}`)]}>
          {move}{complete}{archive}{remove}
        </Menu>
      ) : null}
    </HStack>
  );
  if (columns) return row;
  return (
    <SwipeActions modifiers={rowChrome(10)}>
      {row}
      <SwipeActions.Actions edge="trailing" allowsFullSwipe>{remove}{archive}</SwipeActions.Actions>
      <SwipeActions.Actions edge="leading" allowsFullSwipe={false}>{complete}{move}</SwipeActions.Actions>
    </SwipeActions>
  );
});

interface StackProps { stack: DeckStack; actions: Actions; entry?: number; close: () => void }

export const Cards = memo(function Cards({ stack, actions, entry, close, columns = false }: StackProps & { columns?: boolean }) {
  if (entry !== undefined) return (
    <CardEntry controller={actions.controller} stackId={entry} stack={stack} accent={actions.accent} close={close}
      renderCard={card => <CardRow card={card} columns={columns} actions={actions} />} />
  );
  if (!stack.cards.length) return <Text modifiers={[...rowChrome(10), secondaryText]}>No cards</Text>;
  return (
    <List.ForEach data={stack.cards} keyExtractor={card => String(card.id)} estimatedItemSize={90}
      onMove={([from], gap) => {
        const to = dropIndex(from, gap);
        if (to !== undefined) actions.controller.moveCard(stack.cards[from].id, stack.id, to);
      }}>
      {({ item }) => <CardRow card={item} columns={columns} actions={actions} />}
    </List.ForEach>
  );
});

export const Column = memo(function Column(props: StackProps) {
  return (
    <List modifiers={[listStyle('plain'), refreshable(props.actions.refresh)]}>
      <Cards {...props} columns />
      <Text modifiers={[...rowChrome(10), frame({ height: 64 })]}>{' '}</Text>
    </List>
  );
});
