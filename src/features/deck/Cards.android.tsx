import { Column as Stack, Row, Text } from '@expo/ui/jetpack-compose';
import { clickable, fillMaxSize, fillMaxWidth, padding, semantics, testID, weight } from '@expo/ui/jetpack-compose/modifiers';
import { memo, useMemo, type ReactElement } from 'react';

import { ReorderableList, spoken, SwipeRow, type SwipeAction } from '../../../modules/forgor-compose';
import type { ColumnView } from '../../data/store/boardSession';
import type { Card, Label } from '../../model';
import { HeldMark } from '../../ui/components/HeldMark';
import { TagPill } from '../../ui/components/TagPill';
import { formatDue } from '../../ui/dateFormat';
import { useDueClock } from '../../ui/dueClock';
import { symbol } from '../../ui/symbols';
import { DELETE_COLOR, ROW_SIDE_INSET, rowChrome, useColors } from '../../ui/theme';
import { useHeld } from '../conflicts/useHeldItems';
import { InfoButton, ROW_END, ROW_GAP } from '../tasks/TaskRowControls';
import { useRevealed } from '../tasks/list/useRevealed';
import { cardLabels, dropIndex, rowLeading } from './board';
import type { Actions } from './boardProps';
import { CardTitle, type CardEntry, type Editing, type EntryRow } from './CardEntry';
import { CardLines, useCommentCount } from './CardLines';
import { shortPreview } from './preview';
import { LeadingControl, LeadingMark } from './RowLeading';

export type { Actions } from './boardProps';

/** A label as a pill in its own colour (the same pill as a task's tag). */
export function Badge({ label }: { label: Label }) {
  return <TagPill tag={label.title} color={label.color} />;
}

/** Between the title and what is beside it, as in a reminder's row. */
const TITLE_GAP = 6;
const SHOWN_TITLE = { typography: 'bodyLarge' } as const;

interface RowProps {
  row: EntryRow;
  columnTitle: string;
  actions: Actions;
  view: 'list' | 'columns';
  /** The card waits on a conflict (`useHeldItems`): the warning mark at the row's end. */
  held: boolean;
  /** The board can't be changed: the row only shows the card, and its (i) opens it. */
  readOnly: boolean;
  /** Its title is being edited. */
  editing?: Editing;
}

/** What TalkBack says for a card. */
function useSpoken(card: Card, { session, labels }: Actions) {
  const comments = useCommentCount(session, card.id);
  const description = useMemo(() => shortPreview(card.description), [card.description]);
  return [card.title, ...cardLabels(card, labels).map(label => label.title), card.due && 'Due ' + formatDue(card.due),
    comments > 0 && comments + (comments === 1 ? ' comment' : ' comments'), description].filter(Boolean).join(', ');
}

/** Mark Done and Move to… to the right, Delete and Archive to the left. A full swipe deletes; both ask first. */
function swipeActions({ id, title, done }: Card, { session, accent, doneColumn, archivable, move, remove }: Actions) {
  const mark = done ? 'Mark Not Done' : 'Mark Done';
  const start: SwipeAction[] = [
    // An id of its own for each: one that turns into the other under the finger must not run as it.
    ...(doneColumn ? [] : [{
      id: done ? 'not-done' : 'done', label: mark, accessibilityLabel: `${mark}, ${title}`, icon: symbol(done ? 'circle' : 'checkmark.circle'),
      color: '#34C759', testID: 'done-' + id, onPress: () => session.setDone(id, !done),
    }]),
    {
      id: 'move', label: 'Move to…', accessibilityLabel: 'Move ' + title, icon: symbol('arrow.right.square'), color: accent,
      testID: 'move-' + id, onPress: () => move(id),
    },
  ];
  const end: SwipeAction[] = [
    {
      id: 'delete', label: 'Delete', accessibilityLabel: 'Delete ' + title, icon: symbol('trash'), color: DELETE_COLOR,
      testID: 'delete-' + id, onPress: () => remove(id, 'Delete'),
    },
    ...(archivable ? [{
      id: 'archive', label: 'Archive', accessibilityLabel: 'Archive ' + title, icon: symbol('archivebox'), color: '#FF9500',
      testID: 'archive-' + id, onPress: () => remove(id, 'Archive'),
    }] : []),
  ];
  return { start, end };
}

