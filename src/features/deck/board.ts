import type { DragMove } from '../../../modules/native-drag';
import { normalizeColor } from '../../data/deck/dates';
import type { BoardPrefs, LocalMeta } from '../../data/local';
import type { BoardSession, ColumnView } from '../../data/store/boardSession';
import { dueDate, isAllDay, isOverdue } from '../../model/due';
import { foldText, localDayOf, type Card, type Column, type Label } from '../../model';
import { formatDay, formatTime } from '../../ui/dateFormat';

/** Whether some column marks its cards done automatically (then the card sheet needs no Done button). */
export function hasDoneColumn(columns: readonly Pick<Column, 'isDoneColumn'>[]): boolean {
  return columns.some((column) => column.isDoneColumn === true);
}

/** What a card row's leading control does: the done flag only, or a move to the end of a column. */
export type LeadingAction =
  | { kind: 'setDone'; done: boolean }
  | { kind: 'move'; columnId: string };

/** A card row's leading control: the completion circle, or the (->) to the next column. */
export type RowLeading =
  | { kind: 'circle'; checked: boolean; action: LeadingAction }
  | { kind: 'next'; action: LeadingAction };

/**
 * The control before a card row's title (owner request after stage 4).
 * - List view: without a done column, a circle checked by the done flag that sets the flag. With
 *   one, the circle is checked when the card is IN the done column, whatever its flag says (R11):
 *   checking moves the card there and unchecking moves it to the column before the done column
 *   (the first other column if the done column comes first).
 * - Columns view: a (->) to the next column; an empty circle when the next column is the done
 *   column; a checked circle in the done column that moves the card back as in List view. The last
 *   column's circle moves the card to the board's done column, or sets the done flag if there is
 *   none.
 * Only column order and `isDoneColumn` count. A card in an unknown column, or in a done column with
 * no other column to go back to, gets the done-flag circle.
 */
export function rowLeading(columns: readonly Pick<Column, 'id' | 'isDoneColumn'>[], columnId: string, done: boolean,
  view: 'list' | 'columns'): RowLeading {
  const flag: RowLeading = { kind: 'circle', checked: done, action: { kind: 'setDone', done: !done } };
  const index = columns.findIndex(column => column.id === columnId);
  if (index < 0) return flag;
  const doneAt = columns.findIndex(column => column.isDoneColumn === true);
  const move = (column: Pick<Column, 'id'>): LeadingAction => ({ kind: 'move', columnId: column.id });
  if (doneAt === index) {
    const back = doneAt > 0 ? columns[doneAt - 1] : columns.find((_, i) => i !== doneAt);
    if (!back) return flag;
    return { kind: 'circle', checked: true, action: move(back) };
  }
  if (view === 'list') return doneAt < 0 ? flag : { kind: 'circle', checked: false, action: move(columns[doneAt]) };
  const next = columns[index + 1];
  if (next) return next.isDoneColumn === true ? { kind: 'circle', checked: false, action: move(next) } : { kind: 'next', action: move(next) };
  return doneAt < 0 ? flag : { kind: 'circle', checked: false, action: move(columns[doneAt]) };
}

/** Runs a leading control's action through the board's session. */
export function runLeading(session: BoardSession, cardId: string, action: LeadingAction) {
  if (action.kind === 'setDone') session.setDone(cardId, action.done);
  else session.moveCardToColumnEnd(cardId, action.columnId);
}

/**
 * Board search: cards whose title or description contains every word of the query (case and
 * diacritics folded, like the list screen's search). A blank query keeps every card.
 */
export function filterCards<C extends Pick<Card, 'title' | 'description'>>(cards: readonly C[], query: string): readonly C[] {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return cards;
  return cards.filter(card => {
    const fields = [card.title, card.description ?? ''].map(foldText);
    return words.every(word => fields.some(field => field.includes(word)));
  });
}

/** The card's labels, in the board's label order (ids without a label are left out). */
export function cardLabels(card: Pick<Card, 'labelIds'>, labels: readonly Label[]): readonly Label[] {
  return labels.filter(label => card.labelIds.includes(label.id));
}

export function displayColor(raw: string) {
  try {
    return '#' + normalizeColor(raw);
  } catch {
    return '#007AFF';
  }
}

