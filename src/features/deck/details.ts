import type { DeckLabel } from '../../data/deck/types';
import { tagOptions } from '../tasks/details/draft';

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
 * Labels in the shared tag combobox are strings (ruling R3): a label is its title. Titles match
 * ignoring case and surrounding spaces, as `tagColor` does; ids without a label are left out.
 */
export function labelTitles(labels: readonly DeckLabel[], ids: readonly number[]): string[] {
  return ids.flatMap(id => labels.find(l => l.id === id)?.title ?? []);
}

/** The ids of the labels named by `titles`, in order, once each; unknown names are left out. */
export function labelIdsOf(labels: readonly DeckLabel[], titles: readonly string[]): number[] {
  const ids: number[] = [];
  for (const title of titles) {
    const id = labels.find(l => labelKey(l.title) === labelKey(title))?.id;
    if (id !== undefined && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The label's own (server) colour for a pill. */
export function labelColorOf(labels: readonly DeckLabel[], title: string): string | undefined {
  const label = labels.find(l => labelKey(l.title) === labelKey(title));
  return label && '#' + label.color.replace(/^#/, '');
}

/** The combobox rows for labels: the board's unassigned labels, most used on the board first. */
export function labelOptions(labels: readonly DeckLabel[], cards: readonly { labels: readonly DeckLabel[] }[],
  applied: readonly string[], typed: string): string[] {
  const known = labels.map(label => ({
    tag: label.title, count: cards.filter(card => card.labels.some(l => l.id === label.id)).length,
  }));
  return tagOptions({ known, recent: [], applied, typed });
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