/** A card's title with its lines below; a tap edits it in its place. */
function ShownTitle({ card, actions, readOnly }: { card: Card; actions: Actions; readOnly: boolean }) {
  const { onSurface, onSurfaceVariant } = useColors();
  const label = useSpoken(card, actions);
  return (
    <Stack modifiers={[
      testID('card-title-' + card.id), semantics({ contentDescription: label }),
      ...(readOnly ? [spoken({ state: card.done ? 'Done' : undefined })]
        : [spoken({ button: true }), clickable(() => actions.edit(card), { indication: false })]),
      fillMaxWidth(), padding(TITLE_GAP, ROW_GAP, TITLE_GAP, ROW_GAP),
    ]}>
      <Text color={card.done ? onSurfaceVariant : onSurface} style={SHOWN_TITLE}>{card.title || ' '}</Text>
      <CardLines card={card} labels={actions.labels} session={actions.session} />
    </Stack>
  );
}

/**
 * A card, laid out like a reminder's row (`TaskRow`): what `rowLeading` puts first, the title and the lines
 * below it, and the (i) while it is edited. The list can turn it into the row of another card
 * (`ReorderableList`'s `editing`), so it keeps nothing of its own and the field always has the same place.
 */
const DrawnRow = memo(function DrawnRow({ row: { card, column }, row, columnTitle, actions, view, held, readOnly, editing }: RowProps & { clock: string }) {
  const { accent, layout } = actions;
  const leading = rowLeading(layout, column, !!card?.done, readOnly ? 'list' : view);
  const content = (
    <Row verticalAlignment="top" modifiers={[fillMaxWidth(), padding(0, 0, ROW_END, 0)]}>
      {card && !readOnly ? (
        <LeadingControl id={card.id} title={card.title} leading={leading} columns={layout} accent={accent}
          onPress={() => actions.lead(card.id, leading.action)} />
      ) : <LeadingMark leading={leading} accent={accent} />}
      <Stack modifiers={[weight(1)]}>
        {editing ? (
          <Stack modifiers={[fillMaxWidth(), padding(TITLE_GAP, ROW_GAP, TITLE_GAP, ROW_GAP)]}>
            <CardTitle row={row} columnTitle={columnTitle} editing={editing} />
            {card ? <CardLines card={card} labels={actions.labels} session={actions.session} /> : null}
          </Stack>
        ) : card ? <ShownTitle card={card} actions={actions} readOnly={readOnly} />
          // A blank row that has been left, until the hand-off drops it.
          : <Stack modifiers={[padding(TITLE_GAP, ROW_GAP, TITLE_GAP, ROW_GAP)]}><Text style={SHOWN_TITLE}> </Text></Stack>}
      </Stack>
      {card && (editing || readOnly) ? (
        <InfoButton uid={'card-' + card.id} testID={'card-info-' + card.id} title={card.title} color={accent} onPress={() => actions.open(card.id)} />
      ) : null}
      {card && held ? <Stack modifiers={[padding(TITLE_GAP, ROW_GAP, ROW_SIDE_INSET - ROW_END, 0)]}><HeldMark kind="card" id={card.id} /></Stack> : null}
    </Row>
  );
  // In Columns a swipe goes to the next page. For good one or the other: another parent would mount the field anew.
  if (view === 'columns') return content;
  return (
    <SwipeRow {...(card && !readOnly ? swipeActions(card, actions) : {})} endFullSwipe enabled={!!card && !readOnly}>
      {content}
    </SwipeRow>
  );
});

function CardRow(props: RowProps) {
  const { card } = props.row;
  const clock = useDueClock(card?.due, !!card?.done);
  return <DrawnRow {...props} clock={clock} />;
}

type Item =
  | { kind: 'row'; key: string; row: EntryRow; column: ColumnView }
  | { kind: 'other'; key: string; element: ReactElement };

