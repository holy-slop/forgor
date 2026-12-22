import { Button, HStack, Image, List, Menu, SwipeActions, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, Animation, animation, buttonStyle, foregroundStyle, frame, listStyle, padding,
  refreshable, tint,
} from '@expo/ui/swift-ui/modifiers';
import { memo, useMemo, type ReactNode } from 'react';

import type { DeckBoardController, DeckCard, DeckLabel, DeckStack } from '../../data/deck';
import { TagPill } from '../../ui/components/TagPill';
import { rowChrome, rowHitShape, SECONDARY, secondaryText } from '../../ui/theme';
import { CompletionCircle } from '../tasks/TaskRowControls';
import { formatDue } from '../tasks/TaskRowDetails';
import { dropIndex } from './board';
import { CardEntry } from './CardEntry';
import { CardLines } from './CardLines';
import { shortPreview } from './preview';
import type { Removal } from './useCardRemoval';

export interface Actions {
  controller: DeckBoardController;
  /** Opens the card details sheet (the row's (i)). */
  open: (id: number) => void;
  move: (id: number) => void;
  /** A tap on the card's title: edit it in place, like a task row's title. */
  edit: (card: DeckCard) => void;
  /** Archive or Delete (swipe, or the Columns ••• menu), after an alert. */
  remove: (id: number, action: Removal) => void;
  /** An open card entry's draft rows changed by `delta`; the List animates with its row count. */
  entryRows?: (delta: number) => void;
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
  /** Inside an open card entry: hand the keyboard to this card (instead of `actions.edit`). */
  onEdit?: () => void;
}

/**
 * A card as a task row (`TaskRow`): completion circle, then the title with the secondary lines
 * (`CardLines`). Tapping the title edits it in place (`CardEntry`); the (i) of the row being
 * edited opens the card sheet.
 * - List view: swipe left for Delete and Archive, right for Mark Done and Move to;
 * - Columns view: the same commands in the row's ••• menu (a horizontal swipe pages columns).
 */
const CardRow = memo(function CardRow({ card, actions, columns, onEdit }: RowProps) {
  const { controller, accent, doneColumn } = actions;
  const { id, title, labels, commentsCount } = card;
  const done = !!card.done;
  const description = useMemo(() => shortPreview(card.description), [card.description]);
  const dueText = card.duedate ? formatDue(card.duedate) : undefined;
  const toggle = () => controller.setDone(id, !done);
  const mark = done ? 'Mark Not Done' : 'Mark Done';
  const move = <Button label="Move to…" testID={`move-${id}`} systemImage="arrow.right.square"
    modifiers={[accessibilityLabel(`Move ${title}`), tint(accent)]} onPress={() => actions.move(id)} />;
  const complete = doneColumn ? null : <Button label={mark} testID={`done-${id}`} systemImage={done ? 'circle' : 'checkmark.circle'}
    modifiers={[accessibilityLabel(`${mark}, ${title}`), tint('#34C759')]} onPress={toggle} />;
  const archive = <Button label="Archive" testID={`archive-${id}`} systemImage="archivebox"
    modifiers={[accessibilityLabel(`Archive ${title}`), tint('#FF9500')]} onPress={() => actions.remove(id, 'Archive')} />;
  // In a swipe, the destructive role makes SwiftUI slide the row away at once, even when the alert
  // is then cancelled; a red tint looks the same. The menu item keeps the role (red text).
  const remove = <Button label="Delete" testID={`delete-${id}`} role={columns ? 'destructive' : undefined} systemImage="trash"
    modifiers={[accessibilityLabel(`Delete ${title}`), ...(columns ? [] : [tint('#FF3B30')])]}
    onPress={() => actions.remove(id, 'Delete')} />;
  const spoken = [title, ...labels.map(l => l.title), dueText && 'Due ' + dueText,
    commentsCount > 0 && commentsCount + (commentsCount === 1 ? ' comment' : ' comments'), description].filter(Boolean).join(', ');
  const row = (
    <HStack alignment="firstTextBaseline" spacing={12} modifiers={[...(columns ? rowChrome(10) : []), padding({ vertical: 2 })]}>
      {doneColumn ? null : <CompletionCircle uid={`card-${id}`} title={title} completed={done} color={accent} onToggle={toggle} />}
      <Button testID={`card-title-${id}`} onPress={onEdit ?? (() => actions.edit(card))}
        modifiers={[buttonStyle('plain'), accessibilityLabel(spoken)]}>
        <VStack alignment="leading" spacing={2} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
          <Text modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), foregroundStyle(done ? SECONDARY : 'primary')]}>
            {title || ' '}
          </Text>
          <CardLines card={card} />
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

/** An open card entry: a new card at the end of `stack`, or the title of `card` edited in place. */
export interface Entry { stack: number; card?: number }

interface StackProps {
  stack: DeckStack;
  actions: Actions;
  entry?: Entry;
  close: () => void;
  /** Board search is narrowing the cards: no reordering (a drop would land among hidden cards). */
  filtering?: boolean;
}

export const Cards = memo(function Cards({ stack, actions, entry, close, filtering = false, columns = false }:
  StackProps & { columns?: boolean }) {
  if (entry !== undefined) return (
    // Keyed by the card a tap started on: a new start is a new entry (the old one saves on unmount).
    <CardEntry key={String(entry.card)} controller={actions.controller} stackId={entry.stack} card={entry.card} stack={stack}
      accent={actions.accent} close={close} onInfo={actions.open} onRows={actions.entryRows}
      renderCard={(card, edit) => <CardRow card={card} columns={columns} actions={actions} onEdit={edit} />} />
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

/**
 * One Columns-view page: the column's cards as a list, ending with room for the + bubble.
 * `rowOffset` counts an open entry's draft rows, so a removed draft leaves promptly (as on a list).
 */
export const Column = memo(function Column({ inset, rowOffset = 0, ...props }:
  StackProps & { inset: ReactNode; rowOffset?: number }) {
  return (
    <List modifiers={[
      listStyle('plain'), refreshable(props.actions.refresh),
      animation(Animation.easeOut({ duration: 0.2 }), props.stack.cards.length + rowOffset),
    ]}>
      <Cards {...props} columns />
      {inset}
    </List>
  );
});
