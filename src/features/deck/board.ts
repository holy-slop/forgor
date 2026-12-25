import type { DeckBoardController, DeckCard, DeckStack } from '../../data/deck';
import { normalizeColor } from '../../data/deck/dates';
import { errorCategory } from '../../data/errorText';
import type { BoardPrefs, LocalMeta } from '../../data/local';
import { dueDate, isAllDay, isOverdue } from '../../model/due';
import { foldText, localDayOf } from '../../model';
import { formatDay, formatTime } from '../../ui/dateFormat';

export async function refreshBoard(controller: DeckBoardController, notify: (message: string) => void) {
  try {
    await controller.flush();
    await controller.refresh();
  } catch (err) {
    // Offline is silent: the board loads or syncs once back online. Read failures already have a
    // retry banner. A failed flush may have no snapshot error.
    if (errorCategory(err) !== 'offline' && !controller.getSnapshot().error) notify('Could not refresh the board. Try again.');
  }
}

/** Whether some column marks its cards done automatically (then the card sheet needs no Done button). */
export function hasDoneColumn(stacks: readonly DeckStack[]): boolean {
  return stacks.some((stack) => stack.isDoneColumn === true);
}

/** What a card row's leading control does: Deck's done flag only, or a move to the end of a column. */
export type LeadingAction =
  | { kind: 'setDone'; done: boolean }
  | { kind: 'move'; stackId: number };

/** A card row's leading control: the completion circle, or the (->) to the next column. */
export type RowLeading =
  | { kind: 'circle'; checked: boolean; action: LeadingAction }
  | { kind: 'next'; action: LeadingAction };

/**
 * The control before a card row's title (owner request after stage 4).
 * - List view: without a done column, a circle checked by Deck's done flag that sets the flag. With
 *   one, the circle is checked when the card is IN the done column, whatever its flag says (R11):
 *   checking moves the card there (Deck marks it done) and unchecking moves it to the column before
 *   the done column (the first other column if the done column comes first).
 * - Columns view: a (->) to the next column; an empty circle when the next column is the done
 *   column; a checked circle in the done column that moves the card back as in List view. The last
 *   column's circle moves the card to the board's done column, or sets the done flag if there is
 *   none.
 * Only column order and `isDoneColumn` count. A card in an unknown column, or in a done column with
 * no other column to go back to, gets the done-flag circle.
 */
export function rowLeading(stacks: readonly Pick<DeckStack, 'id' | 'isDoneColumn'>[], stackId: number, done: boolean,
  view: 'list' | 'columns'): RowLeading {
  const flag: RowLeading = { kind: 'circle', checked: done, action: { kind: 'setDone', done: !done } };
  const index = stacks.findIndex(stack => stack.id === stackId);
  if (index < 0) return flag;
  const doneAt = stacks.findIndex(stack => stack.isDoneColumn === true);
  const move = (stack: Pick<DeckStack, 'id'>): LeadingAction => ({ kind: 'move', stackId: stack.id });
  if (doneAt === index) {
    const back = doneAt > 0 ? stacks[doneAt - 1] : stacks.find((_, i) => i !== doneAt);
    if (!back) return flag;
    return { kind: 'circle', checked: true, action: move(back) };
  }
  if (view === 'list') return doneAt < 0 ? flag : { kind: 'circle', checked: false, action: move(stacks[doneAt]) };
  const next = stacks[index + 1];
  if (next) return next.isDoneColumn === true ? { kind: 'circle', checked: false, action: move(next) } : { kind: 'next', action: move(next) };
  return doneAt < 0 ? flag : { kind: 'circle', checked: false, action: move(stacks[doneAt]) };
}

/** Runs a leading control's action through the controller. */
export function runLeading(controller: DeckBoardController, cardId: number, action: LeadingAction) {
  if (action.kind === 'setDone') controller.setDone(cardId, action.done);
  else controller.moveCardToStackEnd(cardId, action.stackId);
}

/**
 * Board search: cards whose title or description contains every word of the query (case and
 * diacritics folded, like the list screen's search). A blank query keeps every card.
 */
export function filterCards(cards: DeckCard[], query: string): DeckCard[] {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return cards;
  return cards.filter(card => {
    const fields = [card.title, card.description ?? ''].map(foldText);
    return words.every(word => fields.some(field => field.includes(word)));
  });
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

export function boardSelection(id: number | undefined, ids: number[], resolve: (id: number) => number) {
  const selected = id === undefined ? undefined : resolve(id);
  return selected !== undefined && ids.includes(selected) ? selected : ids[0];
}

export async function saveSelection(meta: LocalMeta, board: number, view: BoardPrefs['view'], currentStackId?: number) {
  if (currentStackId === undefined || currentStackId >= 0) {
    await meta.setBoardPrefs(board, { view, currentStackId });
  }
}

export function dropIndex(from: number, gap: number) {
  const to = gap > from ? gap - 1 : gap;
  return from === to ? undefined : to;
}

export function dueBoundary(due: string) {
  const date = dueDate(due);
  if (isAllDay(due)) date.setDate(date.getDate() + 1);
  return date.getTime();
}

export function insertCard(controller: DeckBoardController, stack: number, index: number, title: string) {
  const move = index < controller.cardsOf(stack).length;
  const id = controller.createCard(stack, title);
  if (move) controller.moveCard(id, stack, index);
  return id;
}

// The controller outlives the screen. A newer selection supersedes any unresolved create.
const pending = new WeakMap<DeckBoardController, BoardPrefs>();

export async function loadSelection(meta: LocalMeta, controller: DeckBoardController) {
  return pending.get(controller) ?? meta.getBoardPrefs(controller.boardId);
}

export async function rememberSelection(meta: LocalMeta, controller: DeckBoardController,
  view: BoardPrefs['view'], currentStackId?: number) {
  const prefs = { view, currentStackId };
  pending.set(controller, prefs);
  try {
    if (currentStackId !== undefined && currentStackId < 0) {
      await controller.flush();
      if (pending.get(controller) !== prefs) return;
      currentStackId = controller.resolveId(currentStackId);
    }
    await saveSelection(meta, controller.boardId, view, currentStackId);
  } finally {
    if (pending.get(controller) === prefs) pending.delete(controller);
  }
}

export interface Field { uid: string; card?: number; index: number; initial: string }

export function entryStillVisible(controller: DeckBoardController, stackId: number, field: Field) {
  return field.card === undefined || controller.card(field.card)?.stackId === controller.resolveId(stackId);
}

export function entryRows<F extends Field>(controller: DeckBoardController, cards: DeckCard[], retiring: F | undefined,
  field: F | undefined) {
  const rows: (DeckCard | F)[] = [...cards];
  for (const editor of [retiring, field]) {
    if (!editor) continue;
    if (editor.card === undefined) rows.splice(editor.index, 0, editor);
    else {
      const id = controller.resolveId(editor.card);
      const index = rows.findIndex(row => 'id' in row && row.id === id);
      if (index >= 0) rows[index] = editor;
    }
  }

  return rows;
}

// Keep the page indicator compact: at most five dots, sliding with the current column.
export function pageDots(stackCount: number, current: number) {
  const count = Math.min(stackCount, 5);
  const start = Math.max(0, Math.min(current - 2, stackCount - count));
  return Array.from({ length: count }, (_, index) => start + index);
}
