import { Button, HStack, Image, List, Menu, SwipeActions, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, Animation, animation, buttonStyle, font, foregroundStyle, frame, lineLimit, listStyle, padding,
  refreshable, tint,
} from '@expo/ui/swift-ui/modifiers';
import { memo, useMemo, type ReactNode } from 'react';
import { useDue } from './useDue';

import type { DeckBoardController, DeckCard, DeckLabel, DeckStack } from '../../data/deck';
import { TagPill } from '../../ui/components/TagPill';
import { rowChrome, rowHitShape, SECONDARY, secondaryText } from '../../ui/theme';
import { CompletionCircle } from '../tasks/TaskRowControls';
import { formatDue } from '../tasks/TaskRowDetails';
import { dropIndex } from './board';
import { CardEntry } from './CardEntry';
import { shortPreview } from './preview';

export interface Actions {
  controller: DeckBoardController;
  open: (id: number) => void;
  move: (id: number) => void;
  refresh: () => Promise<void>;
  accent: string;
  /**
   * The board has a done column (`hasDoneColumn`): moving a card there completes it, so rows offer
   * no completion circle and no Mark Done (spec 21).
   */
  doneColumn?: boolean;
}

/** A label as a pill in its server colour (the same pill as a task's tag). */
export function Badge({ label }: { label: DeckLabel }) {
  return <TagPill tag={label.title} color={label.color} />;
}

interface RowProps {
  card: DeckCard;
  actions: Actions;
  columns: boolean;
}

const small = font({ textStyle: 'footnote' });

/**
 * A card as a task row (`TaskRow`): completion circle, title, then the secondary lines in the same
 * order and size (description where a task's notes go, the due line, then the label pills). The
 * comment count sits on the due line, as a task's repeat icon does.
 */
const CardRow = memo(function CardRow({ card, actions, columns }: RowProps) {
  const { controller, accent, doneColumn } = actions;
  const { id, title, labels, commentsCount } = card;
  const done = !!card.done;
  const description = useMemo(() => shortPreview(card.description), [card.description]);
  const due = useDue(card.duedate, done);
  const dueText = card.duedate ? formatDue(card.duedate) : undefined;
  const toggle = () => controller.setDone(id, !done);
  const mark = done ? 'Mark Not Done' : 'Mark Done';
  const move = <Button label="Move to…" testID={`move-${id}`} systemImage="arrow.right.square"
    modifiers={[accessibilityLabel(`Move ${title}`), tint(accent)]} onPress={() => actions.move(id)} />;
  const complete = doneColumn ? null : <Button label={mark} testID={`done-${id}`} systemImage={done ? 'circle' : 'checkmark.circle'}
    modifiers={[accessibilityLabel(`${mark}, ${title}`), tint('#34C759')]} onPress={toggle} />;
  const archive = <Button label="Archive" testID={`archive-${id}`} systemImage="archivebox"
    modifiers={[accessibilityLabel(`Archive ${title}`), tint('#FF9500')]} onPress={() => controller.archiveCard(id)} />;
  const remove = <Button label="Delete" testID={`delete-${id}`} role="destructive" systemImage="trash"
    modifiers={[accessibilityLabel(`Delete ${title}`)]} onPress={() => controller.deleteCard(id)} />;
  const spoken = [title, ...labels.map(l => l.title), dueText && 'Due ' + dueText,
    commentsCount > 0 && commentsCount + (commentsCount === 1 ? ' comment' : ' comments'), description].filter(Boolean).join(', ');
  const row = (
    <HStack alignment="firstTextBaseline" spacing={12} modifiers={[...(columns ? rowChrome(10) : []), padding({ vertical: 2 })]}>
      {doneColumn ? null : <CompletionCircle uid={`card-${id}`} title={title} completed={done} color={accent} onToggle={toggle} />}
      <Button testID={`open-card-${id}`} onPress={() => actions.open(id)}
        modifiers={[buttonStyle('plain'), accessibilityLabel(spoken)]}>
        <VStack alignment="leading" spacing={2} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
          <Text modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), foregroundStyle(done ? SECONDARY : 'primary')]}>
            {title || ' '}
          </Text>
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
            <HStack spacing={4}>{labels.map(label => <Badge key={label.id} label={label} />)}</HStack>
          ) : null}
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

interface StackProps {
  stack: DeckStack;
  actions: Actions;
  entry?: number;
  close: () => void;
  /** Board search is narrowing the cards: no reordering (a drop would land among hidden cards). */
  filtering?: boolean;
}

export const Cards = memo(function Cards({ stack, actions, entry, close, filtering = false, columns = false }:
  StackProps & { columns?: boolean }) {
  if (entry !== undefined) return (
    <CardEntry controller={actions.controller} stackId={entry} stack={stack} accent={actions.accent} close={close}
      renderCard={card => <CardRow card={card} columns={columns} actions={actions} />} />
  );
  if (!stack.cards.length) {
    return <Text modifiers={[...rowChrome(10), secondaryText]}>{filtering ? 'No matching cards' : 'No cards'}</Text>;
  }
  return (
    <List.ForEach data={stack.cards} keyExtractor={card => String(card.id)} estimatedItemSize={70}
      onMove={filtering ? undefined : ([from], gap) => {
        const to = dropIndex(from, gap);
        if (to !== undefined) actions.controller.moveCard(stack.cards[from].id, stack.id, to);
      }}>
      {({ item }) => <CardRow card={item} columns={columns} actions={actions} />}
    </List.ForEach>
  );
});

/** One Columns-view page: the column's cards as a list, ending with room for the + bubble. */
export const Column = memo(function Column({ inset, ...props }: StackProps & { inset: ReactNode }) {
  return (
    <List modifiers={[
      listStyle('plain'), refreshable(props.actions.refresh), animation(Animation.easeOut({ duration: 0.2 }), props.stack.cards.length),
    ]}>
      <Cards {...props} columns />
      {inset}
    </List>
  );
});
