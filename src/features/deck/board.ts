import { normalizeColor } from '../../data/deck/dates';
import type { BoardPrefs, LocalMeta } from '../../data/local';
import { dueDate, isAllDay, isOverdue } from '../../model/due';

export function displayColor(raw: string) {
  try {
    return '#' + normalizeColor(raw);
  } catch {
    return '#007AFF';
  }
}

// Choose the larger WCAG contrast ratio against white or black.
export function badgeInk(raw: string) {
  const hex = displayColor(raw);
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (luminance + 0.05) ** 2 > 0.0525 ? 'black' : 'white';
}

/** Lightweight preview only. Never write this back into a card. */
export function preview(markdown: string) {
  return markdown
    .replace(/^ {0,3}(?:```|~~~).*\n?/gm, '')
    .replace(/^ *(?:> *)*(?:#{1,6} |(?:[-*+]|\d+[.)]) +(?:\[[ xX]\] +)?)?/gm, '')
    .replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/g, '$1')
    .replace(/<\/?[a-z][^>\n]*>/gi, '')
    .replace(/(`+|\*{1,3}|~~)([^\n]+?)\1/g, '$2')
    .replace(/\b(_{1,2})([^\n]+?)\1\b/g, '$2')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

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
