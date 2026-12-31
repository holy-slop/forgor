import type { CardEdit } from '../../data/store/boardSession';
import { foldText, tagKey, type Card, type Label } from '../../model';
import { labelColor } from '../../ui/shownColor';

/** What the card details sheet edits before Done. */
export interface CardDraft {
  title: string;
  description: string;
  due: string | null;
  labelIds: string[];
  columnId: string;
  done: boolean;
}

export type CardWrite =
  | { kind: 'fields'; patch: Pick<CardEdit, 'title' | 'due'> }
  | { kind: 'description'; markdown: string }
  | { kind: 'label'; labelId: string; on: boolean }
  | { kind: 'done'; done: boolean }
  | { kind: 'move'; columnId: string };

export function cardDraftOf(card: Card): CardDraft {
  return {
    title: card.title,
    description: card.description,
    due: card.due,
    labelIds: [...card.labelIds],
    columnId: card.columnId,
    done: card.done !== null,
  };
}

/** The writes Done makes, in order (fields, description, labels, done, then the move). An unchanged field is never written. */
export function cardWrites(base: CardDraft, draft: CardDraft): CardWrite[] {
  const writes: CardWrite[] = [];
  const title = draft.title.trim();
  const patch: Pick<CardEdit, 'title' | 'due'> = {};
  if (draft.title !== base.title && title !== '' && title !== base.title) patch.title = title;
  if (draft.due !== base.due) patch.due = draft.due;
  if (Object.keys(patch).length > 0) writes.push({ kind: 'fields', patch });
  if (draft.description !== base.description) writes.push({ kind: 'description', markdown: draft.description });
  const before = new Set(base.labelIds);
  const after = new Set(draft.labelIds);
  for (const labelId of before) if (!after.has(labelId)) writes.push({ kind: 'label', labelId, on: false });
  for (const labelId of after) if (!before.has(labelId)) writes.push({ kind: 'label', labelId, on: true });
  if (draft.done !== base.done) writes.push({ kind: 'done', done: draft.done });
  if (draft.columnId !== base.columnId) writes.push({ kind: 'move', columnId: draft.columnId });
  return writes;
}

export function commentAge(created: string, now: number) {
  const seconds = (now - Date.parse(created)) / 1000;
  if (!Number.isFinite(seconds)) return '';
  for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]] as const) {
    const count = Math.floor(seconds / size);
    if (count > 0) return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
  }
  return 'Just now';
}

/**
 * Labels in the shared tag combobox are strings (ruling R3): a label is its title. Deck allows
 * labels whose titles differ only in case, so an exact title names its own label; only a name
 * with no exact match falls back to ignoring case and surrounding spaces, as `tagColor` does.
 * Ids without a label are left out.
 */
export function labelTitles(labels: readonly Label[], ids: readonly string[]): string[] {
  return ids.flatMap(id => labels.find(l => l.id === id)?.title ?? []);
}

function findLabel(labels: readonly Label[], title: string, prefer: readonly string[] = []) {
  const loose = labels.filter(l => tagKey(l.title) === tagKey(title));
  return labels.find(l => l.title === title) ?? loose.find(l => prefer.includes(l.id)) ?? loose[0];
}

/**
 * The ids of the labels named by `titles`, in order, once each; unknown names are left out. An id
 * in `applied` keeps its identity: a loose match prefers it over another label.
 */
export function labelIdsOf(labels: readonly Label[], titles: readonly string[],
  applied: readonly string[] = []): string[] {
  const ids: string[] = [];
  for (const title of titles) {
    const id = findLabel(labels, title, applied)?.id;
    if (id !== undefined && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The label's own colour for a pill. */
export function labelColorOf(labels: readonly Label[], title: string): string | undefined {
  const label = findLabel(labels, title);
  return label && labelColor(label.color);
}

/**
 * The combobox rows for labels: the board's labels not applied (by exact title, so a case variant
 * of an applied label stays pickable), recently used first (`recent`, exact titles), then the most
 * used on the board. Typed text (a leading `#` ignored) keeps the titles containing it, ignoring
 * case and diacritics.
 */
export function labelOptions(labels: readonly Label[], cards: readonly Pick<Card, 'labelIds'>[],
  applied: readonly string[], typed: string, recent: readonly string[], limit = 5): string[] {
  const query = foldText(tagKey(typed.replace(/^[#\s]+/, '')));
  const count = (label: Label) => cards.filter(card => card.labelIds.includes(label.id)).length;
  const byUse = labels.map(label => ({ title: label.title, uses: count(label) }))
    .sort((a, b) => b.uses - a.uses || (tagKey(a.title) < tagKey(b.title) ? -1 : tagKey(a.title) > tagKey(b.title) ? 1 : 0));
  const titles = new Set(labels.map(l => l.title));
  const options: string[] = [];
  for (const title of [...recent.filter(t => titles.has(t)), ...byUse.map(e => e.title)]) {
    if (options.length >= limit) break;
    if (applied.includes(title) || options.includes(title)) continue;
    if (foldText(tagKey(title)).includes(query)) options.push(title);
  }
  return options;
}

/**
 * A card's due is already in the task model's shape ("YYYY-MM-DD" for a day, else a UTC instant),
 * which is what `DueDatePicker` takes. The adapters only map null to undefined and pass the string
 * through untouched, so an unchanged due is byte-identical and never written.
 */
export function cardDueToPicker(due: string | null): string | undefined {
  return due || undefined;
}

export function pickerToCardDue(value: string | undefined): string | null {
  return value || null;
}
