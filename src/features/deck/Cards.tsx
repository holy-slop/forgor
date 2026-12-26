import { Button, HStack, List, SwipeActions, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, Animation, animation, buttonStyle, foregroundStyle, frame, listStyle, padding, scrollDismissesKeyboard,
  refreshable, tint,
} from '@expo/ui/swift-ui/modifiers';
import { memo, useMemo, type ReactNode } from 'react';

import type { BoardSession, ColumnView } from '../../data/store/boardSession';
import type { Card, Label } from '../../model';
import { HeldMark } from '../../ui/components/HeldMark';
import { TagPill } from '../../ui/components/TagPill';
import { formatDue } from '../../ui/dateFormat';
import { rowChrome, rowHitShape, SECONDARY, secondaryText } from '../../ui/theme';
import { useHeld } from '../conflicts/useHeldItems';
import { cardLabels, dropIndex, rowLeading, type LeadingAction } from './board';
import { rowKey, sameEntryFor, type CardEntry } from './CardEntry';
import { CardLines, useCommentCount } from './CardLines';
import { LeadingControl, type BoardColumn } from './RowLeading';
import { shortPreview } from './preview';
import type { Removal } from './useCardRemoval';

export interface Actions {
  session: BoardSession;
  /** The board's labels (a card names its own by id). */
  labels: readonly Label[];
  /** Opens the card details sheet (the row's (i)). */
  open: (id: string) => void;
  move: (id: string) => void;
  /** A tap on the card's title: edit it in place, like a task row's title. */
  edit: (card: Card) => void;
  /** Archive or Delete (a List-view swipe), after an alert. */
  remove: (id: string, action: Removal) => void;
  /** The board's cards may be archived (`BoardSnapshot.archivable`): else no Archive swipe. */
  archivable: boolean;
  refresh: () => Promise<void>;
  accent: string;
  /**
   * The board has a done column (`hasDoneColumn`): moving a card there completes it, so rows offer
   * no Mark Done; their circle moves the card instead (`rowLeading`).
   */
  doneColumn?: boolean;
  /** The board's columns in order, without their cards (unchanged while only cards change). */
  layout: readonly BoardColumn[];
  /** The row's leading control was tapped (`rowLeading`). */
  lead: (id: string, action: LeadingAction) => void;
}

/** A label as a pill in its own colour (the same pill as a task's tag). */
export function Badge({ label }: { label: Label }) {
  return <TagPill tag={label.title} color={label.color} />;
}

interface RowProps {
  card: Card;
  actions: Actions;
  columns: boolean;
  /** The card waits on a conflict (`useHeldItems`): the warning mark at the row's end. */
  held: boolean;
}

/**
 * A card as a task row (`TaskRow`): the leading control (`rowLeading`: the completion circle, or in
 * Columns view the (->) to the next column), then the title with the secondary lines
 * (`CardLines`). Tapping the title edits it in place (`CardEntry`); the (i) of the row being
 * edited opens the card sheet.
 * - List view: swipe left for Delete and Archive (if `archivable`), right for Mark Done and Move to;
 * - Columns view: no row commands, like a reminder (a horizontal swipe pages columns). The card
 *   sheet holds them: its Column row, completion circle, Archive and Delete.
 */
