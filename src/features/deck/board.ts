import type { DeckBoardController, DeckCard } from '../../data/deck';
import { normalizeColor } from '../../data/deck/dates';
import type { BoardPrefs, LocalMeta } from '../../data/local';
import { dueDate, isAllDay, isOverdue } from '../../model/due';

export async function refreshBoard(controller: DeckBoardController, notify: (message: string) => void) {
  try {
    await controller.flush();
    await controller.refresh();
  } catch {
    // Read failures already have a retry banner. A failed flush may have no snapshot error.
    if (!controller.getSnapshot().error) notify('Could not refresh the board. Try again.');
  }
}

export function displayColor(raw: string) {
  try {
    return '#' + normalizeColor(raw);
  } catch {
    return '#007AFF';
  }
}

function relativeLuminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Prefer white on deep colours until black reaches 5:1 contrast.
const BLACK_INK_THRESHOLD = 0.2;
export function badgeInk(raw: string) {
  return relativeLuminance(displayColor(raw)) >= BLACK_INK_THRESHOLD ? 'black' : 'white';
}

// Shade only the displayed fill, just enough for 4.5:1 with white lettering.
export function badgeBackground(raw: string) {
  let hex = displayColor(raw);
  let luminance = relativeLuminance(hex);
  while (luminance < BLACK_INK_THRESHOLD && 1.05 / (luminance + 0.05) < 4.5) {
    hex = hex.replace(/[0-9a-f]{2}/gi, pair => Math.max(0, parseInt(pair, 16) - 1).toString(16).padStart(2, '0'));
    luminance = relativeLuminance(hex);
  }
  return hex;
}

export { preview } from './preview';

export function dueChip(due: string, done: boolean, now: Date, locale?: string) {
  const date = dueDate(due);
  const day = date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  const time = isAllDay(due) ? '' : ' ' + date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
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

export function entryRows(controller: DeckBoardController, cards: DeckCard[], retiring: Field | undefined, field: Field) {
  const rows: (DeckCard | Field)[] = [...cards];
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

// A final page creates a column. Keep the indicator compact beside the menus.
export function pageDots(stackCount: number, current: number) {
  const count = Math.min(stackCount + 1, 5);
  const start = Math.max(0, Math.min(current - 2, stackCount + 1 - count));
  return Array.from({ length: count }, (_, index) => start + index);
}