/** Anything in the list that isn't a card. */
const other = (key: string, element: ReactElement): Item => ({ kind: 'other', key: 'forgor:' + key, element });
const keyOf = (item: Item) => item.key;
const sectionOf = (item: Item) => item.kind === 'row' ? item.row.column : undefined;
const isDraggable = (item: Item) => item.kind === 'row' && !!item.row.card;

/** A quiet line in place of cards. */
function Note({ children }: { children: string }) {
  const { onSurfaceVariant } = useColors();
  return <Text color={onSurfaceVariant} style={{ typography: 'bodyMedium' }} modifiers={rowChrome(10)}>{children}</Text>;
}

/** A column's title, like a section's in a task list. */
export function ColumnHeader({ title, accent }: { title: string; accent: string }) {
  return (
    <Text color={accent} maxLines={2} overflow="ellipsis" style={{ typography: 'titleLarge', fontWeight: 'bold' }} modifiers={[spoken({ heading: true })]}>
      {title}
    </Text>
  );
}

interface CardsProps {
  /** Their cards are those that a search leaves. */
  columns: readonly ColumnView[];
  actions: Actions;
  entry: CardEntry;
  /** Board search is narrowing the cards: no reordering (a drop would land among hidden cards). */
  filtering: boolean;
  view: 'list' | 'columns';
  /** The first row. Absent in a page of Columns, whose title stays above it. */
  heading?: ReactElement;
  /** Below the columns. */
  end: ReactElement;
  bottomInset: number;
  onFirstRowVisibleChange?(visible: boolean): void;
}

/**
 * The scrolling list of the board (List view: every column, one section each) or of one column (a page of
 * Columns). Cards are dragged within their column.
 */
export function Cards({ columns, actions, entry, filtering, view, heading, end, bottomInset, onFirstRowVisibleChange }: CardsProps) {
  const held = useHeld();
  const { active, readOnly } = entry;
  const { session, accent } = actions;
  const data: Item[] = heading ? [other('heading', heading)] : [];
  let found = false;
  for (const column of columns) {
    const rows = entry.rows(column);
    if (view === 'list') {
      if (filtering && !rows.length) continue;
      data.push(other('column:' + column.id, <Stack modifiers={rowChrome(10)}><ColumnHeader title={column.title} accent={accent} /></Stack>));
    }
    found ||= rows.length > 0;
    if (rows.length) for (const row of rows) data.push({ kind: 'row', key: row.key, row, column });
    else if (!filtering) data.push(other('empty:' + column.id, <Note>No cards</Note>));
  }
  if (filtering && !found) data.push(other('none', <Note>No matching cards</Note>));
  data.push(other('end', end));

  // Only the list that has the row has the field.
  const editing = active && data.some(item => item.kind === 'row' && item.key === active.key) ? active.key : undefined;
  const { list, onType, onUserScroll } = useRevealed(editing);
  const drop = (from: number, gap: number) => {
    const item = data[from];
    if (item.kind !== 'row' || !item.row.card) return;
    // The list counts all its rows, the column its cards.
    const first = data.findIndex(other => sectionOf(other) === item.row.column);
    const to = dropIndex(from - first, gap - first);
    if (to !== undefined) session.moveCard(item.row.card.id, item.row.column, to);
  };
  return (
    <ReorderableList
      ref={list}
      data={data}
      keyExtractor={keyOf}
      sectionOf={sectionOf}
      isDraggable={isDraggable}
      editing={editing}
      estimatedItemSize={56}
      contentPadding={{ bottom: bottomInset }}
      onFirstRowVisibleChange={onFirstRowVisibleChange}
      onUserScroll={onUserScroll}
      // While a title is edited, the blank row would count among the cards.
      onMove={active || filtering || readOnly ? undefined : drop}
      modifiers={[testID(view === 'list' ? 'board-list' : 'column-list-' + columns[0].id), fillMaxSize()]}
      renderItem={item => item.kind === 'other' ? item.element : (
        <CardRow row={item.row} columnTitle={item.column.title} actions={actions} view={view} readOnly={readOnly}
          held={!!item.row.card && held.card(session.boardId, item.row.card.id)}
          editing={item.key !== editing ? undefined : {
            drafts: entry.drafts, field: entry.field, title: entry.titleOf(item.key), around: entry.around(), onType,
          }} />
      )}
    />
  );
}