const CardRow = memo(function CardRow({ card, actions, columns, held }: RowProps) {
  const { session, accent, doneColumn, layout } = actions;
  const { id, title } = card;
  const done = !!card.done;
  const commentsCount = useCommentCount(session, id);
  const labels = useMemo(() => cardLabels(card, actions.labels), [card, actions.labels]);
  const description = useMemo(() => shortPreview(card.description), [card.description]);
  const dueText = card.due ? formatDue(card.due) : undefined;
  const leading = rowLeading(layout, card.columnId, done, columns ? 'columns' : 'list');
  const spoken = [title, ...labels.map(l => l.title), dueText && 'Due ' + dueText,
    commentsCount > 0 && commentsCount + (commentsCount === 1 ? ' comment' : ' comments'), description].filter(Boolean).join(', ');
  const row = (
    <HStack alignment="firstTextBaseline" spacing={12} modifiers={[...(columns ? rowChrome(10) : []), padding({ vertical: 2 })]}>
      <LeadingControl id={id} title={title} leading={leading} columns={layout} accent={accent}
        onPress={() => actions.lead(id, leading.action)} />
      <Button testID={`card-title-${id}`} onPress={() => actions.edit(card)}
        modifiers={[buttonStyle('plain'), accessibilityLabel(spoken)]}>
        <VStack alignment="leading" spacing={2} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), rowHitShape()]}>
          <Text modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' }), foregroundStyle(done ? SECONDARY : 'primary')]}>
            {title || ' '}
          </Text>
          <CardLines card={card} labels={actions.labels} session={session} />
        </VStack>
      </Button>
      {held ? <HeldMark kind="card" id={id} /> : null}
    </HStack>
  );
  if (columns) return row;
  // List view's swipe actions.
  const toggle = () => session.setDone(id, !done);
  const mark = done ? 'Mark Not Done' : 'Mark Done';
  const move = <Button label="Move to…" testID={`move-${id}`} systemImage="arrow.right.square"
    modifiers={[accessibilityLabel(`Move ${title}`), tint(accent)]} onPress={() => actions.move(id)} />;
  const complete = doneColumn ? null : <Button label={mark} testID={`done-${id}`} systemImage={done ? 'circle' : 'checkmark.circle'}
    modifiers={[accessibilityLabel(`${mark}, ${title}`), tint('#34C759')]} onPress={toggle} />;
  const archive = !actions.archivable ? null : <Button label="Archive" testID={`archive-${id}`} systemImage="archivebox"
    modifiers={[accessibilityLabel(`Archive ${title}`), tint('#FF9500')]} onPress={() => actions.remove(id, 'Archive')} />;
  // In a swipe, the destructive role makes SwiftUI slide the row away at once, even when the alert
  // is then cancelled; a red tint looks the same.
  const remove = <Button label="Delete" testID={`delete-${id}`} systemImage="trash"
    modifiers={[accessibilityLabel(`Delete ${title}`), tint('#FF3B30')]}
    onPress={() => actions.remove(id, 'Delete')} />;
  return (
    <SwipeActions modifiers={rowChrome(10)}>
      {row}
      <SwipeActions.Actions edge="trailing" allowsFullSwipe>{remove}{archive}</SwipeActions.Actions>
      <SwipeActions.Actions edge="leading" allowsFullSwipe={false}>{complete}{move}</SwipeActions.Actions>
    </SwipeActions>
  );
});

interface ColumnProps {
  column: ColumnView;
  actions: Actions;
  /** The board's card entry: its editors are rows of this column's list. */
  entry: CardEntry;
  /** Board search is narrowing the cards: no reordering (a drop would land among hidden cards). */
  filtering?: boolean;
}

/**
 * The column, its cards and the entry's editors in it are unchanged: a board's render (a Return, a
 * focus report, a stored write in another column) skips this column. Without it every column
 * rendered every card on each of them, a large board's worth of work per typed card.
 */
function sameColumn(a: ColumnProps, b: ColumnProps): boolean {
  return a.column === b.column && a.actions === b.actions && a.filtering === b.filtering
    && sameEntryFor(a.entry, b.entry, b.column.id);
}

/**
 * A column's rows. Always this one `List.ForEach`, whether or not a title is being edited: an
 * editor replaces its card's row under the same key, or sits between rows for a new card, so
 * starting or ending an edit never remounts the column's rows.
 *
 * `recycling={false}`, always: a recycling ForEach renders rows by slot (`index % capacity`), not
 * by key, so a focused title field whose row moved (a draft above it left, a search closed, a
 * refresh inserted cards) would remount and the keyboard would dip. Columns are short (as Home's
 * lists, which do the same).
 */
export const Cards = memo(function Cards({ column, actions, entry, filtering = false, columns = false }:
  ColumnProps & { columns?: boolean }) {
  const rows = entry.rows(column);
  // No reordering while editing: the indices would count editor rows.
  const reorder = !filtering && !entry.active && rows === column.cards;
  const held = useHeld();
  return (
    <>
      {rows.length ? null : (
        <Text modifiers={[...rowChrome(10), secondaryText]}>{filtering ? 'No matching cards' : 'No cards'}</Text>
      )}
      <List.ForEach data={rows} keyExtractor={rowKey} recycling={false}
        onMove={reorder ? ([from], gap) => {
          const to = dropIndex(from, gap);
          if (to !== undefined) actions.session.moveCard(column.cards[from].id, column.id, to);
        } : undefined}>
        {({ item }) => 'id' in item ? <CardRow card={item} columns={columns} actions={actions}
          held={held.card(actions.session.boardId, item.id)} />
          : entry.editor(item, column, columns ? 'columns' : 'list')}
      </List.ForEach>
    </>
  );
}, (a, b) => a.columns === b.columns && sameColumn(a, b));

/**
 * One Columns-view page: the column's cards as a list, ending with room for the + bubble (`inset`:
 * keep it the same element while it doesn't change, or every page renders). The animated row count
 * includes new-card rows, so a removed one leaves promptly (as on a task list).
 */
export const Column = memo(function Column({ inset, ...props }: ColumnProps & { inset: ReactNode }) {
  return (
    <List modifiers={[
      listStyle('plain'), scrollDismissesKeyboard('interactively'), refreshable(props.actions.refresh),
      animation(Animation.easeOut({ duration: 0.2 }), props.column.cards.length + props.entry.draftRows(props.column.id)),
    ]}>
      <Cards {...props} columns />
      {inset}
    </List>
  );
}, (a, b) => a.inset === b.inset && sameColumn(a, b));
