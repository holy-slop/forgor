import type { DeckLabel } from '../../data/deck/types';
import { foldText } from '../../model';

export function commentAge(created: string, now: number) {
  const seconds = (now - Date.parse(created)) / 1000;
  if (!Number.isFinite(seconds)) return '';
  for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]] as const) {
    const count = Math.floor(seconds / size);
    if (count > 0) return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
  }
  return 'Just now';
}

const labelKey = (title: string) => title.trim().toLowerCase();

/**
 * Labels in the shared tag combobox are strings (ruling R3): a label is its title. Deck allows
 * labels whose titles differ only in case, so an exact title names its own label; only a name
 * with no exact match falls back to ignoring case and surrounding spaces, as `tagColor` does.
 * Ids without a label are left out.
 */
export function labelTitles(labels: readonly DeckLabel[], ids: readonly number[]): string[] {
  return ids.flatMap(id => labels.find(l => l.id === id)?.title ?? []);
}

function findLabel(labels: readonly DeckLabel[], title: string, prefer: readonly number[] = []) {
  const loose = labels.filter(l => labelKey(l.title) === labelKey(title));
  return labels.find(l => l.title === title) ?? loose.find(l => prefer.includes(l.id)) ?? loose[0];
}

/**
 * The ids of the labels named by `titles`, in order, once each; unknown names are left out. An id
 * in `applied` keeps its identity: a loose match prefers it over another label.
 */
export function labelIdsOf(labels: readonly DeckLabel[], titles: readonly string[],
  applied: readonly number[] = []): number[] {
  const ids: number[] = [];
  for (const title of titles) {
    const id = findLabel(labels, title, applied)?.id;
    if (id !== undefined && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The label's own (server) colour for a pill. */
export function labelColorOf(labels: readonly DeckLabel[], title: string): string | undefined {
  const label = findLabel(labels, title);
  return label && '#' + label.color.replace(/^#/, '');
}

/**
 * The combobox rows for labels: the board's labels not applied (by exact title, so a case variant
 * of an applied label stays pickable), recently used first (`recent`, exact titles), then the most
 * used on the board. Typed text (a leading `#` ignored) keeps the titles containing it, ignoring
 * case and diacritics.
 */
export function labelOptions(labels: readonly DeckLabel[], cards: readonly { labels: readonly DeckLabel[] }[],
  applied: readonly string[], typed: string, recent: readonly string[], limit = 5): string[] {
  const query = foldText(labelKey(typed.replace(/^[#\s]+/, '')));
  const count = (label: DeckLabel) => cards.filter(card => card.labels.some(l => l.id === label.id)).length;
  const byUse = labels.map(label => ({ title: label.title, uses: count(label) }))
    .sort((a, b) => b.uses - a.uses || (labelKey(a.title) < labelKey(b.title) ? -1 : labelKey(a.title) > labelKey(b.title) ? 1 : 0));
  const titles = new Set(labels.map(l => l.title));
  const options: string[] = [];
  for (const title of [...recent.filter(t => titles.has(t)), ...byUse.map(e => e.title)]) {
    if (options.length >= limit) break;
    if (applied.includes(title) || options.includes(title)) continue;
    if (foldText(labelKey(title)).includes(query)) options.push(title);
  }
  return options;
}

/**
 * A card's due is already in the task model's shape (`fromDeckDate`: "YYYY-MM-DD" for local 23:59,
 * else a UTC instant), which is what `DueDatePicker` takes. The adapters only map null to undefined
 * and pass the string through untouched, so an unchanged due is byte-identical and never written.
 */
export function cardDueToPicker(duedate: string | null): string | undefined {
  return duedate || undefined;
}

export function pickerToCardDue(value: string | undefined): string | null {
  return value || null;
}