export { badgeBackground, badgeInk } from '../../ui/theme';

export { preview } from './preview';

export function dueChip(due: string, done: boolean, now: Date, locale?: string) {
  const day = formatDay(localDayOf(dueDate(due)), 'short', locale);
  const time = isAllDay(due) ? '' : ' ' + formatTime(due, locale);
  return { text: day + time, overdue: !done && isOverdue(due, now) };
}

/** The selected column: the remembered one while the board has it, otherwise the first. */
export function boardSelection(id: string | number | undefined, ids: readonly string[]) {
  return typeof id === 'string' && ids.includes(id) ? id : ids[0];
}

// The session outlives the screen: a board reopened before the last selection was stored reads it from here.
const pending = new WeakMap<BoardSession, BoardPrefs>();

export async function loadSelection(meta: LocalMeta, session: BoardSession) {
  return pending.get(session) ?? meta.getBoardPrefs(session.boardId);
}

const LIST_VIEW: BoardPrefs = { view: 'list' };

/** The board's view known without waiting (the device metadata loaded at launch); undefined while unknown. */
export function knownSelection(meta: LocalMeta, session: BoardSession): BoardPrefs | undefined {
  const known = pending.get(session) ?? meta.boardPrefs(session.boardId);
  return known === undefined ? undefined : known ?? LIST_VIEW;
}

/** Remembers the board's view and selected column (its id) on the device. */
export async function rememberSelection(meta: LocalMeta, session: BoardSession, view: BoardPrefs['view'],
  currentColumnId?: string) {
  const prefs = { view, currentColumnId };
  pending.set(session, prefs);
  try {
    await meta.setBoardPrefs(session.boardId, prefs);
  } finally {
    if (pending.get(session) === prefs) pending.delete(session);
  }
}

export function dropIndex(from: number, gap: number) {
  const to = gap > from ? gap - 1 : gap;
  return from === to ? undefined : to;
}

/**
 * Where a dropped card goes: its column and its place among the column's other cards. Undefined if
 * nothing changes, or if the card, the column or the card it should land before isn't there (any more).
 */
export function cardDrop(columns: readonly ColumnView[], { id, collection, before }: DragMove) {
  const target = columns.find(column => column.id === collection);
  if (!target || !columns.some(column => column.cards.some(card => card.id === id))) return undefined;
  const others = target.cards.filter(card => card.id !== id);
  const index = before === undefined ? others.length : others.findIndex(card => card.id === before);
  if (index < 0 || target.cards[index]?.id === id) return undefined;
  return { cardId: id, columnId: collection, index };
}

export function dueBoundary(due: string) {
  const date = dueDate(due);
  if (isAllDay(due)) date.setDate(date.getDate() + 1);
  return date.getTime();
}

/** A new card at `index` of the column (the end, or the gap an entry was opened at); returns its id ('' if refused). */
export function insertCard(session: BoardSession, columnId: string, index: number, title: string) {
  const move = index < session.cardsOf(columnId).length;
  const id = session.createCard(columnId, title);
  if (id && move) session.moveCard(id, columnId, index);
  return id;
}

export interface Field { uid: string; card?: string; index: number; initial: string }

/** The entry's field is still where it was: a new card's gap, or its card still in the column. */
export function entryStillVisible(session: BoardSession, columnId: string, field: Field) {
  return field.card === undefined || session.card(field.card)?.columnId === columnId;
}

export function entryRows<C extends { id: string }, F extends Field>(cards: readonly C[], retiring: F | undefined,
  field: F | undefined) {
  const rows: (C | F)[] = [...cards];
  for (const editor of [retiring, field]) {
    if (!editor) continue;
    if (editor.card === undefined) rows.splice(editor.index, 0, editor);
    else {
      const index = rows.findIndex(row => 'id' in row && row.id === editor.card);
      if (index >= 0) rows[index] = editor;
    }
  }

  return rows;
}

// Keep the page indicator compact: at most five dots, sliding with the current column.
export function pageDots(columnCount: number, current: number) {
  const count = Math.min(columnCount, 5);
  const start = Math.max(0, Math.min(current - 2, columnCount - count));
  return Array.from({ length: count }, (_, index) => start + index);
}

export type { ColumnView };
